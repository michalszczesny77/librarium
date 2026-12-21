import { useEffect, useId, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { FileText, ImagePlus, Loader2, X } from 'lucide-react'
import type { Book, NoteAttachment } from '../../shared/types.js'
import { api, apiErrorMessage } from '../api.js'
import { fileToNoteAttachmentDataUrl, fileToNoteDataUrl } from '../lib/image.js'
import { Cover } from './Cover.js'
import { Sheet, useModalLayer } from './Sheet.js'

export interface NotesSheetProps {
  book: Book
  open: boolean
  onClose: () => void
}

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'
type NotesLoad = 'idle' | 'loading' | 'ready' | 'error'

const AUTOSAVE_DELAY = 700
const SAVED_VISIBLE_MS = 1500

const SUPPORTED_ATTACHMENT_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
])

function classifyAttachment(file: File): 'image' | 'pdf' | 'unsupported' {
  const type = (file.type || '').toLowerCase().split(';')[0].trim()
  const name = file.name || ''
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf'
  if (SUPPORTED_ATTACHMENT_IMAGE_MIMES.has(type)) return 'image'
  if (!type && /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(name)) return 'image'
  return 'unsupported'
}

function SaveIndicator({
  status,
  onRetry,
}: {
  status: SaveStatus
  onRetry: () => void
}): JSX.Element {
  return (
    <div
      className="mt-1.5 flex min-h-[18px] items-center justify-end text-[12px] leading-[16px]"
      aria-live="polite"
    >
      {status === 'saving' && (
        <span className="text-[var(--ink-2)]" data-testid="notes-save-status">
          Saving…
        </span>
      )}
      {status === 'saved' && (
        <span className="text-[var(--ink-2)]" data-testid="notes-save-status">
          Saved
        </span>
      )}
      {status === 'error' && (
        <button
          type="button"
          onClick={onRetry}
          data-testid="notes-save-status"
          className="rounded-[4px] text-[var(--danger)] underline decoration-[var(--danger)] underline-offset-2 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none"
        >
          Not saved. Try again
        </button>
      )}
    </div>
  )
}

function NotesLightbox({
  image,
  onClose,
}: {
  image: NoteAttachment | null
  onClose: () => void
}): JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null)
  const reduceMotion = useReducedMotion() === true

  useModalLayer({
    open: image !== null,
    onClose,
    getPanel: () => panelRef.current,
  })

  return createPortal(
    <AnimatePresence>
      {image && (
        <motion.div
          key="notes-lightbox"
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Note image"
          tabIndex={-1}
          data-testid="notes-lightbox"
          className="fixed inset-0 z-[140] flex items-center justify-center bg-[rgba(0,0,0,0.88)] p-4 pt-[max(64px,env(safe-area-inset-top))] pb-[max(24px,env(safe-area-inset-bottom))] focus:outline-none"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduceMotion ? 0.12 : 0.18, ease: [0.22, 1, 0.36, 1] }}
          onClick={onClose}
        >
          <button
            type="button"
            data-autofocus
            onClick={(event) => {
              event.stopPropagation()
              onClose()
            }}
            aria-label="Close image"
            data-testid="notes-lightbox-close"
            className="absolute top-[max(12px,env(safe-area-inset-top))] right-4 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--pin-badge-bg)] text-[var(--pin-badge-fg)] shadow-[0_1px_3px_rgba(0,0,0,0.28)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none"
          >
            <X size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <img
            src={image.url}
            alt="Note image"
            draggable={false}
            onClick={(event) => event.stopPropagation()}
            className="max-h-full max-w-full rounded-[8px] object-contain select-none"
          />
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}

export function NotesSheet({ book, open, onClose }: NotesSheetProps): JSX.Element {
  const titleId = useId()
  const notesFieldId = useId()
  const attachmentsHeadingId = useId()

  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const bookIdRef = useRef(book.id)
  bookIdRef.current = book.id

  const [notes, setNotes] = useState('')
  const [notesLoad, setNotesLoad] = useState<NotesLoad>('idle')
  const [notesStatus, setNotesStatus] = useState<SaveStatus>('idle')
  const [notesError, setNotesError] = useState<string | null>(null)
  const [notesReload, setNotesReload] = useState(0)
  const notesValueRef = useRef('')
  const notesSavedRef = useRef('')
  const notesTimerRef = useRef<number | null>(null)
  const notesHideRef = useRef<number | null>(null)
  const notesFlightRef = useRef<Promise<void> | null>(null)
  const notesPendingRef = useRef(false)
  const notesGenRef = useRef(0)
  const closingRef = useRef(false)

  const [attachments, setAttachments] = useState<NoteAttachment[]>([])
  const [attachmentBusy, setAttachmentBusy] = useState(false)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [deletingAttachmentId, setDeletingAttachmentId] = useState<string | null>(null)
  const [lightboxImageId, setLightboxImageId] = useState<string | null>(null)
  const attachmentInputRef = useRef<HTMLInputElement>(null)

  // Wczytanie notatek i załączników przy otwarciu / zmianie książki.
  useEffect(() => {
    const gen = ++notesGenRef.current
    if (notesTimerRef.current !== null) {
      window.clearTimeout(notesTimerRef.current)
      notesTimerRef.current = null
    }
    if (notesHideRef.current !== null) {
      window.clearTimeout(notesHideRef.current)
      notesHideRef.current = null
    }
    notesFlightRef.current = null
    notesPendingRef.current = false
    notesValueRef.current = ''
    notesSavedRef.current = ''
    setNotesStatus('idle')
    setNotesError(null)
    setAttachmentBusy(false)
    setAttachmentError(null)
    setDeletingAttachmentId(null)
    setLightboxImageId(null)
    closingRef.current = false

    if (!open) {
      setNotesReload(0)
      setNotesLoad('idle')
      setNotes('')
      setAttachments([])
      return
    }

    const id = book.id
    let cancelled = false
    setNotesLoad('loading')
    setNotes('')
    setAttachments([])
    api
      .getNotes(id)
      .then((res) => {
        if (cancelled || notesGenRef.current !== gen) return
        const text = typeof res?.markdown === 'string' ? res.markdown : ''
        const list = Array.isArray(res?.attachments) ? res.attachments : []
        notesValueRef.current = text
        notesSavedRef.current = text
        setNotes(text)
        setAttachments(list)
        setNotesLoad('ready')
      })
      .catch(() => {
        if (cancelled || notesGenRef.current !== gen) return
        setNotesLoad('error')
      })

    return () => {
      cancelled = true
    }
  }, [book.id, open, notesReload])

  // ----- Autozapis notatek (700 ms) -----
  function saveNotes(): Promise<void> {
    if (notesFlightRef.current) {
      notesPendingRef.current = true
      return notesFlightRef.current
    }
    const gen = notesGenRef.current
    const id = bookIdRef.current
    const value = notesValueRef.current
    if (value === notesSavedRef.current) return Promise.resolve()
    setNotesStatus('saving')
    setNotesError(null)
    const run = (async () => {
      try {
        await api.putNotes(id, value)
        if (notesGenRef.current !== gen) return
        notesSavedRef.current = value
        setNotesError(null)
        if (notesValueRef.current !== value) {
          notesPendingRef.current = true
        } else {
          setNotesStatus('saved')
          if (notesHideRef.current !== null) window.clearTimeout(notesHideRef.current)
          notesHideRef.current = window.setTimeout(() => {
            setNotesStatus((s) => (s === 'saved' ? 'idle' : s))
          }, SAVED_VISIBLE_MS)
        }
      } catch (err) {
        if (notesGenRef.current === gen) {
          setNotesStatus('error')
          setNotesError(apiErrorMessage(err, 'Not saved. Try again'))
        }
      } finally {
        if (notesGenRef.current === gen) {
          notesFlightRef.current = null
          if (notesPendingRef.current) {
            notesPendingRef.current = false
            if (notesValueRef.current !== notesSavedRef.current) void saveNotes()
          }
        }
      }
    })()
    notesFlightRef.current = run
    return run
  }

  function handleNotesChange(next: string) {
    setNotes(next)
    notesValueRef.current = next
    if (notesHideRef.current !== null) {
      window.clearTimeout(notesHideRef.current)
      notesHideRef.current = null
    }
    if (next === notesSavedRef.current) {
      if (notesTimerRef.current !== null) {
        window.clearTimeout(notesTimerRef.current)
        notesTimerRef.current = null
      }
      if (!notesFlightRef.current) setNotesStatus('idle')
      return
    }
    setNotesStatus('saving')
    if (notesTimerRef.current !== null) window.clearTimeout(notesTimerRef.current)
    notesTimerRef.current = window.setTimeout(() => {
      notesTimerRef.current = null
      void saveNotes()
    }, AUTOSAVE_DELAY)
  }

  async function flushNotes(): Promise<boolean> {
    if (notesTimerRef.current !== null) {
      window.clearTimeout(notesTimerRef.current)
      notesTimerRef.current = null
    }
    for (let i = 0; i < 3; i++) {
      if (notesFlightRef.current) {
        await notesFlightRef.current
      } else if (notesValueRef.current !== notesSavedRef.current) {
        await saveNotes()
      } else {
        return true
      }
      if (!notesFlightRef.current && notesValueRef.current === notesSavedRef.current) return true
    }
    return !notesFlightRef.current && notesValueRef.current === notesSavedRef.current
  }

  async function handleRequestClose() {
    if (closingRef.current) return
    if (notesValueRef.current === notesSavedRef.current) {
      onCloseRef.current()
      return
    }
    closingRef.current = true
    const id = bookIdRef.current
    try {
      const ok = await flushNotes()
      if ((ok && bookIdRef.current === id) || api.isSnapshotMode()) {
        closingRef.current = false
        onCloseRef.current()
      } else {
        closingRef.current = false
      }
    } catch {
      closingRef.current = false
    }
  }

  // ----- Załączniki (zdjęcia i PDF) -----
  async function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const files = input.files ? Array.from(input.files) : []
    if (files.length === 0 || attachmentBusy) return
    const id = bookIdRef.current
    const gen = notesGenRef.current
    setAttachmentError(null)
    setAttachmentBusy(true)
    try {
      for (const file of files) {
        if (notesGenRef.current !== gen || bookIdRef.current !== id) break
        const kind = classifyAttachment(file)
        if (kind === 'unsupported') {
          if (notesGenRef.current === gen && bookIdRef.current === id) {
            setAttachmentError('Choose a photo (JPG, PNG, WebP, GIF) or a PDF document.')
          }
          continue
        }
        let dataUrl: string
        try {
          dataUrl =
            kind === 'pdf'
              ? await fileToNoteAttachmentDataUrl(file)
              : await fileToNoteDataUrl(file)
        } catch (err) {
          if (notesGenRef.current === gen && bookIdRef.current === id) {
            setAttachmentError(
              err instanceof Error && err.message
                ? err.message
                : 'Could not add the attachment. Try again.',
            )
          }
          continue
        }
        if (notesGenRef.current !== gen || bookIdRef.current !== id) break
        try {
          const res = await api.uploadNoteAttachment(id, dataUrl, file.name)
          if (notesGenRef.current !== gen || bookIdRef.current !== id) break
          if (Array.isArray(res?.attachments)) setAttachments(res.attachments)
          else if (res?.attachment) setAttachments((prev) => [...prev, res.attachment])
        } catch (err) {
          if (notesGenRef.current === gen && bookIdRef.current === id) {
            setAttachmentError(
              apiErrorMessage(err, 'Could not add the attachment. Try again.'),
            )
          }
        }
      }
    } finally {
      input.value = ''
      setAttachmentBusy(false)
    }
  }

  async function handleDeleteAttachment(attachment: NoteAttachment) {
    if (deletingAttachmentId || attachmentBusy) return
    const id = bookIdRef.current
    const gen = notesGenRef.current
    setAttachmentError(null)
    setDeletingAttachmentId(attachment.id)
    try {
      const res = await api.deleteNoteAttachment(id, attachment.id)
      if (notesGenRef.current !== gen || bookIdRef.current !== id) return
      if (Array.isArray(res?.attachments)) setAttachments(res.attachments)
      else setAttachments((prev) => prev.filter((item) => item.id !== attachment.id))
      setLightboxImageId((current) => (current === attachment.id ? null : current))
    } catch (err) {
      if (notesGenRef.current === gen && bookIdRef.current === id) {
        setAttachmentError(
          apiErrorMessage(err, 'Could not remove the attachment. Try again.'),
        )
      }
    } finally {
      setDeletingAttachmentId((current) => (current === attachment.id ? null : current))
    }
  }

  const lightboxImage = lightboxImageId
    ? (attachments.find(
        (item) => item.id === lightboxImageId && item.kind === 'image',
      ) ?? null)
    : null

  let imageCounter = 0

  return (
    <>
      <Sheet
        open={open}
        onClose={() => {
          void handleRequestClose()
        }}
        labelledBy={titleId}
        desktopWidth={720}
        zClassName="z-[110]"
        testId="notes-sheet"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 px-4 pt-1 lg:px-6 lg:pt-4">
          <h2 id={titleId} className="text-[17px] leading-[22px] font-semibold text-[var(--ink)]">
            Notes
          </h2>
          <button
            type="button"
            onClick={() => {
              void handleRequestClose()
            }}
            data-testid="notes-done"
            className="-mr-2 flex min-h-[44px] items-center rounded-[10px] px-2 text-[17px] leading-[22px] font-semibold text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60"
          >
            Done
          </button>
        </div>

        <div
          className="mx-4 mt-2 flex shrink-0 items-center gap-3 lg:mx-6"
          data-testid="notes-context"
        >
          <Cover
            book={book}
            className="h-[42px] w-[28px] shrink-0 rounded-[4px] shadow-[var(--elev-cover)]"
            imgClassName="rounded-[4px]"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] leading-[20px] font-semibold text-[var(--ink)]">
              {book.title}
            </p>
            <p className="truncate text-[13px] leading-[18px] text-[var(--ink-2)]">{book.author}</p>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-4 pb-[max(24px,env(safe-area-inset-bottom))] lg:px-6 lg:pb-6">
          {notesLoad === 'loading' && (
            <div
              className="flex min-h-[40vh] items-center justify-center gap-2 rounded-[12px] bg-[var(--bg-fill)] text-[13px] leading-[18px] text-[var(--ink-2)]"
              role="status"
              data-testid="notes-loading"
            >
              <Loader2
                size={16}
                strokeWidth={1.75}
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
              Loading notes…
            </div>
          )}

          {notesLoad === 'error' && (
            <div
              className="flex min-h-[40vh] flex-col items-center justify-center gap-1 rounded-[12px] bg-[var(--bg-fill)] px-4 text-center"
              role="alert"
              data-testid="notes-load-error"
            >
              <p className="text-[13px] leading-[18px] text-[var(--ink-2)]">
                Could not load notes.
              </p>
              <button
                type="button"
                onClick={() => setNotesReload((n) => n + 1)}
                className="min-h-[44px] rounded-[8px] px-2 text-[15px] leading-[20px] font-medium text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60"
              >
                Try again
              </button>
            </div>
          )}

          {notesLoad === 'ready' && (
            <>
              <textarea
                id={notesFieldId}
                aria-label="Book notes"
                value={notes}
                onChange={(event) => handleNotesChange(event.target.value)}
                placeholder="Write notes…"
                data-testid="notes-textarea"
                className="min-h-[40vh] w-full resize-y rounded-[12px] bg-[var(--bg-fill)] p-4 text-[17px] leading-[22px] text-[var(--ink)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
              />
              <SaveIndicator
                status={notesStatus}
                onRetry={() => {
                  void saveNotes()
                }}
              />
              {notesStatus === 'error' && notesError && (
                <p
                  role="alert"
                  data-testid="notes-save-error"
                  className="mt-1 text-right text-[12px] leading-[16px] break-words text-[var(--danger)]"
                >
                  {notesError}
                </p>
              )}

              <section aria-labelledby={attachmentsHeadingId} className="mt-6">
                <h3
                  id={attachmentsHeadingId}
                  className="text-[17px] leading-[22px] font-semibold text-[var(--ink)]"
                >
                  Attachments
                </h3>

                <input
                  ref={attachmentInputRef}
                  type="file"
                  accept="image/*,application/pdf"
                  multiple
                  className="hidden"
                  tabIndex={-1}
                  aria-hidden="true"
                  disabled={attachmentBusy}
                  onChange={(event) => {
                    void handleFiles(event)
                  }}
                  data-testid="notes-attachment-input"
                />
                <button
                  type="button"
                  onClick={() => attachmentInputRef.current?.click()}
                  disabled={attachmentBusy}
                  aria-busy={attachmentBusy || undefined}
                  data-testid="notes-add-attachment"
                  className="mt-2 flex min-h-[44px] items-center gap-2 rounded-[12px] bg-[var(--bg-fill)] px-4 text-[15px] leading-[20px] font-semibold text-[var(--ink)] transition-opacity duration-150 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-70 disabled:opacity-60 motion-reduce:transition-none"
                >
                  {attachmentBusy ? (
                    <Loader2
                      size={18}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="animate-spin text-[var(--accent)] motion-reduce:animate-none"
                    />
                  ) : (
                    <ImagePlus
                      size={18}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="text-[var(--accent)]"
                    />
                  )}
                  {attachmentBusy ? 'Adding file…' : 'Add photo or PDF'}
                </button>

                {attachmentError && (
                  <p
                    role="alert"
                    data-testid="notes-attachment-error"
                    className="mt-2 text-[13px] leading-[18px] break-words text-[var(--danger)]"
                  >
                    {attachmentError}
                  </p>
                )}

                {attachments.length === 0 ? (
                  <p className="mt-3 text-[15px] leading-[20px] text-[var(--ink-2)]">
                    Add a photo or PDF of your notes
                  </p>
                ) : (
                  <div className="mt-3 grid grid-cols-3 gap-2" data-testid="notes-attachments">
                    {attachments.map((attachment) => {
                      const isPdf = attachment.kind === 'pdf'
                      let openLabel: string
                      if (isPdf) {
                        openLabel = `Open PDF: ${attachment.name || 'PDF'}`
                      } else {
                        imageCounter += 1
                        openLabel = `Enlarge photo ${imageCounter}`
                      }
                      return (
                        <div
                          key={attachment.id}
                          className="relative aspect-[3/4] overflow-hidden rounded-[8px] bg-[var(--bg-fill)] ring-1 ring-[var(--line)]"
                          data-testid={`note-attachment-${attachment.id}`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (isPdf) {
                                window.open(attachment.url, '_blank', 'noopener,noreferrer')
                              } else {
                                setLightboxImageId(attachment.id)
                              }
                            }}
                            aria-label={openLabel}
                            data-testid={`note-attachment-open-${attachment.id}`}
                            className="block h-full w-full focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-inset focus-visible:outline-none"
                          >
                            {isPdf ? (
                              <span className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-2 text-center">
                                <FileText
                                  size={28}
                                  strokeWidth={1.75}
                                  aria-hidden="true"
                                  className="shrink-0 text-[var(--ink-2)]"
                                />
                                <span className="text-[13px] leading-[18px] font-semibold text-[var(--ink)]">
                                  PDF
                                </span>
                                <span className="w-full truncate text-[13px] leading-[18px] text-[var(--ink-2)]">
                                  {attachment.name || 'PDF'}
                                </span>
                              </span>
                            ) : (
                              <img
                                src={attachment.url}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                draggable={false}
                                className="h-full w-full object-cover"
                              />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void handleDeleteAttachment(attachment)
                            }}
                            disabled={deletingAttachmentId === attachment.id || attachmentBusy}
                            aria-label={isPdf ? 'Remove attachment' : 'Remove photo'}
                            data-testid={`note-attachment-delete-${attachment.id}`}
                            className="absolute top-0 right-0 flex h-11 w-11 items-start justify-end rounded-[8px] p-2.5 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-inset focus-visible:outline-none disabled:cursor-default"
                          >
                            <span
                              className={[
                                'flex h-6 w-6 items-center justify-center rounded-full bg-[var(--pin-badge-bg)] text-[var(--pin-badge-fg)] shadow-[0_1px_3px_rgba(0,0,0,0.28)] transition-opacity duration-150 motion-reduce:transition-none',
                                deletingAttachmentId === attachment.id ? 'opacity-50' : '',
                              ].join(' ')}
                            >
                              <X size={14} strokeWidth={2} aria-hidden="true" />
                            </span>
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </Sheet>

      <NotesLightbox image={lightboxImage} onClose={() => setLightboxImageId(null)} />
    </>
  )
}
