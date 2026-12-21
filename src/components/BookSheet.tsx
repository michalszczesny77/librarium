import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { ChevronRight, Loader2, NotebookPen, Pencil } from 'lucide-react'
import type {
  Book,
  BookState,
  Category,
  LibraryResponse,
  ShelfId,
  ShelfMeta,
} from '../../shared/types.js'
import { SHELVES } from '../../shared/types.js'
import { api, apiErrorMessage } from '../api.js'
import { coverInitials } from '../lib/covers.js'
import { fileToCoverDataUrl } from '../lib/image.js'
import { Cover } from './Cover.js'
import { StatusPicker } from './StatusPill.js'
import { ConfirmDialog } from './ConfirmDialog.js'
import { Sheet } from './Sheet.js'
import { ShelfSelect } from './ShelfSelect.js'

export interface BookSheetProps {
  book: Book
  open: boolean
  onClose: () => void
  onUpdated: (library: LibraryResponse) => void
  onDeleted: (id: string, title: string, library: LibraryResponse) => void
  /** Zachowane dla kompatybilności; kolejka jest tylko w widoku kolejki. */
  onOpenQueueOrder?: (queue: 'queue_desk' | 'queue_night') => void
  onOpenNotes: (book: Book) => void
  /** Pełna lista półek (domyślne + własne); bez propa fallback do SHELVES. */
  shelves?: ShelfMeta[]
}

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

const AUTOSAVE_DELAY = 700
const SAVED_VISIBLE_MS = 1500
const DESC_MIN_HEIGHT = 84

function SaveIndicator({
  status,
  onRetry,
  testId,
  errorText,
}: {
  status: SaveStatus
  onRetry: () => void
  testId: string
  errorText?: string | null
}): JSX.Element {
  return (
    <div
      className="mt-1.5 flex min-h-[18px] items-center justify-end text-[12px] leading-[16px]"
      aria-live="polite"
    >
      {status === 'saving' && (
        <span className="text-[var(--ink-2)]" data-testid={`${testId}-status`}>
          Saving…
        </span>
      )}
      {status === 'saved' && (
        <span className="text-[var(--ink-2)]" data-testid={`${testId}-status`}>
          Saved
        </span>
      )}
      {status === 'error' && (
        <button
          type="button"
          onClick={onRetry}
          data-testid={`${testId}-status`}
          className="rounded-[4px] text-right text-[var(--danger)] underline decoration-[var(--danger)] underline-offset-2 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none"
        >
          {errorText || 'Not saved. Try again'}
        </button>
      )}
    </div>
  )
}

export function BookSheet({
  book,
  open,
  onClose,
  onUpdated,
  onDeleted,
  onOpenNotes,
  shelves,
}: BookSheetProps): JSX.Element {
  const titleId = useId()
  const shelfId = useId()
  const descId = useId()
  const editTitleId = useId()
  const editAuthorId = useId()
  const editShelfId = useId()

  const onUpdatedRef = useRef(onUpdated)
  onUpdatedRef.current = onUpdated
  const onDeletedRef = useRef(onDeleted)
  onDeletedRef.current = onDeleted
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const bookRef = useRef(book)
  bookRef.current = book
  const bookIdRef = useRef(book.id)
  bookIdRef.current = book.id
  const contentRef = useRef<HTMLDivElement>(null)
  const descRef = useRef<HTMLTextAreaElement>(null)

  const [localShelves, setLocalShelves] = useState<ShelfMeta[]>(
    shelves && shelves.length > 0 ? shelves : SHELVES,
  )
  useEffect(() => {
    setLocalShelves(shelves && shelves.length > 0 ? shelves : SHELVES)
  }, [shelves])
  const shelfList = localShelves

  // --- Status i półka (widok) ---
  const [localState, setLocalState] = useState<BookState>(book.state)
  const [localCategory, setLocalCategory] = useState<Category>(book.category)
  const [metaError, setMetaError] = useState<string | null>(null)
  const metaBusyRef = useRef(false)

  useEffect(() => {
    setLocalState(book.state)
    setLocalCategory(book.category)
  }, [book.id, book.state, book.category])

  // --- Opis (autozapis 700 ms, auto-grow) ---
  const [desc, setDesc] = useState(book.description ?? '')
  const [descStatus, setDescStatus] = useState<SaveStatus>('idle')
  const [descError, setDescError] = useState<string | null>(null)
  const descValueRef = useRef(book.description ?? '')
  const descSavedRef = useRef(book.description ?? '')
  const descTimerRef = useRef<number | null>(null)
  const descHideRef = useRef<number | null>(null)
  const descFlightRef = useRef<Promise<void> | null>(null)
  const descPendingRef = useRef(false)
  const descGenRef = useRef(0)

  // --- Tryb edycji ---
  const [editMode, setEditMode] = useState(false)
  const [editTitle, setEditTitle] = useState(book.title)
  const [editAuthor, setEditAuthor] = useState(book.author)
  const [editCategory, setEditCategory] = useState<Category>(book.category)
  const [editError, setEditError] = useState<string | null>(null)
  const [editCoverError, setEditCoverError] = useState<string | null>(null)
  const [editBusy, setEditBusy] = useState(false)
  const editBusyRef = useRef(false)
  const [stagedCover, setStagedCover] = useState<string | null>(null)
  const [removeCover, setRemoveCover] = useState(false)
  const [coverReading, setCoverReading] = useState(false)
  const coverInputRef = useRef<HTMLInputElement>(null)

  // --- Usuwanie ---
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const closingRef = useRef(false)

  function resetEditDraft(source: Book, category: Category = source.category) {
    setEditTitle(source.title)
    setEditAuthor(source.author)
    setEditCategory(category)
    setStagedCover(null)
    setRemoveCover(false)
    setEditError(null)
    setEditCoverError(null)
    setEditBusy(false)
    editBusyRef.current = false
    setCoverReading(false)
    if (coverInputRef.current) coverInputRef.current.value = ''
  }

  // Reset opisu i trybu edycji przy otwarciu / zmianie książki.
  useEffect(() => {
    if (descTimerRef.current !== null) {
      window.clearTimeout(descTimerRef.current)
      descTimerRef.current = null
    }
    if (descHideRef.current !== null) {
      window.clearTimeout(descHideRef.current)
      descHideRef.current = null
    }
    descGenRef.current += 1
    descFlightRef.current = null
    descPendingRef.current = false
    const initial = bookRef.current.description ?? ''
    descValueRef.current = initial
    descSavedRef.current = initial
    setDesc(initial)
    setDescStatus('idle')
    setDescError(null)
    setEditMode(false)
    resetEditDraft(bookRef.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, open])

  // Reset ulotnych stanów po zamknięciu arkusza.
  useEffect(() => {
    if (open) return
    setMetaError(null)
    setEditMode(false)
    resetEditDraft(bookRef.current, bookRef.current.category)
    setConfirmOpen(false)
    setDeleteBusy(false)
    setDeleteError(null)
    closingRef.current = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Auto-grow opisu: wysokość pod treść, bez wewnętrznego scrolla.
  function resizeDescTextarea() {
    const el = descRef.current
    if (!el) return
    el.style.height = 'auto'
    const next = Math.max(DESC_MIN_HEIGHT, el.scrollHeight)
    el.style.height = `${next}px`
    el.style.overflowY = 'hidden'
  }

  useLayoutEffect(() => {
    if (!open) return
    resizeDescTextarea()
  }, [desc, open, editMode, book.id])

  useEffect(() => {
    if (!open) return
    const handleResize = () => resizeDescTextarea()
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') resizeDescTextarea()
    }
    window.addEventListener('resize', handleResize)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('resize', handleResize)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [open])

  // ----- Opis: zapis -----
  function saveDesc(): Promise<void> {
    if (descFlightRef.current) {
      descPendingRef.current = true
      return descFlightRef.current
    }
    const gen = descGenRef.current
    const id = bookIdRef.current
    const value = descValueRef.current
    if (value === descSavedRef.current) return Promise.resolve()
    setDescStatus('saving')
    setDescError(null)
    const run = (async () => {
      try {
        const lib = await api.patchBook(id, { description: value })
        if (descGenRef.current !== gen) return
        descSavedRef.current = value
        setDescError(null)
        onUpdatedRef.current(lib)
        if (descValueRef.current !== value) {
          descPendingRef.current = true
        } else {
          setDescStatus('saved')
          if (descHideRef.current !== null) window.clearTimeout(descHideRef.current)
          descHideRef.current = window.setTimeout(() => {
            setDescStatus((s) => (s === 'saved' ? 'idle' : s))
          }, SAVED_VISIBLE_MS)
        }
      } catch (err) {
        if (descGenRef.current === gen) {
          setDescStatus('error')
          setDescError(apiErrorMessage(err, 'Not saved. Try again'))
        }
      } finally {
        if (descGenRef.current === gen) {
          descFlightRef.current = null
          if (descPendingRef.current) {
            descPendingRef.current = false
            if (descValueRef.current !== descSavedRef.current) void saveDesc()
          }
        }
      }
    })()
    descFlightRef.current = run
    return run
  }

  function handleDescChange(next: string) {
    setDesc(next)
    descValueRef.current = next
    if (descHideRef.current !== null) {
      window.clearTimeout(descHideRef.current)
      descHideRef.current = null
    }
    if (next === descSavedRef.current) {
      if (descTimerRef.current !== null) {
        window.clearTimeout(descTimerRef.current)
        descTimerRef.current = null
      }
      if (!descFlightRef.current) setDescStatus('idle')
      return
    }
    setDescError(null)
    setDescStatus('saving')
    if (descTimerRef.current !== null) window.clearTimeout(descTimerRef.current)
    descTimerRef.current = window.setTimeout(() => {
      descTimerRef.current = null
      void saveDesc()
    }, AUTOSAVE_DELAY)
  }

  async function flushDesc(): Promise<boolean> {
    if (descTimerRef.current !== null) {
      window.clearTimeout(descTimerRef.current)
      descTimerRef.current = null
    }
    for (let i = 0; i < 3; i++) {
      if (descFlightRef.current) {
        await descFlightRef.current
      } else if (descValueRef.current !== descSavedRef.current) {
        await saveDesc()
      } else {
        return true
      }
      if (!descFlightRef.current && descValueRef.current === descSavedRef.current) return true
    }
    return !descFlightRef.current && descValueRef.current === descSavedRef.current
  }

  async function flushDescIfDirty(): Promise<boolean> {
    if (closingRef.current) return false
    if (descValueRef.current === descSavedRef.current) return true
    closingRef.current = true
    const id = bookIdRef.current
    try {
      const ok = await flushDesc()
      const done = ok && bookIdRef.current === id
      closingRef.current = false
      return done
    } catch {
      closingRef.current = false
      return false
    }
  }

  // Zamknięcie arkusza z dokończeniem zapisu opisu.
  async function handleRequestClose() {
    if (closingRef.current || editBusyRef.current) return
    const ok = await flushDescIfDirty()
    if (ok || api.isSnapshotMode()) onCloseRef.current()
  }

  async function handleOpenNotes() {
    if (closingRef.current) return
    if (descValueRef.current !== descSavedRef.current) {
      closingRef.current = true
      try {
        await flushDesc()
      } finally {
        closingRef.current = false
      }
    }
    onOpenNotes(bookRef.current)
  }

  // ----- Status / półka (widok) -----
  async function handleStateChange(next: BookState) {
    if (metaBusyRef.current || next === localState) return
    const id = bookIdRef.current
    const prevState = localState
    const prevCategory = localCategory
    const patch: { state: BookState; category?: Category } = { state: next }
    if (prevState === 'wishlist') {
      // Wyjście z koszyka na stan posiadany, zachowaj półkę książki.
      patch.category = prevCategory
    }
    setMetaError(null)
    setLocalState(next)
    metaBusyRef.current = true
    try {
      const lib = await api.patchBook(id, patch)
      if (bookIdRef.current === id) onUpdatedRef.current(lib)
    } catch (err) {
      if (bookIdRef.current === id) {
        setLocalState(prevState)
        setLocalCategory(prevCategory)
        setMetaError(apiErrorMessage(err, 'Changes not saved. Try again.'))
      }
    } finally {
      metaBusyRef.current = false
    }
  }

  // next może być UNASSIGNED_SHELF_ID („Bez półki”): odpina książkę od półki.
  async function handleCategoryChange(next: ShelfId) {
    if (metaBusyRef.current || next === localCategory) return
    const id = bookIdRef.current
    const prevCategory = localCategory
    setMetaError(null)
    setLocalCategory(next)
    metaBusyRef.current = true
    try {
      const lib = await api.patchBook(id, { category: next })
      if (bookIdRef.current === id) onUpdatedRef.current(lib)
    } catch (err) {
      if (bookIdRef.current === id) {
        setLocalCategory(prevCategory)
        setMetaError(apiErrorMessage(err, 'Changes not saved. Try again.'))
      }
    } finally {
      metaBusyRef.current = false
    }
  }

  // ----- Tryb edycji -----
  function scrollContentToTop() {
    const el = contentRef.current
    if (el) el.scrollTop = 0
  }

  function handleEditStart() {
    if (editBusyRef.current) return
    resetEditDraft(bookRef.current, localCategory)
    setEditMode(true)
    window.requestAnimationFrame(scrollContentToTop)
  }

  function handleEditCancel() {
    if (editBusyRef.current) return
    resetEditDraft(bookRef.current, localCategory)
    setEditMode(false)
    window.requestAnimationFrame(scrollContentToTop)
  }

  async function handleEditCoverFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file || editBusyRef.current || coverReading) return
    const id = bookIdRef.current
    setEditCoverError(null)
    setCoverReading(true)
    try {
      let dataUrl: string
      try {
        dataUrl = await fileToCoverDataUrl(file)
      } catch (err) {
        if (bookIdRef.current === id) {
          setEditCoverError(
            err instanceof Error && err.message
              ? err.message
              : 'Could not read the image. Try again.',
          )
        }
        return
      }
      if (bookIdRef.current !== id) return
      setStagedCover(dataUrl)
      setRemoveCover(false)
    } finally {
      input.value = ''
      if (bookIdRef.current === id) setCoverReading(false)
    }
  }

  function handleEditRemoveCover() {
    if (editBusyRef.current || coverReading) return
    setEditCoverError(null)
    setStagedCover(null)
    setRemoveCover(Boolean(bookRef.current.coverUrl))
    if (coverInputRef.current) coverInputRef.current.value = ''
  }

  async function handleEditSave() {
    if (editBusyRef.current || coverReading || closingRef.current) return
    const id = bookIdRef.current
    const title = editTitle.trim()
    const author = editAuthor.trim()
    if (!title) {
      setEditError('Enter a book title.')
      return
    }
    if (!author) {
      setEditError('Enter a book author.')
      return
    }
    setEditError(null)
    setEditCoverError(null)
    editBusyRef.current = true
    setEditBusy(true)
    try {
      // Najpierw dokończ autozapis opisu (zapisze też opis zmieniony w trybie edycji).
      const descOk = await flushDesc()
      if (bookIdRef.current !== id) return
      if (!descOk) {
        setEditError('Could not save the description. Try again.')
        return
      }

      let lib = await api.patchBook(id, {
        title,
        author,
        category: editCategory,
      })
      if (bookIdRef.current !== id) return
      onUpdatedRef.current(lib)

      if (stagedCover) {
        try {
          lib = await api.uploadBookCover(id, stagedCover)
          if (bookIdRef.current !== id) return
          onUpdatedRef.current(lib)
        } catch (err) {
          if (bookIdRef.current === id) {
            setEditError(apiErrorMessage(err, 'Could not change the cover. Try again.'))
          }
          return
        }
      } else if (removeCover) {
        try {
          lib = await api.deleteBookCover(id)
          if (bookIdRef.current !== id) return
          onUpdatedRef.current(lib)
        } catch (err) {
          if (bookIdRef.current === id) {
            setEditError(apiErrorMessage(err, 'Could not remove the cover. Try again.'))
          }
          return
        }
      }

      if (bookIdRef.current !== id) return
      setLocalCategory(editCategory)
      setStagedCover(null)
      setRemoveCover(false)
      setEditError(null)
      setEditCoverError(null)
      setEditMode(false)
      window.requestAnimationFrame(scrollContentToTop)
    } catch (err) {
      if (bookIdRef.current === id) {
        setEditError(apiErrorMessage(err, 'Could not save changes. Try again.'))
      }
    } finally {
      if (bookIdRef.current === id) {
        editBusyRef.current = false
        setEditBusy(false)
      }
    }
  }

  // ----- Usuwanie książki -----
  async function handleDelete() {
    if (deleteBusy) return
    const id = bookIdRef.current
    const title = bookRef.current.title
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      // Usuwanie jest archiwizacją (miękkie usunięcie); zwrócona biblioteka zawiera archiwum.
      const lib = await api.deleteBook(id)
      setDeleteBusy(false)
      setConfirmOpen(false)
      onDeletedRef.current(id, title, lib)
    } catch (err) {
      setDeleteBusy(false)
      setConfirmOpen(false)
      setDeleteError(apiErrorMessage(err, 'Could not delete the book. Try again.'))
    }
  }

  const isWishlist = localState === 'wishlist'
  const shelfValue: ShelfId = localCategory
  const showExistingCover = stagedCover === null && !removeCover
  const canRemoveCover =
    stagedCover !== null || (Boolean(book.coverUrl) && !removeCover)

  const descriptionField = (
    <div>
      <label
        htmlFor={descId}
        className="block text-[13px] leading-[18px] text-[var(--ink-2)]"
      >
        Description
      </label>
      <textarea
        ref={descRef}
        id={descId}
        value={desc}
        onChange={(e) => handleDescChange(e.target.value)}
        placeholder="Short description…"
        rows={1}
        data-testid="book-description"
        className="mt-2 min-h-[84px] w-full resize-none overflow-hidden rounded-[12px] bg-[var(--bg-fill)] px-4 py-3 text-[16px] leading-[21px] text-[var(--ink)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
      />
      <SaveIndicator
        status={descStatus}
        onRetry={() => {
          void saveDesc()
        }}
        testId="desc-save"
        errorText={descError}
      />
    </div>
  )

  return (
    <>
      <Sheet
        open={open}
        onClose={() => {
          void handleRequestClose()
        }}
        labelledBy={titleId}
        desktopWidth={720}
        testId="book-sheet"
      >
        {/* Sticky góra: w widoku tylko Gotowe po prawej; w edycji Anuluj / Zapisz */}
        <div
          className={[
            'flex shrink-0 items-center gap-2 px-4 pb-1 lg:px-6 lg:pt-4 lg:pb-2',
            editMode ? 'justify-between' : 'justify-end',
          ].join(' ')}
        >
          {editMode ? (
            <>
              <button
                type="button"
                onClick={handleEditCancel}
                disabled={editBusy}
                data-testid="book-edit-cancel"
                className="-ml-2 flex min-h-[44px] items-center rounded-[10px] px-2 text-[17px] leading-[22px] text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleEditSave()
                }}
                disabled={editBusy || coverReading}
                aria-busy={editBusy || undefined}
                data-testid="book-edit-save"
                className="-mr-2 flex min-h-[44px] items-center gap-1.5 rounded-[10px] bg-[var(--accent-fill)] px-4 text-[17px] leading-[22px] font-semibold text-[var(--on-accent)] transition-opacity duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-80 disabled:opacity-60 motion-reduce:transition-none"
              >
                {editBusy && (
                  <Loader2
                    size={16}
                    strokeWidth={2}
                    aria-hidden="true"
                    className="animate-spin motion-reduce:animate-none"
                  />
                )}
                Save
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                void handleRequestClose()
              }}
              data-testid="book-sheet-done"
              className="-mr-2 flex min-h-[44px] items-center rounded-[10px] px-2 text-[17px] leading-[22px] font-semibold text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60"
            >
              Done
            </button>
          )}
        </div>

        <div
          ref={contentRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(24px,env(safe-area-inset-bottom))] lg:px-6 lg:pb-6"
        >
          {editMode ? (
            <>
              {/* Formularz edycji pozycji: okładka, tytuł, autor, półka */}
              <div className="flex flex-col items-center lg:grid lg:grid-cols-[180px_minmax(0,1fr)] lg:items-start lg:gap-6">
                <div
                  className="flex shrink-0 flex-col items-center"
                  data-testid="book-edit-cover"
                >
                  {stagedCover ? (
                    <div className="h-[195px] w-[130px] overflow-hidden rounded-[10px] shadow-[var(--elev-cover)] lg:h-[270px] lg:w-[180px]">
                      <img
                        src={stagedCover}
                        alt="New cover preview"
                        draggable={false}
                        data-testid="book-edit-cover-preview"
                        className="h-full w-full rounded-[10px] object-cover"
                      />
                    </div>
                  ) : showExistingCover ? (
                    <Cover
                      book={book}
                      priority
                      className="h-[195px] w-[130px] rounded-[10px] shadow-[var(--elev-cover)] lg:h-[270px] lg:w-[180px]"
                      imgClassName="rounded-[10px]"
                    />
                  ) : (
                    <div className="flex h-[195px] w-[130px] items-center justify-center overflow-hidden rounded-[10px] bg-[var(--bg-fill)] shadow-[var(--elev-cover)] ring-1 ring-[var(--line)] lg:h-[270px] lg:w-[180px]">
                      <span
                        aria-hidden="true"
                        data-testid="book-edit-cover-fallback"
                        className="px-2 text-center font-serif text-[26px] leading-none font-semibold tracking-[-0.01em] text-[var(--ink-3)]"
                      >
                        {coverInitials(editTitle || book.title)}
                      </span>
                    </div>
                  )}

                  <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    tabIndex={-1}
                    aria-hidden="true"
                    disabled={editBusy || coverReading}
                    onChange={(e) => {
                      void handleEditCoverFile(e)
                    }}
                    data-testid="book-cover-input"
                  />

                  <div className="mt-3 flex w-[130px] flex-col items-stretch lg:w-[180px]">
                    <button
                      type="button"
                      onClick={() => coverInputRef.current?.click()}
                      disabled={editBusy || coverReading}
                      data-testid="book-change-cover"
                      className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-[10px] bg-[var(--bg-fill)] px-2 text-[14px] leading-[18px] font-medium text-[var(--ink)] transition-opacity duration-150 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-70 disabled:opacity-60 motion-reduce:transition-none"
                    >
                      {coverReading && (
                        <Loader2
                          size={15}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="shrink-0 animate-spin motion-reduce:animate-none"
                        />
                      )}
                      {coverReading ? 'Loading…' : 'Change cover'}
                    </button>

                    {canRemoveCover && (
                      <button
                        type="button"
                        onClick={handleEditRemoveCover}
                        disabled={editBusy || coverReading}
                        data-testid="book-delete-cover"
                        className="flex min-h-[44px] w-full items-center justify-center rounded-[10px] px-2 text-[14px] leading-[18px] text-[var(--ink-2)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-60"
                      >
                        Remove cover
                      </button>
                    )}
                  </div>

                  {editCoverError && (
                    <p
                      role="alert"
                      data-testid="book-cover-error"
                      className="mt-1 w-full max-w-[220px] text-center text-[13px] leading-[18px] break-words text-[var(--danger)] lg:max-w-[180px]"
                    >
                      {editCoverError}
                    </p>
                  )}
                </div>

                <div className="mt-6 w-full min-w-0 lg:mt-0">
                  <h2
                    id={titleId}
                    className="text-center font-serif text-[24px] leading-[30px] font-bold tracking-[-0.01em] text-[var(--ink)] lg:text-left lg:text-[26px] lg:leading-[32px]"
                  >
                    Edit book
                  </h2>

                  {editError && (
                    <p
                      role="alert"
                      data-testid="book-edit-error"
                      className="mt-3 rounded-[10px] bg-[var(--danger-tint)] px-3 py-2 text-[13px] leading-[18px] break-words text-[var(--danger)]"
                    >
                      {editError}
                    </p>
                  )}

                  <div className="mt-4">
                    <label
                      htmlFor={editTitleId}
                      className="block text-[13px] leading-[18px] text-[var(--ink-2)]"
                    >
                      Title
                    </label>
                    <input
                      id={editTitleId}
                      type="text"
                      value={editTitle}
                      onChange={(e) => {
                        setEditTitle(e.target.value)
                        if (editError) setEditError(null)
                      }}
                      disabled={editBusy}
                      autoComplete="off"
                      placeholder="Book title"
                      data-testid="book-edit-title"
                      className="mt-1.5 h-12 w-full rounded-[12px] bg-[var(--bg-fill)] px-4 text-[17px] leading-[22px] text-[var(--ink)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60"
                    />
                  </div>

                  <div className="mt-4">
                    <label
                      htmlFor={editAuthorId}
                      className="block text-[13px] leading-[18px] text-[var(--ink-2)]"
                    >
                      Author
                    </label>
                    <input
                      id={editAuthorId}
                      type="text"
                      value={editAuthor}
                      onChange={(e) => {
                        setEditAuthor(e.target.value)
                        if (editError) setEditError(null)
                      }}
                      disabled={editBusy}
                      autoComplete="off"
                      placeholder="Author"
                      data-testid="book-edit-author"
                      className="mt-1.5 h-12 w-full rounded-[12px] bg-[var(--bg-fill)] px-4 text-[17px] leading-[22px] text-[var(--ink)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60"
                    />
                  </div>

                  <div className="mt-4">
                    <label
                      htmlFor={editShelfId}
                      className="block text-[13px] leading-[18px] text-[var(--ink-2)]"
                    >
                      Shelf
                    </label>
                    <ShelfSelect
                      id={editShelfId}
                      value={editCategory}
                      shelves={shelfList}
                      allowUnassigned
                      disabled={editBusy}
                      testId="book-shelf-select"
                      className="mt-1.5 max-w-[320px]"
                      onChange={(next) => {
                        setEditCategory(next)
                        if (editError) setEditError(null)
                      }}
                      onShelfCreated={(lib) => {
                        setLocalShelves(lib.shelves)
                        onUpdatedRef.current(lib)
                      }}
                    />
                  </div>
                </div>
              </div>

              <div className="my-5 h-px bg-[var(--line)] lg:my-6" />

              {/* Opis (ten sam autozapis co w widoku) */}
              {descriptionField}
            </>
          ) : (
            <>
              {/* Hero: okładka + tytuł/autor + status + półka */}
              <div className="flex flex-col items-center lg:grid lg:grid-cols-[180px_minmax(0,1fr)] lg:items-start lg:gap-6">
                <div className="shrink-0">
                  <Cover
                    book={book}
                    priority
                    className="h-[195px] w-[130px] rounded-[10px] shadow-[var(--elev-cover)] lg:h-[270px] lg:w-[180px]"
                    imgClassName="rounded-[10px]"
                  />
                </div>

                <div className="w-full min-w-0 lg:pt-0.5">
                  <h2
                    id={titleId}
                    className="mt-6 text-center font-serif text-[28px] leading-[34px] font-bold tracking-[-0.01em] break-words text-[var(--ink)] lg:mt-0 lg:text-left lg:text-[30px] lg:leading-[36px]"
                  >
                    {book.title}
                  </h2>
                  <p className="mt-1 text-center text-[15px] leading-[20px] break-words text-[var(--ink-2)] lg:text-left">
                    {book.author}
                  </p>

                  <div className="mt-5">
                    {!isWishlist && (
                      <StatusPicker
                        value={localState}
                        allowWishlist={false}
                        onChange={(next) => {
                          void handleStateChange(next)
                        }}
                        onClear={() => {
                          void handleStateChange(
                            book.state === 'nightstand' ? 'queue_night' : 'queue_desk',
                          )
                        }}
                      />
                    )}

                    {metaError && (
                      <p
                        role="alert"
                        data-testid="book-meta-error"
                        className="mt-2 text-[13px] leading-[18px] break-words text-[var(--danger)]"
                      >
                        {metaError}
                      </p>
                    )}

                    <div className="mt-3">
                      <label
                        htmlFor={shelfId}
                        className="block text-[13px] leading-[18px] text-[var(--ink-2)]"
                      >
                        Shelf
                      </label>
                      <ShelfSelect
                        id={shelfId}
                        value={shelfValue}
                        shelves={shelfList}
                        allowUnassigned
                        testId="book-shelf-select"
                        className="mt-1.5 max-w-[320px]"
                        onChange={(next) => handleCategoryChange(next)}
                        onShelfCreated={(lib) => {
                          setLocalShelves(lib.shelves)
                          onUpdatedRef.current(lib)
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="my-5 h-px bg-[var(--line)] lg:my-6" />

              {/* Opis */}
              {descriptionField}

              {/* Przejdź do notatek (tylko książki posiadane, nie z koszyka) */}
              {!isWishlist && (
                <button
                  type="button"
                  onClick={() => {
                    void handleOpenNotes()
                  }}
                  data-testid="book-open-notes"
                  className="mt-4 flex min-h-[52px] w-full items-center gap-3 rounded-[12px] bg-[var(--bg-fill)] px-4 text-left transition-opacity duration-150 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-70 motion-reduce:transition-none"
                >
                  <NotebookPen
                    size={18}
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="shrink-0 text-[var(--accent)]"
                  />
                  <span className="min-w-0 flex-1 text-[17px] leading-[22px] font-semibold text-[var(--ink)]">
                    Go to notes
                  </span>
                  <ChevronRight
                    size={16}
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="shrink-0 text-[var(--ink-3)]"
                  />
                </button>
              )}

              {/* Edycja książki: nad usuwaniem, żeby nie mylić klikania */}
              <button
                type="button"
                onClick={handleEditStart}
                data-testid="book-edit"
                className="mt-3 flex min-h-[52px] w-full items-center gap-3 rounded-[12px] bg-[var(--bg-fill)] px-4 text-left transition-opacity duration-150 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-70 motion-reduce:transition-none"
              >
                <Pencil
                  size={18}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className="shrink-0 text-[var(--accent)]"
                />
                <span className="min-w-0 flex-1 text-[17px] leading-[22px] font-semibold text-[var(--accent)]">
                  Edit
                </span>
              </button>

              {/* Usuwanie książki (archiwizacja) */}
              <div className="mt-5 border-t border-[var(--line)] pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setDeleteError(null)
                    setConfirmOpen(true)
                  }}
                  data-testid="book-delete"
                  className="flex min-h-[44px] w-full items-center rounded-[8px] text-left text-[15px] leading-[20px] font-medium text-[var(--danger)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60"
                >
                  Delete book
                </button>
                {deleteError && (
                  <p
                    role="alert"
                    data-testid="book-delete-error"
                    className="mt-1 text-[13px] leading-[18px] text-[var(--danger)]"
                  >
                    {deleteError}
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      </Sheet>

      <ConfirmDialog
        open={confirmOpen}
        title="Move to archive?"
        message="The book will be moved to the archive. You can restore it from the Archive."
        cancelLabel="Cancel"
        confirmLabel="Move to archive"
        destructive
        busy={deleteBusy}
        onCancel={() => {
          if (!deleteBusy) setConfirmOpen(false)
        }}
        onConfirm={() => {
          void handleDelete()
        }}
      />
    </>
  )
}
