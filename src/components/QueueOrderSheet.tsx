import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Reorder, useDragControls, useReducedMotion } from 'framer-motion'
import { ChevronDown, ChevronUp, GripVertical, Loader2, Pin, Plus, X } from 'lucide-react'
import type { Book, LibraryResponse } from '../../shared/types.js'
import { api, apiErrorMessage } from '../api.js'
import { Cover } from './Cover.js'
import { Sheet } from './Sheet.js'
import { StatusPill } from './StatusPill.js'

type QueueKey = 'queue_desk' | 'queue_night'
type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

const QUEUES: QueueKey[] = ['queue_desk', 'queue_night']
const SAVED_VISIBLE_MS = 1500

const QUEUE_NAMES: Record<QueueKey, string> = {
  queue_desk: 'Desk',
  queue_night: 'Nightstand',
}

export interface QueueOrderSheetProps {
  open: boolean
  onClose: () => void
  books: Book[]
  onReordered: (library: LibraryResponse) => void
  initialQueue: 'queue_desk' | 'queue_night'
}

interface QueueRowProps {
  book: Book
  index: number
  total: number
  reduceMotion: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onDragEnd: () => void
  onRemove: () => void
  removing: boolean
  disabled: boolean
}

function RemoveFromQueueButton({
  book,
  onRemove,
  busy,
  disabled,
}: {
  book: Book
  onRemove: () => void
  busy: boolean
  disabled: boolean
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onRemove}
      disabled={disabled}
      aria-label="Remove from queue"
      title="Remove from queue"
      data-testid={`queue-remove-${book.id}`}
      className="queue-icon-btn flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none disabled:opacity-40"
    >
      {busy ? (
        <Loader2
          size={18}
          strokeWidth={1.75}
          aria-hidden="true"
          className="animate-spin motion-reduce:animate-none"
        />
      ) : (
        <X size={18} strokeWidth={1.75} aria-hidden="true" />
      )}
    </button>
  )
}

function QueueRow({
  book,
  index,
  total,
  reduceMotion,
  onMoveUp,
  onMoveDown,
  onDragEnd,
  onRemove,
  removing,
  disabled,
}: QueueRowProps): JSX.Element {
  const dragControls = useDragControls()
  const [dragging, setDragging] = useState(false)

  return (
    <Reorder.Item
      value={book}
      dragListener={false}
      dragControls={dragControls}
      onDragStart={() => setDragging(true)}
      onDragEnd={() => {
        setDragging(false)
        onDragEnd()
      }}
      transition={
        reduceMotion ? { duration: 0.001 } : { type: 'spring', stiffness: 420, damping: 38 }
      }
      data-testid={`queue-row-${book.id}`}
      className={[
        'relative flex min-h-[60px] items-center gap-1 bg-[var(--surface)] pr-2 pl-3 select-none lg:gap-1.5 lg:pr-3 lg:pl-4',
        dragging ? 'z-10 rounded-[12px] shadow-[var(--elev-cover)]' : '',
      ].join(' ')}
    >
      <span
        aria-hidden="true"
        onPointerDown={(event) => {
          dragControls.start(event)
        }}
        data-testid={`queue-drag-${book.id}`}
        className="flex h-11 w-7 shrink-0 touch-none cursor-grab items-center justify-center rounded-[8px] text-[var(--ink-3)] active:cursor-grabbing lg:w-8"
      >
        <GripVertical size={18} strokeWidth={1.75} aria-hidden="true" />
      </span>

      <span className="w-5 shrink-0 font-mono text-[12px] leading-[18px] text-[var(--ink-2)] tabular-nums lg:w-6 lg:text-[13px]">
        {String(index + 1).padStart(2, '0')}
      </span>

      <div className="shrink-0">
        <Cover
          book={book}
          className="h-[42px] w-[28px] rounded-[4px] shadow-[var(--elev-cover)]"
          imgClassName="rounded-[4px]"
        />
      </div>

      <span className="line-clamp-2 min-w-0 flex-1 px-1 text-[15px] leading-[20px] font-semibold text-[var(--ink)] lg:px-1.5">
        {book.title}
      </span>

      <div className="flex shrink-0 items-center">
        <button
          type="button"
          onClick={onMoveUp}
          disabled={disabled || index === 0}
          aria-label={`Move up: ${book.title}`}
          data-testid={`queue-up-${book.id}`}
          className="queue-icon-btn flex h-11 w-10 items-center justify-center rounded-full text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none disabled:opacity-30"
        >
          <ChevronUp size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onMoveDown}
          disabled={disabled || index === total - 1}
          aria-label={`Move down: ${book.title}`}
          data-testid={`queue-down-${book.id}`}
          className="queue-icon-btn flex h-11 w-10 items-center justify-center rounded-full text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none disabled:opacity-30"
        >
          <ChevronDown size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <RemoveFromQueueButton
          book={book}
          onRemove={onRemove}
          busy={removing}
          disabled={disabled}
        />
      </div>

      <span
        aria-hidden="true"
        className="pointer-events-none absolute right-4 bottom-0 left-4 h-px bg-[var(--line)]"
      />
    </Reorder.Item>
  )
}

function sortedQueue(list: Book[], queue: QueueKey): Book[] {
  return list
    .filter((b) => b.state === queue)
    .slice()
    .sort(
      (a, b) =>
        (a.queuePosition ?? Number.MAX_SAFE_INTEGER) -
        (b.queuePosition ?? Number.MAX_SAFE_INTEGER),
    )
}

/** Przypięta książka aktywna dla kolejki: desk dla Biurka, nightstand dla Szafki nocnej. */
function activeBookFor(list: Book[], queue: QueueKey): Book | null {
  const slot = queue === 'queue_desk' ? 'desk' : 'nightstand'
  return list.find((b) => b.state === slot) ?? null
}

/** Heurystyka przydziału grup Przeczytane / Nie czytam: fikcja i inne → Szafka nocna, reszta → Biurko. */
function isNightTrack(category: Book['category']): boolean {
  return category === 'fikcja' || category === 'inne'
}

function byTitle(a: Book, b: Book): number {
  return a.title.localeCompare(b.title, 'en-US')
}

const GROUP_HEADING_CLASS =
  'm-0 px-4 pt-4 pb-1.5 text-[12px] leading-[16px] font-semibold tracking-[0.01em] text-[var(--ink-2)] lg:px-6'

/** Spokojny, nienumerowany wiersz grupy Przeczytane / Nie czytam (bez drag, strzałek i usuwania). */
function QuietStatusRow({ book, testId }: { book: Book; testId: string }): JSX.Element {
  return (
    <div
      data-testid={testId}
      className="relative flex min-h-[64px] items-center gap-3 bg-[var(--surface)] px-4 py-2 lg:px-6"
    >
      <div className="shrink-0">
        <Cover
          book={book}
          className="h-[42px] w-[28px] rounded-[4px] shadow-[var(--elev-cover)]"
          imgClassName="rounded-[4px]"
        />
      </div>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] leading-[20px] font-semibold text-[var(--ink)]">
          {book.title}
        </span>
        <span className="block truncate text-[13px] leading-[18px] text-[var(--ink-2)]">
          {book.author}
        </span>
        <span className="mt-1 flex min-w-0">
          <StatusPill state={book.state} queuePosition={book.queuePosition} />
        </span>
      </span>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute right-4 bottom-0 left-4 h-px bg-[var(--line)]"
      />
    </div>
  )
}

/** Niedragowalny wiersz informacyjny z aktualnie czytaną książką na górze taba. */
function ActivePinnedRow({
  book,
  queue,
  onRemove,
  removing,
  disabled,
}: {
  book: Book
  queue: QueueKey
  onRemove: () => void
  removing: boolean
  disabled: boolean
}): JSX.Element {
  const isDesk = queue === 'queue_desk'
  const slotLabel = isDesk ? 'Desk' : 'Nightstand'
  const fg = isDesk ? 'var(--st-desk-fg)' : 'var(--st-night-fg)'
  const dot = isDesk ? 'var(--st-desk-dot)' : 'var(--st-night-dot)'
  return (
    <div
      data-testid={isDesk ? 'queue-active-desk' : 'queue-active-night'}
      aria-label={`Reading now (${slotLabel}): ${book.title}`}
      className="relative flex min-h-[60px] items-center gap-1 bg-[var(--surface)] pr-2 pl-3 select-none lg:gap-1.5 lg:pr-3 lg:pl-4"
    >
      <span
        aria-hidden="true"
        className="flex h-11 w-7 shrink-0 items-center justify-center rounded-[8px] lg:w-8"
        style={{ color: dot }}
      >
        <Pin size={16} strokeWidth={1.75} />
      </span>
      <div className="shrink-0">
        <Cover
          book={book}
          className="h-[42px] w-[28px] rounded-[4px] shadow-[var(--elev-cover)]"
          imgClassName="rounded-[4px]"
        />
      </div>
      <span className="min-w-0 flex-1 px-1 lg:px-1.5">
        <span
          className="block text-[12px] leading-[16px] font-semibold"
          style={{ color: fg }}
        >
          {slotLabel} · reading now
        </span>
        <span className="block truncate text-[15px] leading-[20px] font-semibold text-[var(--ink)]">
          {book.title}
        </span>
      </span>
      <RemoveFromQueueButton
        book={book}
        onRemove={onRemove}
        busy={removing}
        disabled={disabled}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute right-4 bottom-0 left-4 h-px bg-[var(--line)]"
      />
    </div>
  )
}

export function QueueOrderSheet({
  open,
  onClose,
  books,
  onReordered,
  initialQueue,
}: QueueOrderSheetProps): JSX.Element {
  const titleId = useId()
  const baseId = useId()
  const reduceMotion = useReducedMotion() === true
  const onReorderedRef = useRef(onReordered)
  onReorderedRef.current = onReordered

  const deskFromProps = useMemo(() => sortedQueue(books, 'queue_desk'), [books])
  const nightFromProps = useMemo(() => sortedQueue(books, 'queue_night'), [books])
  // App może przekazać tylko książki z kolejek; wtedy pełną bibliotekę (aktywna książka + kandydaci do kolejki) dociągamy z API.
  const propsOnlyQueues = useMemo(
    () => books.every((b) => b.state === 'queue_desk' || b.state === 'queue_night'),
    [books],
  )
  const [libraryBooks, setLibraryBooks] = useState<Book[] | null>(null)
  useEffect(() => {
    if (!open || !propsOnlyQueues) return
    let cancelled = false
    void api
      .getLibrary()
      .then((lib) => {
        if (!cancelled) setLibraryBooks(lib.books)
      })
      .catch(() => {
        if (!cancelled) setLibraryBooks((prev) => prev ?? [])
      })
    return () => {
      cancelled = true
    }
  }, [open, propsOnlyQueues])
  const allLibraryBooks = useMemo(
    () => (propsOnlyQueues ? (libraryBooks ?? []) : books),
    [propsOnlyQueues, libraryBooks, books],
  )

  const propsQueuesRef = useRef<Record<QueueKey, Book[]>>({
    queue_desk: deskFromProps,
    queue_night: nightFromProps,
  })
  propsQueuesRef.current = { queue_desk: deskFromProps, queue_night: nightFromProps }

  const membershipKey = useMemo(
    () =>
      deskFromProps
        .map((b) => b.id)
        .sort()
        .join(',') +
      '::' +
      nightFromProps
        .map((b) => b.id)
        .sort()
        .join(','),
    [deskFromProps, nightFromProps],
  )

  const [activeQueue, setActiveQueue] = useState<QueueKey>(initialQueue)
  const [lists, setLists] = useState<Record<QueueKey, Book[]>>({
    queue_desk: deskFromProps,
    queue_night: nightFromProps,
  })
  const listsRef = useRef(lists)
  listsRef.current = lists

  const [statuses, setStatuses] = useState<Record<QueueKey, SaveStatus>>({
    queue_desk: 'idle',
    queue_night: 'idle',
  })
  const [queueErrors, setQueueErrors] = useState<Record<QueueKey, string | null>>({
    queue_desk: null,
    queue_night: null,
  })
  const [pickerOpen, setPickerOpen] = useState(false)
  const [readOpen, setReadOpen] = useState(false)
  const [addingId, setAddingId] = useState<string | null>(null)
  const [addError, setAddError] = useState<string | null>(null)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)

  const savingRef = useRef<Record<QueueKey, boolean>>({
    queue_desk: false,
    queue_night: false,
  })
  const pendingIdsRef = useRef<Record<QueueKey, string[] | null>>({
    queue_desk: null,
    queue_night: null,
  })
  const confirmedRef = useRef<Record<QueueKey, string[]>>({
    queue_desk: deskFromProps.map((b) => b.id),
    queue_night: nightFromProps.map((b) => b.id),
  })
  const savedTimersRef = useRef<Record<QueueKey, number | null>>({
    queue_desk: null,
    queue_night: null,
  })
  const saveGenRef = useRef<Record<QueueKey, number>>({
    queue_desk: 0,
    queue_night: 0,
  })

  // Domyślny tab przy otwarciu i synchronizacja przy zmianie propa.
  useEffect(() => {
    if (open) setActiveQueue(initialQueue)
  }, [open, initialQueue])

  // Picker dodawania zamyka się przy zmianie taba lub zamknięciu arkusza.
  useEffect(() => {
    setPickerOpen(false)
    setReadOpen(false)
    setAddingId(null)
    setAddError(null)
    setRemovingId(null)
    setRemoveError(null)
  }, [open, activeQueue])

  // Synchronizacja z propsami przy otwarciu i zmianie składu którejś kolejki.
  useEffect(() => {
    if (!open) return
    const fresh: Record<QueueKey, Book[]> = {
      queue_desk: propsQueuesRef.current.queue_desk,
      queue_night: propsQueuesRef.current.queue_night,
    }
    for (const queue of QUEUES) {
      saveGenRef.current[queue] += 1
      if (savedTimersRef.current[queue] !== null) {
        window.clearTimeout(savedTimersRef.current[queue] as number)
        savedTimersRef.current[queue] = null
      }
      pendingIdsRef.current[queue] = null
      confirmedRef.current[queue] = fresh[queue].map((b) => b.id)
    }
    listsRef.current = fresh
    setLists(fresh)
    setStatuses({ queue_desk: 'idle', queue_night: 'idle' })
    setQueueErrors({ queue_desk: null, queue_night: null })
  }, [open, membershipKey])

  useEffect(() => {
    return () => {
      for (const queue of QUEUES) {
        if (savedTimersRef.current[queue] !== null) {
          window.clearTimeout(savedTimersRef.current[queue] as number)
        }
      }
    }
  }, [])

  function setQueueStatus(queue: QueueKey, status: SaveStatus) {
    setStatuses((prev) => (prev[queue] === status ? prev : { ...prev, [queue]: status }))
  }

  function commitList(queue: QueueKey, next: Book[]) {
    const updated = { ...listsRef.current, [queue]: next }
    listsRef.current = updated
    setLists(updated)
  }

  function rollbackQueue(queue: QueueKey) {
    const current = listsRef.current[queue]
    const byId = new Map(current.map((b) => [b.id, b]))
    const fallback = new Map(propsQueuesRef.current[queue].map((b) => [b.id, b]))
    const reverted = confirmedRef.current[queue]
      .map((id) => byId.get(id) ?? fallback.get(id))
      .filter((b): b is Book => Boolean(b))
    if (reverted.length > 0) commitList(queue, reverted)
  }

  async function runSaveLoop(queue: QueueKey): Promise<void> {
    if (savingRef.current[queue]) return
    savingRef.current[queue] = true
    try {
      while (pendingIdsRef.current[queue]) {
        const ids = pendingIdsRef.current[queue] as string[]
        pendingIdsRef.current[queue] = null
        const gen = saveGenRef.current[queue]
        if (savedTimersRef.current[queue] !== null) {
          window.clearTimeout(savedTimersRef.current[queue] as number)
          savedTimersRef.current[queue] = null
        }
        setQueueErrors((prev) => (prev[queue] === null ? prev : { ...prev, [queue]: null }))
        setQueueStatus(queue, 'saving')
        try {
          const lib = await api.reorder(ids, queue)
          if (saveGenRef.current[queue] !== gen) continue
          confirmedRef.current[queue] = ids
          onReorderedRef.current(lib)
          if (!pendingIdsRef.current[queue]) {
            setQueueStatus(queue, 'saved')
            savedTimersRef.current[queue] = window.setTimeout(() => {
              savedTimersRef.current[queue] = null
              setStatuses((prev) =>
                prev[queue] === 'saved' ? { ...prev, [queue]: 'idle' } : prev,
              )
            }, SAVED_VISIBLE_MS)
          }
        } catch (err) {
          if (saveGenRef.current[queue] !== gen) continue
          pendingIdsRef.current[queue] = null
          rollbackQueue(queue)
          setQueueErrors((prev) => ({
            ...prev,
            [queue]: apiErrorMessage(err, 'Could not save the order'),
          }))
          setQueueStatus(queue, 'error')
          break
        }
      }
    } finally {
      savingRef.current[queue] = false
      if (pendingIdsRef.current[queue]) void runSaveLoop(queue)
    }
  }

  function queueSave(queue: QueueKey, ids: string[]) {
    pendingIdsRef.current[queue] = ids
    if (!savingRef.current[queue]) void runSaveLoop(queue)
  }

  function moveItem(queue: QueueKey, index: number, delta: number) {
    const current = listsRef.current[queue]
    const target = index + delta
    if (target < 0 || target >= current.length) return
    const next = current.slice()
    ;[next[index], next[target]] = [next[target], next[index]]
    commitList(queue, next)
    queueSave(
      queue,
      next.map((b) => b.id),
    )
  }

  function handleDragReorder(queue: QueueKey, next: Book[]) {
    // W trakcie przeciągania tylko lokalnie; zapis dopiero po upuszczeniu.
    commitList(queue, next)
  }

  function handleItemDragEnd(queue: QueueKey) {
    const ids = listsRef.current[queue].map((b) => b.id)
    const confirmed = confirmedRef.current[queue]
    const sameAsConfirmed =
      ids.length === confirmed.length && ids.every((id, i) => id === confirmed[i])
    if (sameAsConfirmed && !savingRef.current[queue] && !pendingIdsRef.current[queue]) return
    queueSave(queue, ids)
  }

  function applyLibrary(lib: LibraryResponse) {
    const freshDesk = sortedQueue(lib.books, 'queue_desk')
    const freshNight = sortedQueue(lib.books, 'queue_night')
    const fresh: Record<QueueKey, Book[]> = {
      queue_desk: freshDesk,
      queue_night: freshNight,
    }
    for (const queue of QUEUES) {
      saveGenRef.current[queue] += 1
      if (savedTimersRef.current[queue] !== null) {
        window.clearTimeout(savedTimersRef.current[queue] as number)
        savedTimersRef.current[queue] = null
      }
      pendingIdsRef.current[queue] = null
      confirmedRef.current[queue] = fresh[queue].map((b) => b.id)
    }
    listsRef.current = fresh
    setLists(fresh)
    setStatuses((prev) => ({ ...prev, [activeQueue]: 'idle' }))
    setQueueErrors((prev) => ({ ...prev, [activeQueue]: null }))
    setLibraryBooks(lib.books)
    onReorderedRef.current(lib)
  }

  async function handleAddToQueue(book: Book) {
    if (addingId !== null) return
    setAddError(null)
    setAddingId(book.id)
    try {
      const lib = await api.patchBook(book.id, { state: activeQueue })
      applyLibrary(lib)
      setPickerOpen(false)
    } catch (err) {
      setAddError(
        apiErrorMessage(err, 'Could not add the book to the queue. Try again.'),
      )
    } finally {
      setAddingId(null)
    }
  }

  async function handleRemoveFromQueue(book: Book) {
    if (removingId !== null) return
    setRemoveError(null)
    setRemovingId(book.id)
    try {
      const lib = await api.patchBook(book.id, { state: 'dnf' })
      applyLibrary(lib)
    } catch (err) {
      setRemoveError(
        apiErrorMessage(err, 'Could not remove the book from the queue. Try again.'),
      )
    } finally {
      setRemovingId(null)
    }
  }

  const tabId = (queue: QueueKey) => `${baseId}-tab-${queue}`
  const panelId = `${baseId}-panel`

  function handleTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, queue: QueueKey) {
    if (
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return
    }
    event.preventDefault()
    let next: QueueKey
    if (event.key === 'Home') next = 'queue_desk'
    else if (event.key === 'End') next = 'queue_night'
    else next = queue === 'queue_desk' ? 'queue_night' : 'queue_desk'
    setActiveQueue(next)
    requestAnimationFrame(() => {
      document.getElementById(tabId(next))?.focus()
    })
  }

  const activeItems = lists[activeQueue]
  const activeName = QUEUE_NAMES[activeQueue]
  const activeStatus = statuses[activeQueue]
  const activePinned = activeBookFor(allLibraryBooks, activeQueue)
  const candidatesLoading = pickerOpen && propsOnlyQueues && libraryBooks === null
  const activeSlot = activeQueue === 'queue_desk' ? 'desk' : 'nightstand'
  const actionsBusy = removingId !== null || addingId !== null
  const isNightTab = activeQueue === 'queue_night'
  const readBooks = allLibraryBooks
    .filter((b) => b.state === 'read' && isNightTrack(b.category) === isNightTab)
    .slice()
    .sort(byTitle)
  const candidates = allLibraryBooks
    .filter(
      (b) =>
        b.state !== 'wishlist' &&
        b.state !== 'read' &&
        b.state !== 'dnf' &&
        b.state !== activeQueue &&
        b.state !== activeSlot &&
        b.id !== activePinned?.id,
    )
    .slice()
    .sort(byTitle)

  return (
    <Sheet
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      desktopWidth={480}
      testId="queue-order-sheet"
    >
      <div className="shrink-0 px-4 pt-1 lg:px-6 lg:pt-4">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-[17px] leading-[22px] font-semibold text-[var(--ink)]">
            Queue order
          </h2>
          <button
            type="button"
            onClick={onClose}
            data-testid="queue-sheet-done"
            className="-mr-2 flex min-h-[44px] items-center rounded-[10px] px-2 text-[17px] leading-[22px] font-semibold text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60"
          >
            Done
          </button>
        </div>

        <div
          role="tablist"
          aria-label="Queues"
          className="mt-2 mb-3 grid grid-cols-2 gap-1 rounded-[12px] bg-[var(--bg-fill)] p-1"
        >
          {QUEUES.map((queue) => {
            const active = activeQueue === queue
            return (
              <button
                key={queue}
                id={tabId(queue)}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={active ? 0 : -1}
                onClick={() => setActiveQueue(queue)}
                onKeyDown={(event) => handleTabKeyDown(event, queue)}
                data-testid={`queue-tab-${queue}`}
                className={[
                  'flex min-h-[44px] items-center justify-center gap-1 rounded-[10px] px-2 text-[15px] leading-[20px] font-semibold transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-fill)] focus-visible:outline-none motion-reduce:transition-none',
                  active
                    ? 'bg-[var(--surface)] text-[var(--ink)] ring-1 ring-[var(--line)]'
                    : 'text-[var(--ink-2)] hover:text-[var(--ink)]',
                ].join(' ')}
              >
                {QUEUE_NAMES[queue]} ({lists[queue].length})
              </button>
            )
          })}
        </div>

      </div>

      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={tabId(activeQueue)}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        {removeError ? (
          <p
            role="alert"
            data-testid="queue-remove-error"
            className="mx-4 mt-3 mb-1 rounded-[10px] bg-[var(--danger-tint)] px-3 py-2 text-[13px] leading-[18px] text-[var(--danger)] lg:mx-6"
          >
            {removeError}
          </p>
        ) : null}
        {activePinned ? (
          <ActivePinnedRow
            book={activePinned}
            queue={activeQueue}
            onRemove={() => {
              void handleRemoveFromQueue(activePinned)
            }}
            removing={removingId === activePinned.id}
            disabled={actionsBusy}
          />
        ) : null}
        {pickerOpen ? (
          <div data-testid="queue-add-picker">
            <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-[var(--line)] bg-[var(--surface)] py-1 pr-3 pl-4 lg:pl-6">
              <p className="m-0 text-[13px] leading-[18px] font-semibold text-[var(--ink-2)]">
                Add to queue · {activeName}
              </p>
              <button
                type="button"
                onClick={() => {
                  if (addingId !== null) return
                  setPickerOpen(false)
                  setAddError(null)
                }}
                data-testid="queue-add-cancel"
                className="flex min-h-[44px] items-center rounded-[10px] px-2 text-[15px] leading-[20px] font-semibold text-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none"
              >
                Cancel
              </button>
            </div>

            {addError ? (
              <p
                role="alert"
                data-testid="queue-add-error"
                className="mx-4 mt-3 rounded-[10px] bg-[var(--danger-tint)] px-3 py-2 text-[13px] leading-[18px] text-[var(--danger)] lg:mx-6"
              >
                {addError}
              </p>
            ) : null}

            {candidatesLoading ? (
              <p
                data-testid="queue-add-loading"
                className="px-6 py-10 text-center text-[15px] leading-[20px] text-[var(--ink-2)]"
              >
                Loading books…
              </p>
            ) : candidates.length === 0 ? (
              <p
                data-testid="queue-add-empty"
                className="px-6 py-10 text-center text-[15px] leading-[20px] text-[var(--ink-2)]"
              >
                No books to add.
              </p>
            ) : (
              <div data-testid="queue-add-list" className="flex flex-col">
                {candidates.map((book) => {
                  const busy = addingId === book.id
                  return (
                    <button
                      key={`add-${activeQueue}-${book.id}`}
                      type="button"
                      onClick={() => {
                        void handleAddToQueue(book)
                      }}
                      disabled={addingId !== null}
                      data-testid={`queue-add-${book.id}`}
                      className="relative flex min-h-[60px] w-full items-center gap-3 bg-[var(--surface)] px-4 py-2 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60 lg:px-6"
                    >
                      <div className="shrink-0">
                        <Cover
                          book={book}
                          className="h-[42px] w-[28px] rounded-[4px] shadow-[var(--elev-cover)]"
                          imgClassName="rounded-[4px]"
                        />
                      </div>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] leading-[20px] font-semibold text-[var(--ink)]">
                          {book.title}
                        </span>
                        <span className="block truncate text-[13px] leading-[18px] text-[var(--ink-2)]">
                          {book.author}
                        </span>
                        <span className="mt-1 flex min-w-0">
                          <StatusPill state={book.state} queuePosition={book.queuePosition} />
                        </span>
                      </span>
                      <span
                        aria-hidden="true"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--accent)]"
                      >
                        {busy ? (
                          <Loader2
                            size={18}
                            strokeWidth={1.75}
                            className="animate-spin motion-reduce:animate-none"
                          />
                        ) : (
                          <Plus size={18} strokeWidth={1.75} />
                        )}
                      </span>
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute right-4 bottom-0 left-4 h-px bg-[var(--line)]"
                      />
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        ) : (
          <>
            {activeItems.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center px-6 py-10 text-center"
                data-testid="queue-empty"
              >
                <p className="text-[17px] leading-[22px] font-semibold text-[var(--ink)]">
                  The “{activeName}” queue is empty.
                </p>
                <p className="mt-2 max-w-[280px] text-[15px] leading-[20px] text-[var(--ink-2)]">
                  Add a book with the button below.
                </p>
              </div>
            ) : (
              <section aria-label="No status" data-testid="queue-group-queue">
                <h3 className={GROUP_HEADING_CLASS}>No status</h3>
                <Reorder.Group
                  axis="y"
                  values={activeItems}
                  onReorder={(next) => handleDragReorder(activeQueue, next)}
                  className="m-0 flex list-none flex-col p-0"
                  data-testid="queue-list"
                >
                  {activeItems.map((book, index) => (
                    <QueueRow
                      key={`${activeQueue}-${book.id}`}
                      book={book}
                      index={index}
                      total={activeItems.length}
                      reduceMotion={reduceMotion}
                      onMoveUp={() => moveItem(activeQueue, index, -1)}
                      onMoveDown={() => moveItem(activeQueue, index, 1)}
                      onDragEnd={() => handleItemDragEnd(activeQueue)}
                      onRemove={() => {
                        void handleRemoveFromQueue(book)
                      }}
                      removing={removingId === book.id}
                      disabled={actionsBusy}
                    />
                  ))}
                </Reorder.Group>
              </section>
            )}

            {readBooks.length > 0 ? (
              <section aria-label="Read" data-testid="queue-group-read">
                <h3 className="m-0 px-4 pt-3 lg:px-6">
                  <button
                    type="button"
                    onClick={() => setReadOpen((prev) => !prev)}
                    aria-expanded={readOpen}
                    data-testid="queue-read-toggle"
                    className="flex min-h-[36px] w-full items-center justify-between gap-2 text-left text-[12px] leading-[16px] font-semibold tracking-[0.01em] text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none"
                  >
                    <span>
                      Read ({readBooks.length})
                    </span>
                    <ChevronDown
                      size={16}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className={`shrink-0 transition-transform duration-150 motion-reduce:transition-none ${readOpen ? 'rotate-180' : ''}`}
                    />
                  </button>
                </h3>
                {readOpen ? (
                  <div className="flex flex-col">
                    {readBooks.map((book) => (
                      <QuietStatusRow
                        key={`read-${activeQueue}-${book.id}`}
                        book={book}
                        testId={`queue-read-${book.id}`}
                      />
                    ))}
                  </div>
                ) : null}
              </section>
            ) : null}
          </>
        )}
        {!pickerOpen ? (
          <div className="px-4 pt-3 pb-4 lg:px-6">
            <button
              type="button"
              onClick={() => {
                setAddError(null)
                setRemoveError(null)
                setPickerOpen(true)
              }}
              data-testid="queue-add-open"
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[12px] bg-[var(--bg-fill)] px-4 text-[15px] leading-[20px] font-semibold text-[var(--ink)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none"
            >
              <Plus size={18} strokeWidth={2} aria-hidden="true" />
              <span>Add book to queue</span>
            </button>
          </div>
        ) : null}
      </div>

      <div
        className="flex min-h-[32px] shrink-0 items-center justify-end px-4 pt-1 pb-[max(10px,env(safe-area-inset-bottom))] text-[12px] leading-[16px] lg:px-6 lg:pb-4"
        aria-live="polite"
      >
        {activeStatus === 'saving' && (
          <span className="text-[var(--ink-2)]" data-testid="queue-save-status">
            Saving…
          </span>
        )}
        {activeStatus === 'saved' && (
          <span className="text-[var(--ink-2)]" data-testid="queue-save-status">
            Saved
          </span>
        )}
        {activeStatus === 'error' && (
          <span
            role="alert"
            className="text-right text-[var(--danger)]"
            data-testid="queue-save-status"
          >
            {queueErrors[activeQueue] ?? 'Could not save the order'}
          </span>
        )}
      </div>
    </Sheet>
  )
}
