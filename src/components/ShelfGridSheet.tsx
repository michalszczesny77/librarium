import { useEffect, useId, useRef, useState } from 'react'
import type { Book, LibraryResponse } from '../../shared/types.js'
import { api, apiErrorMessage } from '../api.js'
import { moveBookToIndex, sameBookOrder } from '../lib/shelfDrag.js'
import { Cover } from './Cover.js'
import { Sheet } from './Sheet.js'
import { StatusPill } from './StatusPill.js'
import { formatBooksCount } from './ShelfSection.js'

const LONG_PRESS_MS = 420
const MOVE_CANCEL_PX = 10
const CLICK_SUPPRESS_FALLBACK_MS = 1200
const AUTOSCROLL_EDGE_PX = 56
const AUTOSCROLL_MAX_STEP = 14

export interface ShelfGridSheetProps {
  open: boolean
  onClose: () => void
  shelfId: string
  title: string
  books: Book[]
  onOpenBook: (book: Book) => void
  onUpdated: (library: LibraryResponse) => void
}

interface PendingPress {
  pointerId: number
  bookId: string
  startX: number
  startY: number
  timer: number
  tileEl: HTMLElement
}

interface ActiveDrag {
  pointerId: number
  bookId: string
  startX: number
  startY: number
  lastX: number
  lastY: number
  offsetX: number
  offsetY: number
  moved: number
  targetIndex: number
  needsTarget: boolean
  forceNext: boolean
  tileEl: HTMLElement
  scrollerEl: HTMLElement
  ghostEl: HTMLElement
  markerEl: HTMLElement
  prevOpacity: string
  prevTransition: string
  prevScrollerOverflowY: string
  prevScrollerTouchAction: string
  rafId: number
}

/** Kolejka jest widoczna w sekcji kolejek, na kafelku nie pokazujemy wtedy pilla. */
function showsStatusOnTile(book: Book): boolean {
  return (
    book.state === 'desk' ||
    book.state === 'nightstand' ||
    book.state === 'read' ||
    book.state === 'dnf'
  )
}

function createGhost(tileEl: HTMLElement, rect: DOMRect): HTMLElement {
  const clone = tileEl.cloneNode(true) as HTMLElement
  clone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'))
  clone
    .querySelectorAll('[data-book-id], [data-shelf-grid-tile], [data-testid]')
    .forEach((node) => {
      node.removeAttribute('data-book-id')
      node.removeAttribute('data-shelf-grid-tile')
      node.removeAttribute('data-testid')
    })
  clone.querySelectorAll('button, a, input').forEach((node) => {
    node.setAttribute('tabindex', '-1')
    node.setAttribute('draggable', 'false')
  })
  clone.removeAttribute('id')
  clone.removeAttribute('data-book-id')
  clone.removeAttribute('data-shelf-grid-tile')
  clone.removeAttribute('data-dragging')
  clone.removeAttribute('aria-haspopup')
  clone.setAttribute('data-testid', 'shelf-grid-ghost')
  clone.setAttribute('data-drag-ghost', 'true')
  clone.setAttribute('aria-hidden', 'true')
  clone.setAttribute('tabindex', '-1')
  clone.setAttribute('draggable', 'false')
  clone.style.position = 'fixed'
  clone.style.left = '0'
  clone.style.top = '0'
  clone.style.width = `${rect.width}px`
  clone.style.margin = '0'
  clone.style.pointerEvents = 'none'
  clone.style.zIndex = '300'
  clone.style.opacity = '0.96'
  clone.style.filter = 'drop-shadow(0 12px 26px rgba(20, 20, 18, 0.32))'
  clone.style.transformOrigin = 'center center'
  clone.style.willChange = 'transform'
  clone.style.transition = 'none'
  clone.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0) scale(1.04)`
  clone.classList.add('pointer-events-none', 'select-none')
  return clone
}

function createMarker(): HTMLElement {
  const marker = document.createElement('div')
  marker.setAttribute('aria-hidden', 'true')
  marker.setAttribute('data-testid', 'shelf-grid-marker')
  marker.style.position = 'fixed'
  marker.style.left = '0'
  marker.style.top = '0'
  marker.style.width = '3px'
  marker.style.height = '0px'
  marker.style.pointerEvents = 'none'
  marker.style.zIndex = '250'
  marker.style.display = 'none'
  marker.style.background = 'var(--accent)'
  marker.style.borderRadius = '2px'
  marker.style.boxShadow = '0 1px 6px rgba(11, 103, 208, 0.35)'
  marker.style.willChange = 'transform, height'
  return marker
}

/**
 * Pierwszy kafelek, przed którym ma wylądować przeciągany element.
 * Iteracja w kolejności DOM: pointer powyżej wiersza kafelka albo w tym samym
 * wierszu po lewej od środka kafelka wyznacza indeks wstawienia.
 */
function computeTargetIndex(tiles: HTMLElement[], x: number, y: number): number {
  for (let index = 0; index < tiles.length; index += 1) {
    const rect = tiles[index].getBoundingClientRect()
    if (y < rect.top) return index
    if (y <= rect.bottom && x < rect.left + rect.width / 2) return index
  }
  return tiles.length
}

function paintMarker(
  marker: HTMLElement,
  tiles: HTMLElement[],
  targetIndex: number,
  gridEl: HTMLElement | null,
): void {
  if (tiles.length === 0) {
    marker.style.display = 'none'
    return
  }
  let gap = 12
  if (gridEl) {
    const columnGap = Number.parseFloat(window.getComputedStyle(gridEl).columnGap)
    if (Number.isFinite(columnGap) && columnGap >= 0) gap = columnGap
  }
  let lineX: number
  let reference: DOMRect
  if (targetIndex <= 0) {
    reference = tiles[0].getBoundingClientRect()
    lineX = reference.left - gap / 2
  } else if (targetIndex >= tiles.length) {
    reference = tiles[tiles.length - 1].getBoundingClientRect()
    lineX = reference.right + gap / 2
  } else {
    const prev = tiles[targetIndex - 1].getBoundingClientRect()
    const next = tiles[targetIndex].getBoundingClientRect()
    reference = next
    if (next.top >= prev.bottom - 1) {
      // Wstawienie na początku nowego wiersza siatki.
      lineX = next.left - gap / 2
    } else {
      lineX = (prev.right + next.left) / 2
    }
  }
  const clampedX = Math.max(2, Math.min(window.innerWidth - 5, lineX - 1.5))
  marker.style.display = 'block'
  marker.style.transform = `translate3d(${clampedX}px, ${reference.top}px, 0)`
  marker.style.height = `${reference.height}px`
}

export function ShelfGridSheet({
  open,
  onClose,
  shelfId,
  title,
  books,
  onOpenBook,
  onUpdated,
}: ShelfGridSheetProps) {
  const titleId = useId()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const optionsRef = useRef({ shelfId, books, onOpenBook, onUpdated })
  optionsRef.current = { shelfId, books, onOpenBook, onUpdated }
  const savingRef = useRef(false)
  const suppressClickRef = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) setError(null)
  }, [open, shelfId])

  useEffect(() => {
    if (!open) return

    let pending: PendingPress | null = null
    let active: ActiveDrag | null = null
    let suppressTimer: number | null = null

    function getScroller(): HTMLElement | null {
      return scrollerRef.current
    }

    function getTiles(): HTMLElement[] {
      const scroller = getScroller()
      if (!scroller) return []
      return Array.from(scroller.querySelectorAll<HTMLElement>('[data-shelf-grid-tile]'))
    }

    function clearPending(): void {
      if (!pending) return
      window.clearTimeout(pending.timer)
      pending = null
    }

    function clearSuppressTimer(): void {
      if (suppressTimer === null) return
      window.clearTimeout(suppressTimer)
      suppressTimer = null
    }

    function resetSuppression(): void {
      suppressClickRef.current = false
      clearSuppressTimer()
    }

    function armSuppression(): void {
      suppressClickRef.current = true
      clearSuppressTimer()
      suppressTimer = window.setTimeout(() => {
        suppressTimer = null
        suppressClickRef.current = false
      }, CLICK_SUPPRESS_FALLBACK_MS)
    }

    function preventTouchMove(event: TouchEvent): void {
      if (active) event.preventDefault()
    }

    function preventWheel(event: WheelEvent): void {
      if (active) event.preventDefault()
    }

    function preventSelect(event: Event): void {
      if (active) event.preventDefault()
    }

    function preventContextMenu(event: Event): void {
      if (active) event.preventDefault()
    }

    function cleanupActive(): void {
      const drag = active
      if (!drag) return
      active = null
      window.cancelAnimationFrame(drag.rafId)
      try {
        if (drag.tileEl.hasPointerCapture(drag.pointerId)) {
          drag.tileEl.releasePointerCapture(drag.pointerId)
        }
      } catch {
        /* pointer capture mógł już zostać zwolniony */
      }
      window.removeEventListener('touchmove', preventTouchMove)
      window.removeEventListener('wheel', preventWheel)
      window.removeEventListener('selectstart', preventSelect, true)
      window.removeEventListener('contextmenu', preventContextMenu, true)
      drag.ghostEl.remove()
      drag.markerEl.remove()
      drag.tileEl.style.opacity = drag.prevOpacity
      drag.tileEl.style.transition = drag.prevTransition
      drag.tileEl.removeAttribute('data-dragging')
      drag.scrollerEl.style.overflowY = drag.prevScrollerOverflowY
      drag.scrollerEl.style.touchAction = drag.prevScrollerTouchAction
      document.body.removeAttribute('data-shelf-grid-dragging')
    }

    function paintFor(drag: ActiveDrag, targetIndex: number, tiles: HTMLElement[]): void {
      drag.targetIndex = targetIndex
      const gridEl = drag.scrollerEl.querySelector<HTMLElement>('[data-shelf-grid]')
      paintMarker(drag.markerEl, tiles, targetIndex, gridEl)
    }

    function refreshTarget(drag: ActiveDrag, force: boolean): void {
      const tiles = getTiles()
      const next = computeTargetIndex(tiles, drag.lastX, drag.lastY)
      if (!force && next === drag.targetIndex) return
      paintFor(drag, next, tiles)
    }

    function positionGhost(drag: ActiveDrag): void {
      const x = drag.lastX - drag.offsetX
      const y = drag.lastY - drag.offsetY
      drag.ghostEl.style.transform = `translate3d(${x}px, ${y}px, 0) scale(1.04)`
    }

    function tick(): void {
      const drag = active
      if (!drag) return
      const scroller = drag.scrollerEl
      const scrollerRect = scroller.getBoundingClientRect()
      let delta = 0
      if (drag.lastY < scrollerRect.top + AUTOSCROLL_EDGE_PX) {
        delta = -Math.min(
          AUTOSCROLL_MAX_STEP,
          Math.max(2, Math.ceil((scrollerRect.top + AUTOSCROLL_EDGE_PX - drag.lastY) / 4)),
        )
      } else if (drag.lastY > scrollerRect.bottom - AUTOSCROLL_EDGE_PX) {
        delta = Math.min(
          AUTOSCROLL_MAX_STEP,
          Math.max(
            2,
            Math.ceil((drag.lastY - (scrollerRect.bottom - AUTOSCROLL_EDGE_PX)) / 4),
          ),
        )
      }
      if (delta !== 0) {
        const before = scroller.scrollTop
        const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
        const next = Math.max(0, Math.min(max, before + delta))
        if (next !== before) {
          scroller.scrollTop = next
          drag.needsTarget = true
          drag.forceNext = true
        }
      }
      if (drag.needsTarget) {
        drag.needsTarget = false
        const force = drag.forceNext
        drag.forceNext = false
        refreshTarget(drag, force)
      }
      drag.rafId = window.requestAnimationFrame(tick)
    }

    async function persistOrder(nextIds: string[]): Promise<void> {
      const { shelfId: currentShelfId, onUpdated: notify } = optionsRef.current
      savingRef.current = true
      setSaving(true)
      setError(null)
      try {
        const lib = await api.reorderShelf(currentShelfId, nextIds)
        notify(lib)
      } catch (err) {
        setError(apiErrorMessage(err, 'Could not change the order. Try again.'))
      } finally {
        savingRef.current = false
        setSaving(false)
      }
    }

    function startDrag(press: PendingPress): void {
      if (savingRef.current) return
      const scrollerEl = getScroller()
      if (!scrollerEl) return
      const tiles = getTiles()
      const fromIndex = tiles.indexOf(press.tileEl)
      if (fromIndex === -1) return
      const rect = press.tileEl.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const ghostEl = createGhost(press.tileEl, rect)
      const markerEl = createMarker()
      document.body.appendChild(ghostEl)
      document.body.appendChild(markerEl)
      try {
        press.tileEl.setPointerCapture(press.pointerId)
      } catch {
        /* brak wsparcia pointer capture, zdarzenia i tak trafiają do window */
      }
      const drag: ActiveDrag = {
        pointerId: press.pointerId,
        bookId: press.bookId,
        startX: press.startX,
        startY: press.startY,
        lastX: press.startX,
        lastY: press.startY,
        offsetX: press.startX - rect.left,
        offsetY: press.startY - rect.top,
        moved: 0,
        targetIndex: fromIndex,
        needsTarget: true,
        forceNext: true,
        tileEl: press.tileEl,
        scrollerEl,
        ghostEl,
        markerEl,
        prevOpacity: press.tileEl.style.opacity,
        prevTransition: press.tileEl.style.transition,
        prevScrollerOverflowY: scrollerEl.style.overflowY,
        prevScrollerTouchAction: scrollerEl.style.touchAction,
        rafId: 0,
      }
      active = drag
      press.tileEl.style.transition = 'opacity 120ms ease-out'
      press.tileEl.style.opacity = '0.32'
      press.tileEl.setAttribute('data-dragging', 'true')
      scrollerEl.style.overflowY = 'hidden'
      scrollerEl.style.touchAction = 'none'
      document.body.setAttribute('data-shelf-grid-dragging', 'true')
      window.addEventListener('touchmove', preventTouchMove, { passive: false })
      window.addEventListener('wheel', preventWheel, { passive: false })
      window.addEventListener('selectstart', preventSelect, true)
      window.addEventListener('contextmenu', preventContextMenu, true)
      setError(null)
      drag.rafId = window.requestAnimationFrame(tick)
    }

    function onPointerDown(event: PointerEvent): void {
      resetSuppression()
      if (active) return
      if (savingRef.current) return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      if (event.isPrimary === false) return
      const target = event.target as Element | null
      const tileEl = target?.closest?.('[data-shelf-grid-tile]') as HTMLElement | null
      if (!tileEl) return
      const scroller = getScroller()
      if (!scroller || !scroller.contains(tileEl)) return
      const bookId = tileEl.getAttribute('data-book-id')
      if (!bookId) return
      clearPending()
      const pointerId = event.pointerId
      const timer = window.setTimeout(() => {
        if (!pending || pending.pointerId !== pointerId) return
        const press = pending
        pending = null
        armSuppression()
        try {
          if (typeof navigator.vibrate === 'function') navigator.vibrate(8)
        } catch {
          /* ignorujemy */
        }
        startDrag(press)
      }, LONG_PRESS_MS)
      pending = {
        pointerId,
        bookId,
        startX: event.clientX,
        startY: event.clientY,
        timer,
        tileEl,
      }
    }

    function onPointerMove(event: PointerEvent): void {
      if (pending && pending.pointerId === event.pointerId) {
        const dx = event.clientX - pending.startX
        const dy = event.clientY - pending.startY
        if (Math.hypot(dx, dy) > MOVE_CANCEL_PX) clearPending()
        return
      }
      const drag = active
      if (!drag || drag.pointerId !== event.pointerId) return
      drag.lastX = event.clientX
      drag.lastY = event.clientY
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY)
      if (distance > drag.moved) drag.moved = distance
      drag.needsTarget = true
      positionGhost(drag)
    }

    function onPointerUp(event: PointerEvent): void {
      if (pending && pending.pointerId === event.pointerId) {
        clearPending()
        return
      }
      const drag = active
      if (!drag || drag.pointerId !== event.pointerId) return
      drag.lastX = event.clientX
      drag.lastY = event.clientY
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY)
      if (distance > drag.moved) drag.moved = distance
      const tiles = getTiles()
      const finalTarget = computeTargetIndex(tiles, event.clientX, event.clientY)
      const { bookId, moved } = drag
      cleanupActive()
      armSuppression()
      if (moved <= MOVE_CANCEL_PX) {
        const book = optionsRef.current.books.find((item) => item.id === bookId)
        if (book) optionsRef.current.onOpenBook(book)
        return
      }
      const currentIds = optionsRef.current.books.map((item) => item.id)
      const nextIds = moveBookToIndex(currentIds, bookId, finalTarget)
      if (sameBookOrder(currentIds, nextIds)) return
      void persistOrder(nextIds)
    }

    function onPointerCancel(event: PointerEvent): void {
      if (pending && pending.pointerId === event.pointerId) {
        clearPending()
        return
      }
      const drag = active
      if (drag && drag.pointerId === event.pointerId) {
        cleanupActive()
        armSuppression()
      }
    }

    function onLostPointerCapture(event: PointerEvent): void {
      const drag = active
      if (drag && drag.pointerId === event.pointerId) {
        cleanupActive()
        armSuppression()
      }
    }

    function onTouchMovePending(event: TouchEvent): void {
      if (!pending || event.touches.length === 0) return
      const touch = event.touches[0]
      const distance = Math.hypot(
        touch.clientX - pending.startX,
        touch.clientY - pending.startY,
      )
      if (distance > MOVE_CANCEL_PX) clearPending()
    }

    function onClickCapture(event: MouseEvent): void {
      if (!suppressClickRef.current) return
      const target = event.target as Element | null
      if (!target || typeof target.closest !== 'function') return
      if (!target.closest('[data-shelf-grid-tile]')) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      resetSuppression()
    }

    function onDragStart(event: DragEvent): void {
      if (active || pending) event.preventDefault()
    }

    function onWindowBlur(): void {
      clearPending()
      if (active) cleanupActive()
    }

    window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true })
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerup', onPointerUp, { passive: true })
    window.addEventListener('pointercancel', onPointerCancel, { passive: true })
    window.addEventListener('lostpointercapture', onLostPointerCapture, true)
    window.addEventListener('touchmove', onTouchMovePending, { passive: true })
    window.addEventListener('click', onClickCapture, true)
    window.addEventListener('dragstart', onDragStart, true)
    window.addEventListener('blur', onWindowBlur)

    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('lostpointercapture', onLostPointerCapture, true)
      window.removeEventListener('touchmove', onTouchMovePending)
      window.removeEventListener('click', onClickCapture, true)
      window.removeEventListener('dragstart', onDragStart, true)
      window.removeEventListener('blur', onWindowBlur)
      clearPending()
      cleanupActive()
      resetSuppression()
    }
  }, [open])

  return (
    <Sheet
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      desktopWidth={760}
      testId="shelf-grid-sheet"
    >
      <div className="flex shrink-0 items-start justify-between gap-3 px-4 pt-1 lg:px-6 lg:pt-4">
        <div className="min-w-0">
          <h2
            id={titleId}
            className="m-0 text-[22px] leading-[28px] font-bold tracking-[-0.015em] text-[var(--ink)]"
          >
            {title}
          </h2>
          <p
            data-testid="shelf-grid-count"
            className="m-0 mt-0.5 text-[12px] leading-[16px] font-medium text-[var(--ink-2)]"
          >
            {formatBooksCount(books.length)}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          data-testid="shelf-grid-done"
          className="-mr-2 flex min-h-[44px] shrink-0 items-center rounded-[10px] px-2 text-[17px] leading-[22px] font-semibold text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 motion-reduce:transition-none"
        >
          Done
        </button>
      </div>

      <div
        ref={scrollerRef}
        data-testid="shelf-grid-scroller"
        data-sheet-swipe-ignore=""
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-[max(24px,env(safe-area-inset-bottom))] lg:px-6 lg:pt-4 lg:pb-8"
      >
        {error ? (
          <p
            role="alert"
            data-testid="shelf-grid-error"
            className="m-0 mb-3 rounded-[10px] bg-[var(--danger-tint)] px-3 py-2 text-[13px] leading-[18px] text-[var(--danger)]"
          >
            {error}
          </p>
        ) : null}

        {books.length === 0 ? (
          <div
            data-testid="shelf-grid-empty"
            className="flex flex-col items-center justify-center px-4 py-12 text-center"
          >
            <p className="m-0 text-[15px] leading-[20px] text-[var(--ink-2)]">
              No books on this shelf.
            </p>
          </div>
        ) : (
          <>
            {books.length > 1 ? (
              <p className="m-0 mb-3 text-[12px] leading-[16px] text-[var(--ink-2)]">
                Touch and hold a tile, then drag to reorder.
              </p>
            ) : null}
            <div
              data-testid="shelf-grid"
              data-shelf-grid=""
              aria-label={`Books on shelf: ${title}`}
              aria-busy={saving || undefined}
              className="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 lg:grid-cols-5 lg:gap-x-5"
            >
              {books.map((book, index) => (
                <button
                  key={book.id}
                  type="button"
                  data-testid={`shelf-grid-tile-${book.id}`}
                  data-book-id={book.id}
                  data-shelf-grid-tile={book.id}
                  draggable={false}
                  onDragStart={(event) => event.preventDefault()}
                  onContextMenu={(event) => event.preventDefault()}
                  onClick={() => {
                    if (savingRef.current) return
                    onOpenBook(book)
                  }}
                  aria-haspopup="dialog"
                  className="group flex w-full min-w-0 flex-col rounded-[10px] p-0 text-left select-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none"
                  style={{
                    WebkitTouchCallout: 'none',
                    WebkitUserSelect: 'none',
                    userSelect: 'none',
                  }}
                >
                  <Cover
                    book={book}
                    priority={index < 12}
                    className="w-full rounded-[8px] shadow-[var(--elev-cover),0_0_0_0.5px_var(--cover-hairline)]"
                    imgClassName="rounded-[8px]"
                  />
                  <span className="mt-2 line-clamp-2 min-h-[36px] text-[13px] leading-[18px] font-semibold text-ink">
                    {book.title}
                  </span>
                  <span className="mt-1.5 flex min-h-[24px] min-w-0 items-center">
                    {showsStatusOnTile(book) ? (
                      <StatusPill state={book.state} queuePosition={book.queuePosition} />
                    ) : null}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </Sheet>
  )
}
