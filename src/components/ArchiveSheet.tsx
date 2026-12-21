import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Archive as ArchiveIcon, Loader2, RotateCcw, Trash2 } from 'lucide-react'
import type { ArchivedBook, Book, LibraryResponse } from '../../shared/types.js'
import { api, apiErrorMessage } from '../api.js'
import { ConfirmDialog } from './ConfirmDialog.js'
import { Cover } from './Cover.js'
import { Sheet } from './Sheet.js'

export interface ArchiveSheetProps {
  open: boolean
  onClose: () => void
  /** Archiwum z library.archive ?? [] (z już rozwiązanymi URL-ami okładek). */
  archive: ArchivedBook[]
  onUpdated: (library: LibraryResponse, restoredBook?: Book) => void
}

type ArchiveBusy = { id: string; action: 'restore' | 'purge' }

function formatArchivedDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

function archivedTime(entry: ArchivedBook): number {
  const parsed = Date.parse(entry.archivedAt)
  return Number.isNaN(parsed) ? 0 : parsed
}

/** Archiwum usuniętych książek: przywracanie do biblioteki i trwałe usuwanie. */
export function ArchiveSheet({
  open,
  onClose,
  archive,
  onUpdated,
}: ArchiveSheetProps): JSX.Element {
  const titleId = useId()
  const [busy, setBusy] = useState<ArchiveBusy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmEntry, setConfirmEntry] = useState<ArchivedBook | null>(null)
  const busyRef = useRef(false)
  const onUpdatedRef = useRef(onUpdated)
  onUpdatedRef.current = onUpdated

  // Ulotny stan błędów i potwierdzenia czyścimy przy każdym otwarciu/zamknięciu arkusza.
  useEffect(() => {
    setError(null)
    setConfirmEntry(null)
  }, [open])

  const sortedArchive = useMemo(() => {
    return [...archive].sort((a, b) => archivedTime(b) - archivedTime(a))
  }, [archive])

  async function handleRestore(entry: ArchivedBook) {
    if (busyRef.current) return
    const bookId = entry.book.id
    busyRef.current = true
    setBusy({ id: bookId, action: 'restore' })
    setError(null)
    try {
      const lib = await api.restoreBook(bookId)
      const restored = lib.books.find((book) => book.id === bookId)
      onUpdatedRef.current(lib, restored)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not restore the book. Try again.'))
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  async function handlePurgeConfirm() {
    const entry = confirmEntry
    if (!entry || busyRef.current) return
    const bookId = entry.book.id
    busyRef.current = true
    setBusy({ id: bookId, action: 'purge' })
    setError(null)
    try {
      const lib = await api.purgeArchivedBook(bookId)
      setConfirmEntry(null)
      onUpdatedRef.current(lib)
    } catch (err) {
      setConfirmEntry(null)
      setError(apiErrorMessage(err, 'Could not delete the book. Try again.'))
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  const purging = busy?.action === 'purge'

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        labelledBy={titleId}
        desktopWidth={640}
        testId="archive-sheet"
      >
        <div className="shrink-0 px-4 pt-1 lg:px-6 lg:pt-4">
          <div className="flex items-center justify-between gap-3">
            <h2
              id={titleId}
              className="text-[22px] leading-[28px] font-bold tracking-[-0.015em] text-[var(--ink)]"
            >
              Archive
            </h2>
            <button
              type="button"
              onClick={onClose}
              data-testid="archive-done"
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
              data-testid="archive-error"
              className="rounded-[12px] bg-[var(--danger-tint)] px-3.5 py-2.5 text-[13px] leading-[18px] font-medium break-words text-[var(--danger)]"
            >
              {error}
            </p>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-[max(24px,env(safe-area-inset-bottom))] lg:px-6 lg:pb-6">
          {sortedArchive.length === 0 ? (
            <div
              data-testid="archive-empty"
              className="flex flex-col items-center rounded-[14px] bg-[var(--surface-2)] px-6 py-10 text-center ring-1 ring-[var(--line)]"
            >
              <span
                aria-hidden="true"
                className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bg-fill)] text-[var(--ink-2)]"
              >
                <ArchiveIcon size={22} strokeWidth={1.75} />
              </span>
              <p className="mt-3 text-[17px] leading-[22px] font-semibold text-[var(--ink)]">
                Your archive is empty.
              </p>
              <p className="mt-1 text-[14px] leading-[19px] text-[var(--ink-2)]">
                Deleted books will appear here.
              </p>
            </div>
          ) : (
            <ul
              data-testid="archive-list"
              className="divide-y divide-[var(--line)] overflow-hidden rounded-[14px] bg-[var(--surface-2)] ring-1 ring-[var(--line)]"
            >
              {sortedArchive.map((entry) => {
                const book = entry.book
                const rowAction = busy && busy.id === book.id ? busy.action : null
                const dateLabel = formatArchivedDate(entry.archivedAt)
                const anyBusy = busy !== null
                return (
                  <li
                    key={book.id}
                    data-testid={`archive-item-${book.id}`}
                    className="px-3.5 py-3.5"
                  >
                    <div className="flex items-start gap-3">
                      <Cover
                        book={book}
                        className="h-[66px] w-11 shrink-0 rounded-[4px] shadow-[var(--elev-cover)] ring-1 ring-[var(--cover-hairline)]"
                        imgClassName="rounded-[4px]"
                      />
                      <div className="min-w-0 flex-1 pt-0.5">
                        <p className="line-clamp-2 text-[16px] leading-[21px] font-semibold break-words text-[var(--ink)]">
                          {book.title}
                        </p>
                        {book.author ? (
                          <p className="mt-0.5 line-clamp-1 text-[14px] leading-[19px] text-[var(--ink-2)]">
                            {book.author}
                          </p>
                        ) : null}
                        {dateLabel ? (
                          <p className="mt-1.5 text-[12px] leading-[16px] text-[var(--ink-2)]">
                            Archived {dateLabel}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          void handleRestore(entry)
                        }}
                        disabled={anyBusy}
                        aria-busy={rowAction === 'restore' ? true : undefined}
                        data-testid={`archive-restore-${book.id}`}
                        className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[10px] bg-[var(--accent-fill)] px-3.5 text-[15px] leading-[20px] font-semibold text-[var(--on-accent)] transition-opacity duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-2)] focus-visible:outline-none active:opacity-80 disabled:opacity-50 sm:flex-none"
                      >
                        {rowAction === 'restore' ? (
                          <Loader2
                            size={16}
                            strokeWidth={2}
                            aria-hidden="true"
                            className="animate-spin motion-reduce:animate-none"
                          />
                        ) : (
                          <RotateCcw size={16} strokeWidth={1.9} aria-hidden="true" />
                        )}
                        Restore
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setError(null)
                          setConfirmEntry(entry)
                        }}
                        disabled={anyBusy}
                        data-testid={`archive-purge-${book.id}`}
                        className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[10px] px-3.5 text-[15px] leading-[20px] font-medium text-[var(--danger)] transition-colors duration-150 hover:bg-[var(--danger-tint)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-2)] focus-visible:outline-none active:bg-[var(--danger-tint)] disabled:opacity-50 sm:flex-none"
                      >
                        {rowAction === 'purge' ? (
                          <Loader2
                            size={16}
                            strokeWidth={2}
                            aria-hidden="true"
                            className="animate-spin motion-reduce:animate-none"
                          />
                        ) : (
                          <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                        )}
                        Delete permanently
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </Sheet>

      <ConfirmDialog
        open={confirmEntry !== null}
        title="Delete book?"
        message={
          confirmEntry
            ? `Delete “${confirmEntry.book.title}” permanently? Notes and attachments will be gone forever.`
            : ''
        }
        cancelLabel="Cancel"
        confirmLabel="Delete permanently"
        destructive
        busy={purging}
        onCancel={() => {
          if (purging) return
          setConfirmEntry(null)
        }}
        onConfirm={() => {
          void handlePurgeConfirm()
        }}
      />
    </>
  )
}
