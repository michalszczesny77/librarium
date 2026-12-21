import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ChevronDown, Loader2, Pencil, Trash2 } from 'lucide-react'
import type { Book, LibraryResponse, ShelfId, ShelfMeta } from '../../shared/types.js'
import { MAX_SHELF_LABEL_LENGTH, UNASSIGNED_SHELF_ID } from '../../shared/types.js'
import { api, apiErrorMessage } from '../api.js'
import { ConfirmDialog } from './ConfirmDialog.js'
import { Cover } from './Cover.js'
import { Sheet } from './Sheet.js'

export interface ShelvesSheetProps {
  open: boolean
  onClose: () => void
  /** Pełna lista półek (library.shelves). */
  shelves: ShelfMeta[]
  /** Wszystkie książki (biblioteka + koszyk). */
  books: Book[]
  onUpdated: (library: LibraryResponse) => void
}

const UNASSIGNED_LABEL = 'Unassigned'

type ShelvesBusy =
  | { kind: 'add' }
  | { kind: 'rename'; shelfId: string }
  | { kind: 'delete'; shelfId: string }
  | { kind: 'assign'; bookId: string; to: ShelfId }

function booksCountLabel(count: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
  return n === 1 ? '1 book' : `${n} books`
}

interface BookRowProps {
  book: Book
  shelves: ShelfMeta[]
  value: ShelfId
  busy: boolean
  disabled: boolean
  onAssign: (book: Book, next: ShelfId) => void
}

function BookRow({
  book,
  shelves,
  value,
  busy,
  disabled,
  onAssign,
}: BookRowProps): JSX.Element {
  return (
    <div
      className="flex min-h-[48px] items-center gap-2.5 px-3.5 py-2"
      data-testid={`shelves-book-${book.id}`}
    >
      <Cover
        book={book}
        className="h-9 w-6 shrink-0 rounded-[3px] shadow-[var(--elev-cover)]"
        imgClassName="rounded-[3px]"
      />
      <div className="min-w-0 flex-1">
        <p className="line-clamp-2 text-[14px] leading-[19px] font-medium break-words text-[var(--ink)]">
          {book.title}
        </p>
        {book.author ? (
          <p className="mt-0.5 line-clamp-1 text-[12px] leading-[16px] text-[var(--ink-2)]">
            {book.author}
          </p>
        ) : null}
      </div>
      <div className="relative shrink-0">
        <select
          value={value}
          disabled={disabled}
          aria-label={`Shelf for ${book.title}`}
          data-testid={`shelves-assign-${book.id}`}
          onChange={(event) => onAssign(book, event.target.value as ShelfId)}
          className="h-11 w-[124px] appearance-none truncate rounded-[10px] bg-[var(--bg-fill)] pr-8 pl-2.5 text-[13px] leading-[18px] text-[var(--ink)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60 sm:w-[176px] sm:text-[14px]"
        >
          {shelves.map((shelf) => (
            <option key={shelf.id} value={shelf.id}>
              {shelf.label}
            </option>
          ))}
          <option value={UNASSIGNED_SHELF_ID}>{UNASSIGNED_LABEL}</option>
        </select>
        {busy ? (
          <Loader2
            size={15}
            strokeWidth={2}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 animate-spin text-[var(--ink-2)] motion-reduce:animate-none"
          />
        ) : (
          <ChevronDown
            size={15}
            strokeWidth={1.75}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[var(--ink-2)]"
          />
        )}
      </div>
    </div>
  )
}

/** Zarządzanie półkami: dodawanie, zmiana nazwy, usuwanie i szybkie przypisywanie książek. */
export function ShelvesSheet({
  open,
  onClose,
  shelves,
  books,
  onUpdated,
}: ShelvesSheetProps): JSX.Element {
  const titleId = useId()
  const newInputId = useId()
  const renameInputId = useId()
  const renameInputRef = useRef<HTMLInputElement>(null)
  const busyRef = useRef(false)
  const onUpdatedRef = useRef(onUpdated)
  onUpdatedRef.current = onUpdated

  const [newLabel, setNewLabel] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<ShelvesBusy | null>(null)
  const [editingShelfId, setEditingShelfId] = useState<string | null>(null)
  const [editLabel, setEditLabel] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<ShelfMeta | null>(null)

  // Formularze i potwierdzenia czyścimy przy każdym otwarciu/zamknięciu arkusza.
  useEffect(() => {
    setNewLabel('')
    setError(null)
    setEditingShelfId(null)
    setEditLabel('')
    setDeleteTarget(null)
  }, [open])

  // Jeśli edytowana półka zniknęła z listy, wyjdź z trybu edycji.
  useEffect(() => {
    if (!editingShelfId) return
    if (!shelves.some((shelf) => shelf.id === editingShelfId)) {
      setEditingShelfId(null)
      setEditLabel('')
    }
  }, [shelves, editingShelfId])

  // Fokus i zaznaczenie nazwy po wejściu w edycję inline.
  useEffect(() => {
    if (!editingShelfId) return
    const raf = window.requestAnimationFrame(() => {
      const input = renameInputRef.current
      if (!input) return
      input.focus({ preventScroll: true })
      input.select()
    })
    return () => window.cancelAnimationFrame(raf)
  }, [editingShelfId])

  // Escape w trybie edycji anuluje zmianę nazwy (przechwytujemy przed warstwą Sheet).
  useEffect(() => {
    if (!editingShelfId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || deleteTarget !== null) return
      event.preventDefault()
      event.stopPropagation()
      if (busyRef.current) return
      setEditingShelfId(null)
      setEditLabel('')
      setError(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [editingShelfId, deleteTarget])

  const knownShelfIds = useMemo(() => new Set(shelves.map((shelf) => shelf.id)), [shelves])

  const booksByShelf = useMemo(() => {
    const map = new Map<string, Book[]>()
    for (const shelf of shelves) map.set(shelf.id, [])
    const unassigned: Book[] = []
    for (const book of books) {
      const list = map.get(book.category)
      if (list) list.push(book)
      else unassigned.push(book)
    }
    return { map, unassigned }
  }, [books, shelves])

  function currentShelfValue(book: Book): ShelfId {
    return knownShelfIds.has(book.category) ? book.category : UNASSIGNED_SHELF_ID
  }

  async function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current) return
    const label = newLabel.trim()
    if (!label) {
      setError('Enter a shelf name.')
      return
    }
    busyRef.current = true
    setBusy({ kind: 'add' })
    setError(null)
    try {
      const lib = await api.createShelf({ label })
      setNewLabel('')
      onUpdatedRef.current(lib)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not add the shelf. Try again.'))
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  function startRename(shelf: ShelfMeta) {
    if (busyRef.current) return
    setError(null)
    setEditingShelfId(shelf.id)
    setEditLabel(shelf.label)
  }

  function cancelRename() {
    if (busyRef.current) return
    setEditingShelfId(null)
    setEditLabel('')
    setError(null)
  }

  async function handleRenameSubmit(event: FormEvent<HTMLFormElement>, shelf: ShelfMeta) {
    event.preventDefault()
    if (busyRef.current) return
    const label = editLabel.trim()
    if (!label) {
      setError('Enter a shelf name.')
      return
    }
    if (label === shelf.label) {
      setEditingShelfId(null)
      setEditLabel('')
      setError(null)
      return
    }
    busyRef.current = true
    setBusy({ kind: 'rename', shelfId: shelf.id })
    setError(null)
    try {
      const lib = await api.updateShelf(shelf.id, { label })
      setEditingShelfId(null)
      setEditLabel('')
      onUpdatedRef.current(lib)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not rename the shelf. Try again.'))
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  async function handleDeleteConfirm() {
    const target = deleteTarget
    if (!target || busyRef.current) return
    busyRef.current = true
    setBusy({ kind: 'delete', shelfId: target.id })
    setError(null)
    try {
      const lib = await api.deleteShelf(target.id)
      setDeleteTarget(null)
      if (editingShelfId === target.id) {
        setEditingShelfId(null)
        setEditLabel('')
      }
      onUpdatedRef.current(lib)
    } catch (err) {
      setDeleteTarget(null)
      setError(apiErrorMessage(err, 'Could not delete the shelf. Try again.'))
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  async function handleAssign(book: Book, next: ShelfId) {
    if (busyRef.current) return
    if (next === currentShelfValue(book)) return
    busyRef.current = true
    setBusy({ kind: 'assign', bookId: book.id, to: next })
    setError(null)
    try {
      const lib = await api.patchBook(book.id, { category: next })
      onUpdatedRef.current(lib)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not change the shelf for this book. Try again.'))
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  function renderBookRow(book: Book) {
    const current = currentShelfValue(book)
    const pendingValue =
      busy?.kind === 'assign' && busy.bookId === book.id ? busy.to : null
    return (
      <li key={book.id}>
        <BookRow
          book={book}
          shelves={shelves}
          value={pendingValue ?? current}
          busy={pendingValue !== null}
          disabled={busy !== null}
          onAssign={(target, next) => {
            void handleAssign(target, next)
          }}
        />
      </li>
    )
  }

  const deleting = busy?.kind === 'delete'

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        labelledBy={titleId}
        desktopWidth={720}
        testId="shelves-sheet"
      >
        <div className="shrink-0 px-4 pt-1 lg:px-6 lg:pt-4">
          <div className="flex items-center justify-between gap-3">
            <h2
              id={titleId}
              className="text-[22px] leading-[28px] font-bold tracking-[-0.015em] text-[var(--ink)]"
            >
              Shelves
            </h2>
            <button
              type="button"
              onClick={onClose}
              data-testid="shelves-done"
              className="-mr-2 flex min-h-[44px] items-center rounded-[10px] px-2 text-[17px] leading-[22px] font-semibold text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60"
            >
              Done
            </button>
          </div>
        </div>

        {error ? (
          <div className="shrink-0 px-4 pt-2 lg:px-6">
            <p
              role="alert"
              data-testid="shelves-error"
              className="rounded-[12px] bg-[var(--danger-tint)] px-3.5 py-2.5 text-[13px] leading-[18px] font-medium break-words text-[var(--danger)]"
            >
              {error}
            </p>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-[max(24px,env(safe-area-inset-bottom))] lg:px-6 lg:pb-6">
          <form
            onSubmit={(event) => {
              void handleAdd(event)
            }}
            data-testid="shelves-new-form"
            className="rounded-[14px] bg-[var(--surface-2)] p-3 ring-1 ring-[var(--line)]"
          >
            <label
              htmlFor={newInputId}
              className="block px-0.5 text-[13px] leading-[18px] font-semibold text-[var(--ink-2)]"
            >
              New shelf
            </label>
            <div className="mt-1.5 flex items-center gap-2">
              <input
                id={newInputId}
                type="text"
                value={newLabel}
                onChange={(event) => {
                  setNewLabel(event.target.value)
                  if (error) setError(null)
                }}
                maxLength={MAX_SHELF_LABEL_LENGTH}
                placeholder="New shelf name"
                autoComplete="off"
                disabled={busy !== null}
                data-testid="shelves-new-input"
                className="h-11 min-w-0 flex-1 rounded-[10px] bg-[var(--surface)] px-3.5 text-[16px] leading-[21px] text-[var(--ink)] ring-1 ring-[var(--line)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={!newLabel.trim() || busy !== null}
                aria-busy={busy?.kind === 'add' ? true : undefined}
                data-testid="shelves-new-save"
                className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-[10px] bg-[var(--accent-fill)] px-4 text-[15px] leading-[20px] font-semibold text-[var(--on-accent)] transition-opacity duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-2)] focus-visible:outline-none active:opacity-80 disabled:opacity-50"
              >
                {busy?.kind === 'add' ? (
                  <Loader2
                    size={15}
                    strokeWidth={2}
                    aria-hidden="true"
                    className="animate-spin motion-reduce:animate-none"
                  />
                ) : null}
                Add
              </button>
            </div>
          </form>

          <div className="mt-4 space-y-3">
            {shelves.length === 0 ? (
              <p
                data-testid="shelves-empty"
                className="rounded-[14px] bg-[var(--surface-2)] px-3.5 py-3 text-[13px] leading-[18px] text-[var(--ink-2)] ring-1 ring-[var(--line)]"
              >
                No shelves yet. Add your first shelf above.
              </p>
            ) : (
              shelves.map((shelf) => {
                const shelfBooks = booksByShelf.map.get(shelf.id) ?? []
                const editing = editingShelfId === shelf.id
                const renaming = busy?.kind === 'rename' && busy.shelfId === shelf.id
                return (
                  <section
                    key={shelf.id}
                    data-testid={`shelves-shelf-${shelf.id}`}
                    aria-label={shelf.label}
                    className="overflow-hidden rounded-[14px] bg-[var(--surface-2)] ring-1 ring-[var(--line)]"
                  >
                    {editing ? (
                      <form
                        onSubmit={(event) => {
                          void handleRenameSubmit(event, shelf)
                        }}
                        className="px-3.5 py-3"
                      >
                        <label
                          htmlFor={renameInputId}
                          className="block px-0.5 text-[12px] leading-[16px] font-medium text-[var(--ink-2)]"
                        >
                          Shelf name
                        </label>
                        <input
                          id={renameInputId}
                          ref={renameInputRef}
                          type="text"
                          value={editLabel}
                          onChange={(event) => {
                            setEditLabel(event.target.value)
                            if (error) setError(null)
                          }}
                          maxLength={MAX_SHELF_LABEL_LENGTH}
                          autoComplete="off"
                          disabled={busy !== null}
                          data-testid={`shelves-rename-input-${shelf.id}`}
                          className="mt-1.5 h-11 w-full rounded-[10px] bg-[var(--surface)] px-3.5 text-[16px] leading-[21px] text-[var(--ink)] ring-1 ring-[var(--line)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60"
                        />
                        <div className="mt-2 flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={cancelRename}
                            disabled={busy !== null}
                            data-testid={`shelves-rename-cancel-${shelf.id}`}
                            className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] px-3 text-[15px] leading-[20px] font-medium text-[var(--ink-2)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-2)] focus-visible:outline-none active:opacity-60 disabled:opacity-50"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            disabled={busy !== null || !editLabel.trim()}
                            aria-busy={renaming ? true : undefined}
                            data-testid={`shelves-rename-save-${shelf.id}`}
                            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[10px] bg-[var(--accent-fill)] px-4 text-[15px] leading-[20px] font-semibold text-[var(--on-accent)] transition-opacity duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-2)] focus-visible:outline-none active:opacity-80 disabled:opacity-50"
                          >
                            {renaming ? (
                              <Loader2
                                size={15}
                                strokeWidth={2}
                                aria-hidden="true"
                                className="animate-spin motion-reduce:animate-none"
                              />
                            ) : null}
                            Save
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="flex min-h-[56px] items-center gap-1 py-2 pr-1.5 pl-3.5">
                        <div className="min-w-0 flex-1">
                          <h3 className="text-[16px] leading-[21px] font-semibold break-words text-[var(--ink)]">
                            {shelf.label}
                          </h3>
                          <p
                            className="mt-0.5 text-[12px] leading-[16px] text-[var(--ink-2)]"
                            data-testid={`shelves-count-${shelf.id}`}
                          >
                            {booksCountLabel(shelfBooks.length)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => startRename(shelf)}
                          disabled={busy !== null}
                          aria-label="Edit shelf"
                          data-testid={`shelves-edit-${shelf.id}`}
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--bg-fill)] hover:text-[var(--ink)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none active:bg-[var(--bg-fill)] disabled:opacity-40"
                        >
                          <Pencil size={18} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setError(null)
                            setDeleteTarget(shelf)
                          }}
                          disabled={busy !== null}
                          aria-label="Delete shelf"
                          data-testid={`shelves-delete-${shelf.id}`}
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--danger-tint)] hover:text-[var(--danger)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none active:bg-[var(--danger-tint)] disabled:opacity-40"
                        >
                          <Trash2 size={18} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                      </div>
                    )}

                    {shelfBooks.length === 0 ? (
                      <p className="border-t border-[var(--line)] px-3.5 py-3 text-[13px] leading-[18px] text-[var(--ink-2)]">
                        No books on this shelf.
                      </p>
                    ) : (
                      <ul className="divide-y divide-[var(--line)] border-t border-[var(--line)]">
                        {shelfBooks.map(renderBookRow)}
                      </ul>
                    )}
                  </section>
                )
              })
            )}
          </div>

          <section
            data-testid="shelves-unassigned"
            aria-label={UNASSIGNED_LABEL}
            className="mt-4 overflow-hidden rounded-[14px] bg-[var(--surface-2)] ring-1 ring-[var(--line)]"
          >
            <div className="flex min-h-[56px] items-center gap-2 px-3.5 py-2">
              <div className="min-w-0 flex-1">
                <h3 className="text-[16px] leading-[21px] font-semibold text-[var(--ink)]">
                  {UNASSIGNED_LABEL}
                </h3>
                <p className="mt-0.5 text-[12px] leading-[16px] text-[var(--ink-2)]">
                  {booksCountLabel(booksByShelf.unassigned.length)}
                </p>
              </div>
            </div>
            {booksByShelf.unassigned.length === 0 ? (
              <p className="border-t border-[var(--line)] px-3.5 py-3 text-[13px] leading-[18px] text-[var(--ink-2)]">
                No unassigned books.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--line)] border-t border-[var(--line)]">
                {booksByShelf.unassigned.map(renderBookRow)}
              </ul>
            )}
          </section>
        </div>
      </Sheet>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete shelf?"
        message={
          deleteTarget
            ? `The shelf “${deleteTarget.label}” will disappear. Books on this shelf will move to “${UNASSIGNED_LABEL}” and you can assign them again.`
            : ''
        }
        cancelLabel="Cancel"
        confirmLabel="Delete shelf"
        destructive
        busy={deleting}
        onCancel={() => {
          if (deleting) return
          setDeleteTarget(null)
        }}
        onConfirm={() => {
          void handleDeleteConfirm()
        }}
      />
    </>
  )
}
