import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { BookPlus, ChevronRight, Loader2, Plus, Trash2 } from 'lucide-react'
import type { Book, LibraryResponse, ShelfMeta } from '../../shared/types.js'
import { SHELF_IDS, categoryLabel, resolveShelves } from '../../shared/types.js'
import { api, apiErrorMessage } from '../api.js'
import {
  CART_LONG_PRESS_MS,
  CART_LONG_PRESS_SLOP,
  CART_SWIPE_SLOP,
  CART_SWIPE_SNAP,
  cartGestureAxis,
  cartShelfAtPoint,
  cartSwipeFullThreshold,
  cartSwipeOffset,
} from '../lib/cartGestures.js'
import { Cover } from './Cover.js'
import { Sheet } from './Sheet.js'

export interface CartSheetProps {
  open: boolean
  onClose: () => void
  books: Book[]
  shelves?: ShelfMeta[]
  onSelectBook: (book: Book) => void
  onUpdated?: (library: LibraryResponse) => void
}

type SwipeAction = 'add' | 'remove'
type RowBusyAction = 'add' | 'remove' | 'move'

interface OpenRow {
  id: string
  side: SwipeAction
}

interface BusyState {
  id: string
  action: RowBusyAction
}

interface CartLongPressInfo {
  x: number
  y: number
  offsetX: number
  offsetY: number
  width: number
}

interface DragState {
  book: Book
  x: number
  y: number
  offsetX: number
  offsetY: number
  width: number
  targetShelfId: string | null
}

type RowGestureMode = 'pending' | 'horizontal' | 'vertical' | 'longpress'

interface RowGestureState {
  pointerId: number
  startX: number
  startY: number
  lastX: number
  lastY: number
  baseX: number
  width: number
  mode: RowGestureMode
  maxDistance: number
  longPressTimer: number | null
  containerRect: DOMRect
}

const DEFAULT_SHELF_IDS = new Set<string>(SHELF_IDS)
const SWIPE_OPEN_ANIMATION = 'transform 180ms var(--ease-out), background-color 150ms var(--ease-out)'
const SWIPE_DRAG_ANIMATION = 'background-color 150ms var(--ease-out)'

function positionsLabel(count: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
  return n === 1 ? '1 item' : `${n} items`
}

function sameShelves(a: readonly ShelfMeta[], b: readonly ShelfMeta[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index]
    const right = b[index]
    if (
      !left ||
      !right ||
      left.id !== right.id ||
      left.label !== right.label ||
      left.description !== right.description
    ) {
      return false
    }
  }
  return true
}

interface CartRowProps {
  book: Book
  shelfLabel: string
  divided: boolean
  openSide: SwipeAction | null
  busy: RowBusyAction | null
  locked: boolean
  dragging: boolean
  error: string | null
  onOpenChange: (id: string, side: SwipeAction | null) => void
  onSwipeStart: (id: string) => void
  onSelect: (book: Book) => void
  onAdd: (book: Book) => void
  onRemove: (book: Book) => void
  onLongPressStart: (book: Book, info: CartLongPressInfo) => void
  onLongPressMove: (x: number, y: number) => void
  onLongPressEnd: (x: number, y: number, cancelled: boolean) => void
}

const CartRow = memo(function CartRow({
  book,
  shelfLabel,
  divided,
  openSide,
  busy,
  locked,
  dragging,
  error,
  onOpenChange,
  onSwipeStart,
  onSelect,
  onAdd,
  onRemove,
  onLongPressStart,
  onLongPressMove,
  onLongPressEnd,
}: CartRowProps): JSX.Element {
  const [dragX, setDragX] = useState<number | null>(null)
  const gestureRef = useRef<RowGestureState | null>(null)
  const suppressClickRef = useRef(false)
  const suppressTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      const gesture = gestureRef.current
      if (gesture?.longPressTimer != null) window.clearTimeout(gesture.longPressTimer)
      if (suppressTimerRef.current != null) window.clearTimeout(suppressTimerRef.current)
    }
  }, [])

  function clearLongPressTimer(gesture: RowGestureState): void {
    if (gesture.longPressTimer != null) {
      window.clearTimeout(gesture.longPressTimer)
      gesture.longPressTimer = null
    }
  }

  function suppressNextClick(): void {
    suppressClickRef.current = true
    if (suppressTimerRef.current != null) window.clearTimeout(suppressTimerRef.current)
    suppressTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false
      suppressTimerRef.current = null
    }, 350)
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLButtonElement>): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (locked || busy || gestureRef.current) return

    if (suppressTimerRef.current != null) {
      window.clearTimeout(suppressTimerRef.current)
      suppressTimerRef.current = null
    }
    suppressClickRef.current = false

    const baseX =
      openSide === 'add' ? CART_SWIPE_SNAP : openSide === 'remove' ? -CART_SWIPE_SNAP : 0
    const container = event.currentTarget.parentElement ?? event.currentTarget
    const containerRect = container.getBoundingClientRect()
    const gesture: RowGestureState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      baseX,
      width: containerRect.width || event.currentTarget.offsetWidth || 1,
      mode: 'pending',
      maxDistance: 0,
      longPressTimer: null,
      containerRect,
    }

    gesture.longPressTimer = window.setTimeout(() => {
      const current = gestureRef.current
      if (!current || current !== gesture) return
      current.longPressTimer = null
      if (current.mode !== 'pending' || current.maxDistance > CART_LONG_PRESS_SLOP) return
      current.mode = 'longpress'
      setDragX(null)
      onLongPressStart(book, {
        x: current.lastX,
        y: current.lastY,
        offsetX: current.startX - current.containerRect.left,
        offsetY: current.startY - current.containerRect.top,
        width: current.containerRect.width || current.width,
      })
    }, CART_LONG_PRESS_MS)

    gestureRef.current = gesture
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      /* pointer capture niedostępny */
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLButtonElement>): void {
    const gesture = gestureRef.current
    if (!gesture || gesture.pointerId !== event.pointerId) return

    const dx = event.clientX - gesture.startX
    const dy = event.clientY - gesture.startY
    gesture.lastX = event.clientX
    gesture.lastY = event.clientY
    gesture.maxDistance = Math.max(gesture.maxDistance, Math.hypot(dx, dy))

    if (gesture.mode === 'pending') {
      const axis = cartGestureAxis(dx, dy)
      if (axis === 'vertical') {
        gesture.mode = 'vertical'
        clearLongPressTimer(gesture)
        setDragX(null)
        return
      }
      if (axis === 'horizontal') {
        gesture.mode = 'horizontal'
        clearLongPressTimer(gesture)
        onSwipeStart(book.id)
        setDragX(cartSwipeOffset(gesture.baseX + dx))
        if (event.cancelable) event.preventDefault()
        return
      }
      if (gesture.maxDistance > CART_LONG_PRESS_SLOP) clearLongPressTimer(gesture)
      return
    }

    if (gesture.mode === 'horizontal') {
      setDragX(cartSwipeOffset(gesture.baseX + dx))
      if (event.cancelable) event.preventDefault()
      return
    }

    if (gesture.mode === 'longpress') {
      if (event.cancelable) event.preventDefault()
      onLongPressMove(event.clientX, event.clientY)
    }
  }

  function finishGesture(event: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean): void {
    const gesture = gestureRef.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    clearLongPressTimer(gesture)
    gestureRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* pointer capture już zwolniony */
    }

    if (gesture.mode === 'pending') {
      setDragX(null)
      return
    }

    if (gesture.mode === 'horizontal') {
      if (cancelled) {
        setDragX(null)
        return
      }
      const dx = event.clientX - gesture.startX
      const offset = cartSwipeOffset(gesture.baseX + dx)
      const fullThreshold = cartSwipeFullThreshold(gesture.width)
      setDragX(null)
      suppressNextClick()
      if (offset >= fullThreshold) {
        onOpenChange(book.id, 'add')
        onAdd(book)
      } else if (offset <= -fullThreshold) {
        onOpenChange(book.id, 'remove')
        onRemove(book)
      } else if (offset >= CART_SWIPE_SNAP / 2) {
        onOpenChange(book.id, 'add')
      } else if (offset <= -CART_SWIPE_SNAP / 2) {
        onOpenChange(book.id, 'remove')
      } else {
        onOpenChange(book.id, null)
      }
      return
    }

    if (gesture.mode === 'longpress') {
      suppressNextClick()
      onLongPressEnd(event.clientX, event.clientY, cancelled)
      return
    }

    // Ruch pionowy: oddał scrollowi, nie wywołuj kliknięcia.
    if (!cancelled) suppressNextClick()
    setDragX(null)
  }

  function handleClick(event: ReactMouseEvent<HTMLButtonElement>): void {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      if (suppressTimerRef.current != null) {
        window.clearTimeout(suppressTimerRef.current)
        suppressTimerRef.current = null
      }
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (busy) return
    if (openSide) {
      onOpenChange(book.id, null)
      return
    }
    onSelect(book)
  }

  const stateOffset =
    openSide === 'add' ? CART_SWIPE_SNAP : openSide === 'remove' ? -CART_SWIPE_SNAP : 0
  const translateX = dragX ?? stateOffset
  const isDraggingRow = dragX !== null
  const rowStyle: CSSProperties = {
    transform: `translate3d(${translateX}px, 0, 0)`,
    transition: isDraggingRow ? SWIPE_DRAG_ANIMATION : SWIPE_OPEN_ANIMATION,
  }
  const actionsDisabled = busy !== null || locked

  return (
    <div data-testid={`cart-row-${book.id}`} data-busy={busy ?? undefined} data-sheet-swipe-ignore="">
      <div className="relative overflow-hidden">
        <button
          type="button"
          onClick={() => {
            if (actionsDisabled) return
            onAdd(book)
          }}
          onFocus={() => {
            if (actionsDisabled || openSide === 'add') return
            onOpenChange(book.id, 'add')
          }}
          disabled={actionsDisabled}
          aria-label="Add to library"
          data-testid={`cart-add-action-${book.id}`}
          className="absolute inset-y-0 left-0 flex min-h-[44px] w-[96px] flex-col items-center justify-center gap-1 bg-[var(--st-read-bg)] px-2 text-center text-[12px] leading-[14px] font-semibold text-[var(--st-read-fg)] transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--st-read-fg)] focus-visible:outline-none active:opacity-80 disabled:opacity-60"
        >
          {busy === 'add' ? (
            <Loader2
              size={20}
              strokeWidth={2}
              aria-hidden="true"
              className="animate-spin motion-reduce:animate-none"
            />
          ) : (
            <BookPlus size={20} strokeWidth={1.9} aria-hidden="true" />
          )}
          <span>Add to library</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (actionsDisabled) return
            onRemove(book)
          }}
          onFocus={() => {
            if (actionsDisabled || openSide === 'remove') return
            onOpenChange(book.id, 'remove')
          }}
          disabled={actionsDisabled}
          aria-label="Remove from wishlist"
          data-testid={`cart-remove-action-${book.id}`}
          className="absolute inset-y-0 right-0 flex min-h-[44px] w-[96px] flex-col items-center justify-center gap-1 bg-[var(--danger-tint)] px-2 text-center text-[12px] leading-[14px] font-semibold text-[var(--danger)] transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--danger)] focus-visible:outline-none active:opacity-80 disabled:opacity-60"
        >
          {busy === 'remove' ? (
            <Loader2
              size={20}
              strokeWidth={2}
              aria-hidden="true"
              className="animate-spin motion-reduce:animate-none"
            />
          ) : (
            <Trash2 size={20} strokeWidth={1.9} aria-hidden="true" />
          )}
          <span>Remove from wishlist</span>
        </button>

        <button
          type="button"
          disabled={busy !== null}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => finishGesture(event, false)}
          onPointerCancel={(event) => finishGesture(event, true)}
          onLostPointerCapture={(event) => {
            const gesture = gestureRef.current
            if (gesture && gesture.pointerId === event.pointerId) finishGesture(event, true)
          }}
          onClick={handleClick}
          data-testid={`cart-book-${book.id}`}
          data-sheet-swipe-ignore=""
          style={rowStyle}
          className="relative z-10 flex min-h-[76px] w-full touch-pan-y items-center bg-[var(--surface)] px-4 py-3 text-left select-none [-webkit-touch-callout:none] hover:bg-[var(--bg-fill)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] focus-visible:outline-none active:bg-[var(--bg-fill)] disabled:opacity-60 motion-reduce:transition-none"
        >
          <span
            className={[
              'flex min-w-0 flex-1 items-center gap-3 transition-opacity duration-150',
              dragging ? 'opacity-40' : '',
            ].join(' ')}
          >
            <Cover
              book={book}
              className="h-[54px] w-9 shrink-0 rounded-[4px] shadow-[var(--elev-cover)]"
              imgClassName="rounded-[4px]"
            />
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 block text-[15px] leading-[20px] font-semibold text-[var(--ink)]">
                {book.title}
              </span>
              <span className="mt-0.5 block truncate text-[13px] leading-[18px] text-[var(--ink-2)]">
                {book.author}
              </span>
              <span className="mt-1 block text-[11px] leading-[13px] font-medium text-[var(--ink-2)]">
                {shelfLabel}
              </span>
            </span>
            {busy === 'move' ? (
              <Loader2
                size={16}
                strokeWidth={2}
                aria-hidden="true"
                className="shrink-0 animate-spin text-[var(--ink-3)] motion-reduce:animate-none"
              />
            ) : (
              <ChevronRight
                size={16}
                strokeWidth={1.75}
                aria-hidden="true"
                className="shrink-0 text-[var(--ink-3)]"
              />
            )}
          </span>
          {divided && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-4 bottom-0 left-4 h-px bg-[var(--line)]"
            />
          )}
        </button>
      </div>

      {error ? (
        <p
          role="alert"
          data-testid={`cart-row-error-${book.id}`}
          className="mx-4 mt-1 mb-2 rounded-[10px] bg-[var(--danger-tint)] px-3 py-2 text-[13px] leading-[18px] font-medium break-words text-[var(--danger)]"
        >
          {error}
        </p>
      ) : null}
    </div>
  )
})

export function CartSheet({
  open,
  onClose,
  books,
  shelves,
  onSelectBook,
  onUpdated,
}: CartSheetProps): JSX.Element {
  const titleId = useId()
  const newShelfInputId = useId()

  const [localShelves, setLocalShelves] = useState<ShelfMeta[] | null>(() =>
    shelves && shelves.length > 0 ? shelves : null,
  )
  const [openRow, setOpenRow] = useState<OpenRow | null>(null)
  const [busy, setBusy] = useState<BusyState | null>(null)
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [newShelfOpen, setNewShelfOpen] = useState(false)
  const [newShelfLabel, setNewShelfLabel] = useState('')
  const [newShelfBusy, setNewShelfBusy] = useState(false)
  const [newShelfError, setNewShelfError] = useState<string | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null)

  const busyRef = useRef(false)
  const newShelfBusyRef = useRef(false)
  const dragRef = useRef<DragState | null>(null)
  const dragRafRef = useRef<number | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const previousUserSelectRef = useRef<string | null>(null)
  const newShelfInputRef = useRef<HTMLInputElement>(null)
  const onUpdatedRef = useRef(onUpdated)
  onUpdatedRef.current = onUpdated

  const shelfList = useMemo<ShelfMeta[]>(() => {
    if (localShelves && localShelves.length > 0) return localShelves
    if (shelves && shelves.length > 0) return shelves
    return resolveShelves()
  }, [localShelves, shelves])

  useEffect(() => {
    if (!shelves || shelves.length === 0) return
    setLocalShelves((previous) =>
      previous && sameShelves(previous, shelves) ? previous : shelves,
    )
  }, [shelves])

  const wishlist = useMemo(() => books.filter((book) => book.state === 'wishlist'), [books])

  const groups = useMemo(
    () =>
      shelfList
        .map((shelf) => ({
          shelf,
          items: wishlist.filter((book) => book.category === shelf.id),
        }))
        .filter((group) => group.items.length > 0 || !DEFAULT_SHELF_IDS.has(group.shelf.id)),
    [shelfList, wishlist],
  )

  const setListRef = useCallback((element: HTMLDivElement | null) => {
    listRef.current = element
    setListEl(element)
  }, [])

  const clearRowError = useCallback((id: string) => {
    setRowErrors((previous) => {
      if (!(id in previous)) return previous
      const next = { ...previous }
      delete next[id]
      return next
    })
  }, [])

  const runBookAction = useCallback(
    async (
      book: Book,
      action: RowBusyAction,
      task: () => Promise<LibraryResponse>,
      fallbackMessage: string,
    ) => {
      if (busyRef.current) return
      busyRef.current = true
      clearRowError(book.id)
      setBusy({ id: book.id, action })
      try {
        const library = await task()
        onUpdatedRef.current?.(library)
        setOpenRow((previous) => (previous?.id === book.id ? null : previous))
      } catch (error) {
        setRowErrors((previous) => ({
          ...previous,
          [book.id]: apiErrorMessage(error, fallbackMessage),
        }))
        setOpenRow((previous) => (previous?.id === book.id ? null : previous))
      } finally {
        busyRef.current = false
        setBusy(null)
      }
    },
    [clearRowError],
  )

  const handleAddToLibrary = useCallback(
    (book: Book) => {
      void runBookAction(
        book,
        'add',
        () => api.patchBook(book.id, { state: 'queue_desk', category: book.category }),
        'Could not add the book to your library. Try again.',
      )
    },
    [runBookAction],
  )

  const handleRemoveFromCart = useCallback(
    (book: Book) => {
      void runBookAction(
        book,
        'remove',
        () => api.deleteBook(book.id),
        'Could not remove the book from your wishlist. Try again.',
      )
    },
    [runBookAction],
  )

  const handleMoveToShelf = useCallback(
    (book: Book, targetShelfId: string) => {
      if (targetShelfId === book.category) return
      void runBookAction(
        book,
        'move',
        () => api.patchBook(book.id, { category: targetShelfId }),
        'Could not move the book to another shelf. Try again.',
      )
    },
    [runBookAction],
  )

  const handleRowOpenChange = useCallback((id: string, side: SwipeAction | null) => {
    setOpenRow((previous) => {
      if (side === null) return previous?.id === id ? null : previous
      if (previous && previous.id === id && previous.side === side) return previous
      return { id, side }
    })
  }, [])

  const handleRowSwipeStart = useCallback((id: string) => {
    setOpenRow((previous) => (previous && previous.id !== id ? null : previous))
  }, [])

  const handleSelectBook = useCallback(
    (book: Book) => {
      clearRowError(book.id)
      onSelectBook(book)
    },
    [clearRowError, onSelectBook],
  )

  const stopAutoScroll = useCallback(() => {
    if (dragRafRef.current != null) {
      window.cancelAnimationFrame(dragRafRef.current)
      dragRafRef.current = null
    }
  }, [])

  const lockUserSelect = useCallback(() => {
    if (typeof document === 'undefined') return
    if (previousUserSelectRef.current === null) {
      previousUserSelectRef.current = document.body.style.userSelect
      document.body.style.userSelect = 'none'
    }
  }, [])

  const unlockUserSelect = useCallback(() => {
    if (typeof document === 'undefined') return
    if (previousUserSelectRef.current !== null) {
      document.body.style.userSelect = previousUserSelectRef.current
      previousUserSelectRef.current = null
    }
  }, [])

  const startAutoScroll = useCallback(() => {
    stopAutoScroll()
    const tick = () => {
      const current = dragRef.current
      if (!current) {
        dragRafRef.current = null
        return
      }
      const list = listRef.current
      if (list) {
        const rect = list.getBoundingClientRect()
        const edge = 64
        let delta = 0
        if (current.y < rect.top + edge) {
          delta = -Math.ceil(((rect.top + edge - current.y) / edge) * 12)
        } else if (current.y > rect.bottom - edge) {
          delta = Math.ceil(((current.y - (rect.bottom - edge)) / edge) * 12)
        }
        if (delta !== 0) {
          const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight)
          const before = list.scrollTop
          const after = Math.max(0, Math.min(maxScroll, before + Math.max(-18, Math.min(18, delta))))
          if (after !== before) {
            list.scrollTop = after
            const targetShelfId = cartShelfAtPoint(current.x, current.y)
            if (targetShelfId !== current.targetShelfId) {
              const next = { ...current, targetShelfId }
              dragRef.current = next
              setDrag(next)
            }
          }
        }
      }
      dragRafRef.current = window.requestAnimationFrame(tick)
    }
    dragRafRef.current = window.requestAnimationFrame(tick)
  }, [stopAutoScroll])

  const cancelDrag = useCallback(() => {
    stopAutoScroll()
    if (dragRef.current) {
      dragRef.current = null
      setDrag(null)
    }
    unlockUserSelect()
  }, [stopAutoScroll, unlockUserSelect])

  const handleLongPressStart = useCallback(
    (book: Book, info: CartLongPressInfo) => {
      if (busyRef.current) return
      setOpenRow(null)
      const targetShelfId = cartShelfAtPoint(info.x, info.y)
      const next: DragState = {
        book,
        x: info.x,
        y: info.y,
        offsetX: info.offsetX,
        offsetY: info.offsetY,
        width: info.width,
        targetShelfId,
      }
      lockUserSelect()
      dragRef.current = next
      setDrag(next)
      startAutoScroll()
    },
    [lockUserSelect, startAutoScroll],
  )

  const handleLongPressMove = useCallback((x: number, y: number) => {
    const current = dragRef.current
    if (!current) return
    const targetShelfId = cartShelfAtPoint(x, y)
    const next = { ...current, x, y, targetShelfId }
    dragRef.current = next
    setDrag(next)
  }, [])

  const handleLongPressEnd = useCallback(
    (x: number, y: number, cancelled: boolean) => {
      const current = dragRef.current
      stopAutoScroll()
      dragRef.current = null
      setDrag(null)
      unlockUserSelect()
      if (!current || cancelled) return
      const targetShelfId = cartShelfAtPoint(x, y)
      if (!targetShelfId || targetShelfId === current.book.category) return
      if (!shelfList.some((shelf) => shelf.id === targetShelfId)) return
      handleMoveToShelf(current.book, targetShelfId)
    },
    [handleMoveToShelf, shelfList, stopAutoScroll, unlockUserSelect],
  )

  useEffect(() => {
    if (!open) return
    setOpenRow(null)
    setNewShelfOpen(false)
    setNewShelfLabel('')
    setNewShelfError(null)
    setNewShelfBusy(false)
    newShelfBusyRef.current = false
    cancelDrag()
  }, [open, cancelDrag])

  useEffect(() => {
    return () => {
      if (dragRafRef.current != null) {
        window.cancelAnimationFrame(dragRafRef.current)
        dragRafRef.current = null
      }
      dragRef.current = null
      if (typeof document !== 'undefined' && previousUserSelectRef.current !== null) {
        document.body.style.userSelect = previousUserSelectRef.current
        previousUserSelectRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!openRow) return
    if (wishlist.some((book) => book.id === openRow.id)) return
    setOpenRow(null)
  }, [wishlist, openRow])

  useEffect(() => {
    if (!listEl) return
    const onTouchMove = (event: TouchEvent) => {
      if (dragRef.current) event.preventDefault()
    }
    listEl.addEventListener('touchmove', onTouchMove, { passive: false })
    return () => listEl.removeEventListener('touchmove', onTouchMove)
  }, [listEl])

  useEffect(() => {
    if (!newShelfOpen) return
    const raf = window.requestAnimationFrame(() => {
      newShelfInputRef.current?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(raf)
  }, [newShelfOpen])

  function openNewShelfForm(): void {
    setNewShelfOpen(true)
    setNewShelfError(null)
  }

  function cancelNewShelfForm(): void {
    if (newShelfBusyRef.current) return
    setNewShelfOpen(false)
    setNewShelfLabel('')
    setNewShelfError(null)
  }

  async function handleCreateShelf(): Promise<void> {
    if (newShelfBusyRef.current) return
    const name = newShelfLabel.trim()
    if (!name) {
      setNewShelfError('Enter a shelf name.')
      return
    }
    newShelfBusyRef.current = true
    setNewShelfBusy(true)
    setNewShelfError(null)
    try {
      const library = await api.createShelf({ label: name })
      if (Array.isArray(library?.shelves) && library.shelves.length > 0) {
        setLocalShelves(library.shelves)
      }
      onUpdatedRef.current?.(library)
      setNewShelfOpen(false)
      setNewShelfLabel('')
      setNewShelfError(null)
    } catch (error) {
      setNewShelfError(apiErrorMessage(error, 'Could not add the shelf. Try again.'))
    } finally {
      newShelfBusyRef.current = false
      setNewShelfBusy(false)
    }
  }

  const dragTargetShelf =
    drag && drag.targetShelfId && drag.targetShelfId !== drag.book.category
      ? (shelfList.find((shelf) => shelf.id === drag.targetShelfId) ?? null)
      : null
  const dropTargetId = dragTargetShelf?.id ?? null

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        labelledBy={titleId}
        desktopWidth={600}
        testId="cart-sheet"
      >
        <div className="shrink-0 px-4 pt-1 lg:pt-4">
          <div className="flex items-start justify-between gap-2">
            <h2
              id={titleId}
              className="min-w-0 text-[22px] leading-[28px] font-bold tracking-[-0.015em] text-[var(--ink)]"
            >
              Wishlist
            </h2>
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={openNewShelfForm}
                disabled={newShelfBusy}
                aria-expanded={newShelfOpen}
                data-testid="cart-new-shelf"
                className="-ml-1 flex min-h-[44px] items-center gap-1.5 rounded-[10px] px-2 text-[15px] leading-[20px] font-semibold text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-40"
              >
                <Plus size={17} strokeWidth={2.2} aria-hidden="true" />
                New shelf
              </button>
              <button
                type="button"
                onClick={onClose}
                data-testid="cart-done"
                className="-mr-2 flex min-h-[44px] items-center rounded-[10px] px-2 text-[17px] leading-[22px] font-semibold text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60"
              >
                Done
              </button>
            </div>
          </div>

          {newShelfOpen ? (
            <form
              data-testid="cart-new-shelf-form"
              className="mt-2 rounded-[12px] bg-[var(--bg-fill)] p-2.5"
              onSubmit={(event) => {
                event.preventDefault()
                void handleCreateShelf()
              }}
            >
              <label
                htmlFor={newShelfInputId}
                className="block text-[12px] leading-[16px] font-medium text-[var(--ink-2)]"
              >
                New shelf name
              </label>
              <div className="mt-1.5 flex items-center gap-2">
                <input
                  ref={newShelfInputRef}
                  id={newShelfInputId}
                  type="text"
                  value={newShelfLabel}
                  onChange={(event) => {
                    setNewShelfLabel(event.target.value)
                    if (newShelfError) setNewShelfError(null)
                  }}
                  disabled={newShelfBusy}
                  maxLength={60}
                  autoComplete="off"
                  autoFocus
                  placeholder="e.g. Classics"
                  data-testid="cart-new-shelf-input"
                  className="h-11 min-w-0 flex-1 rounded-[10px] bg-[var(--surface)] px-3 text-[16px] leading-[21px] text-[var(--ink)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={newShelfBusy}
                  data-testid="cart-new-shelf-save"
                  className="flex h-11 shrink-0 items-center gap-1.5 rounded-[10px] bg-[var(--accent-fill)] px-3 text-[14px] leading-[18px] font-semibold text-[var(--on-accent)] transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-fill)] focus-visible:outline-none active:opacity-80 disabled:opacity-50"
                >
                  {newShelfBusy ? (
                    <Loader2
                      size={14}
                      strokeWidth={2}
                      aria-hidden="true"
                      className="animate-spin motion-reduce:animate-none"
                    />
                  ) : null}
                  Add
                </button>
                <button
                  type="button"
                  onClick={cancelNewShelfForm}
                  disabled={newShelfBusy}
                  data-testid="cart-new-shelf-cancel"
                  className="flex h-11 shrink-0 items-center rounded-[10px] px-2 text-[14px] leading-[18px] font-medium text-[var(--ink-2)] transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none active:opacity-70 disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
              {newShelfError ? (
                <p
                  role="alert"
                  data-testid="cart-new-shelf-error"
                  className="mt-1.5 text-[12px] leading-[16px] break-words text-[var(--danger)]"
                >
                  {newShelfError}
                </p>
              ) : null}
            </form>
          ) : null}

          {wishlist.length > 0 && (
            <div className="mt-0.5 pb-3">
              <p
                className="text-[13px] leading-[18px] font-semibold text-[var(--ink)]"
                data-testid="cart-count"
              >
                {positionsLabel(wishlist.length)}
              </p>
            </div>
          )}
        </div>

        <div
          ref={setListRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(24px,env(safe-area-inset-bottom))]"
        >
          {wishlist.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center px-6 py-16 text-center"
              data-testid="cart-empty"
            >
              <p className="text-[17px] leading-[22px] font-semibold text-[var(--ink)]">
                Your wishlist is empty
              </p>
              <p className="mt-2 max-w-[280px] text-[15px] leading-[20px] text-[var(--ink-2)]">
                Add a book with the Wishlist status.
              </p>
            </div>
          ) : (
            groups.map(({ shelf, items }, groupIndex) => {
              const isDropTarget = dropTargetId === shelf.id
              return (
                <section
                  key={shelf.id}
                  aria-labelledby={`${titleId}-group-${shelf.id}`}
                  data-testid={`cart-group-${shelf.id}`}
                  data-cart-group={shelf.id}
                  data-drop-target={isDropTarget ? 'true' : undefined}
                  className={[
                    'transition-colors duration-150',
                    groupIndex === 0 ? '' : 'mt-2',
                    isDropTarget ? 'bg-[var(--accent-tint)]' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <div className="flex items-baseline justify-between gap-3 px-4 pt-3 pb-1">
                    <h3
                      id={`${titleId}-group-${shelf.id}`}
                      className="text-[13px] leading-[18px] font-semibold text-[var(--ink-2)]"
                    >
                      {shelf.label}
                    </h3>
                    <span
                      data-testid={`cart-group-count-${shelf.id}`}
                      className="font-mono text-[13px] leading-[18px] font-semibold text-[var(--ink-2)] tabular-nums"
                    >
                      {items.length}
                    </span>
                  </div>

                  {items.length === 0 ? (
                    <div
                      data-testid={`cart-empty-group-${shelf.id}`}
                      className={[
                        'mx-4 mt-1 mb-3 flex min-h-[72px] items-center justify-center rounded-[12px] border border-dashed px-4 text-center text-[13px] leading-[18px] font-medium transition-colors duration-150',
                        isDropTarget
                          ? 'border-[var(--accent)] text-[var(--accent)]'
                          : 'border-[var(--line-strong)] text-[var(--ink-2)]',
                      ].join(' ')}
                    >
                      Empty shelf
                    </div>
                  ) : (
                    <div>
                      {items.map((book, index) => (
                        <CartRow
                          key={book.id}
                          book={book}
                          shelfLabel={categoryLabel(book.category, shelfList)}
                          divided={index < items.length - 1}
                          openSide={openRow?.id === book.id ? openRow.side : null}
                          busy={busy?.id === book.id ? busy.action : null}
                          locked={busy !== null || drag !== null}
                          dragging={drag?.book.id === book.id}
                          error={rowErrors[book.id] ?? null}
                          onOpenChange={handleRowOpenChange}
                          onSwipeStart={handleRowSwipeStart}
                          onSelect={handleSelectBook}
                          onAdd={handleAddToLibrary}
                          onRemove={handleRemoveFromCart}
                          onLongPressStart={handleLongPressStart}
                          onLongPressMove={handleLongPressMove}
                          onLongPressEnd={handleLongPressEnd}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )
            })
          )}
        </div>
      </Sheet>

      {drag
        ? createPortal(
            <div
              aria-hidden="true"
              data-testid="cart-drag-ghost"
              data-target-shelf={dragTargetShelf?.id}
              style={{
                position: 'fixed',
                left: drag.x - drag.offsetX,
                top: drag.y - drag.offsetY,
                width: drag.width,
                zIndex: 220,
                pointerEvents: 'none',
                touchAction: 'none',
              }}
              className="flex min-h-[76px] items-center gap-3 rounded-[12px] bg-[var(--surface)] px-4 py-3 text-left shadow-[0_2px_8px_rgba(20,20,18,0.10),0_18px_40px_rgba(20,20,18,0.22)] ring-1 ring-[var(--line-strong)]"
            >
              <Cover
                book={drag.book}
                className="h-[54px] w-9 shrink-0 rounded-[4px] shadow-[var(--elev-cover)]"
                imgClassName="rounded-[4px]"
              />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 block text-[15px] leading-[20px] font-semibold text-[var(--ink)]">
                  {drag.book.title}
                </span>
                <span className="mt-0.5 block truncate text-[13px] leading-[18px] text-[var(--ink-2)]">
                  {drag.book.author}
                </span>
                <span
                  className={[
                    'mt-1 block truncate text-[11px] leading-[13px] font-medium',
                    dragTargetShelf ? 'text-[var(--accent)]' : 'text-[var(--ink-2)]',
                  ].join(' ')}
                >
                  {dragTargetShelf
                    ? `Drop on: ${dragTargetShelf.label}`
                    : `Shelf: ${categoryLabel(drag.book.category, shelfList)}`}
                </span>
              </span>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
