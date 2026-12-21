import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, CSSProperties } from 'react'
import { ClipboardPaste, ImagePlus, Link2, Loader2 } from 'lucide-react'
import type {
  Book,
  BookState,
  LibraryResponse,
  ShelfId,
  ShelfMeta,
} from '../../shared/types.js'
import { api, apiErrorMessage } from '../api.js'
import { fileToCoverDataUrl } from '../lib/image.js'
import { StatusPicker } from './StatusPill.js'
import { Sheet } from './Sheet.js'
import { ShelfSelect } from './ShelfSelect.js'

export interface AddBookSheetProps {
  open: boolean
  onClose: () => void
  onCreated: (library: LibraryResponse, book: Book) => void
  defaultCategory?: ShelfId
  existingIds: string[]
  existingBooks?: Book[]
  shelves?: ShelfMeta[]
  onLibraryUpdated?: (library: LibraryResponse) => void
}

/** Normalizacja do wykrywania duplikatów: małe litery, bez diakrytyków, ł→l, interpunkcja → spacje. */
function normalizeBookText(value: string): string {
  return value
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const INITIAL_STAGE_STYLE: CSSProperties = {
  minHeight: 'min(620px, calc(100dvh - 200px))',
}

export function AddBookSheet({
  open,
  onClose,
  onCreated,
  defaultCategory,
  existingIds,
  existingBooks,
  shelves,
  onLibraryUpdated,
}: AddBookSheetProps): JSX.Element {
  const sheetTitleId = useId()
  const titleFieldId = useId()
  const authorFieldId = useId()
  const shelfFieldId = useId()
  const descFieldId = useId()
  const formId = useId()

  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const onCreatedRef = useRef(onCreated)
  onCreatedRef.current = onCreated
  const existingIdsRef = useRef(existingIds)
  existingIdsRef.current = existingIds
  const defaultCategoryRef = useRef(defaultCategory)
  defaultCategoryRef.current = defaultCategory
  const onLibraryUpdatedRef = useRef(onLibraryUpdated)
  onLibraryUpdatedRef.current = onLibraryUpdated
  const submittingRef = useRef(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const lookupGenRef = useRef(0)
  const descriptionRef = useRef<HTMLTextAreaElement>(null)

  const [linkUrl, setLinkUrl] = useState('')
  const [linkBusy, setLinkBusy] = useState(false)
  const [linkError, setLinkError] = useState<string | null>(null)
  const [linkSuccess, setLinkSuccess] = useState<string | null>(null)
  const [manualEntry, setManualEntry] = useState(false)
  // Progresywne odsłanianie: reszta formularza dopiero po udanym lookupie z linku.
  const [lookupReady, setLookupReady] = useState(false)

  const [title, setTitle] = useState('')
  const [author, setAuthor] = useState('')
  const [category, setCategory] = useState<ShelfId>(defaultCategory ?? 'rozwoj')
  const [state, setState] = useState<BookState>('queue_desk')
  const [description, setDescription] = useState('')
  const [coverDataUrl, setCoverDataUrl] = useState<string | null>(null)
  const [pendingCoverDataUrl, setPendingCoverDataUrl] = useState<string | null>(null)
  const [pendingCoverUrl, setPendingCoverUrl] = useState<string | null>(null)
  const [coverBusy, setCoverBusy] = useState(false)
  const [coverError, setCoverError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [pendingFinish, setPendingFinish] = useState<{
    library: LibraryResponse
    book: Book
  } | null>(null)

  function resetForm() {
    lookupGenRef.current += 1
    setLinkUrl('')
    setLinkBusy(false)
    setLinkError(null)
    setLinkSuccess(null)
    setManualEntry(false)
    setLookupReady(false)
    setTitle('')
    setAuthor('')
    setCategory(defaultCategoryRef.current ?? 'rozwoj')
    setState('queue_desk')
    setDescription('')
    setCoverDataUrl(null)
    setPendingCoverDataUrl(null)
    setPendingCoverUrl(null)
    setCoverBusy(false)
    setCoverError(null)
    setSubmitError(null)
    setSubmitting(false)
    setPendingFinish(null)
    submittingRef.current = false
    if (fileInputRef.current) fileInputRef.current.value = ''
    if (descriptionRef.current) descriptionRef.current.style.height = ''
  }

  useEffect(() => {
    if (!open) return
    resetForm()
    // Arkusz zawsze startuje od góry (bez przewinięcia z poprzedniego otwarcia).
    if (scrollRef.current) scrollRef.current.scrollTop = 0
    const raf = window.requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = 0
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => window.cancelAnimationFrame(raf)
  }, [open])

  function resizeDescription() {
    const el = descriptionRef.current
    if (!el) return
    el.style.height = 'auto'
    const next = Math.max(88, el.scrollHeight + 2)
    el.style.height = `${next}px`
  }

  useLayoutEffect(() => {
    if (!open || !lookupReady) return
    resizeDescription()
  }, [open, lookupReady, description])

  useEffect(() => {
    if (!open || !lookupReady) return
    const onResize = () => resizeDescription()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open, lookupReady])

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    setCoverError(null)
    setCoverBusy(true)
    try {
      const dataUrl = await fileToCoverDataUrl(file)
      // Plik wybrany ręcznie ma pierwszeństwo przed okładką z linku.
      setCoverDataUrl(dataUrl)
      setPendingCoverDataUrl(null)
      setPendingCoverUrl(null)
    } catch (err) {
      setCoverError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not read the photo. Try again.',
      )
    } finally {
      input.value = ''
      setCoverBusy(false)
    }
  }

  function removeCover() {
    setCoverDataUrl(null)
    setPendingCoverDataUrl(null)
    setPendingCoverUrl(null)
    setCoverError(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  function handleLinkChange(next: string) {
    setLinkUrl(next)
    setLinkError(null)
    setLinkSuccess(null)
  }

  async function handlePasteLink() {
    if (locked || linkBusy) return
    setLinkError(null)
    setLinkSuccess(null)
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
        throw new Error('clipboard unavailable')
      }
      const text = await navigator.clipboard.readText()
      const trimmed = typeof text === 'string' ? text.trim() : ''
      if (!trimmed) {
        setManualEntry(true)
        setLinkError('Clipboard is empty. Paste the link manually.')
        return
      }
      setLinkUrl(trimmed)
      setManualEntry(false)
      setLinkError(null)
    } catch {
      setManualEntry(true)
      setLinkError('Could not read the clipboard. Paste the link manually.')
    }
  }

  function handleClearLink() {
    if (locked || linkBusy) return
    setLinkUrl('')
    setLinkError(null)
    setLinkSuccess(null)
    setManualEntry(false)
  }

  async function handleLookup() {
    const url = linkUrl.trim()
    if (!url || linkBusy || locked) return
    const gen = ++lookupGenRef.current
    setLinkError(null)
    setLinkSuccess(null)
    setLinkBusy(true)
    try {
      const res = await api.lookupUrl(url)
      if (lookupGenRef.current !== gen) return
      const result = res?.result
      if (!result) {
        setLinkError('Could not read data from this link. Try again or use a different link.')
        return
      }
      setLookupReady(true)
      // Nowy link nadpisuje wszystkie pola danymi z lookupu (także czyszcząc stare).
      setTitle(typeof result.title === 'string' ? result.title.trim() : '')
      setAuthor(typeof result.author === 'string' ? result.author.trim() : '')
      setDescription(typeof result.description === 'string' ? result.description.trim() : '')
      const coverData =
        typeof result.coverDataUrl === 'string' ? result.coverDataUrl.trim() : ''
      const coverUrl = typeof result.coverUrl === 'string' ? result.coverUrl.trim() : ''
      if (coverData) {
        setPendingCoverDataUrl(coverData)
        setPendingCoverUrl(null)
        setCoverDataUrl(null)
      } else if (coverUrl) {
        setPendingCoverUrl(coverUrl)
        setPendingCoverDataUrl(null)
        setCoverDataUrl(null)
      } else {
        setPendingCoverUrl(null)
        setPendingCoverDataUrl(null)
        setCoverDataUrl(null)
      }
      setCoverError(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
      setLinkSuccess('Details filled in from the link. Check and edit if needed.')
    } catch (err) {
      if (lookupGenRef.current !== gen) return
      const fallback = 'Could not read data from this link. Try again or use a different link.'
      const message = err instanceof Error ? err.message.trim() : ''
      const usable = message && !/^(Failed to fetch|NetworkError|Load failed)/i.test(message)
      setLinkError(usable ? message : fallback)
    } finally {
      if (lookupGenRef.current === gen) setLinkBusy(false)
    }
  }

  const locked = submitting || pendingFinish !== null
  const coverPreviewSrc = coverDataUrl ?? pendingCoverDataUrl ?? pendingCoverUrl ?? null

  const duplicateBook = useMemo(() => {
    if (!lookupReady) return null
    const titleKey = normalizeBookText(title)
    const authorKey = normalizeBookText(author)
    if (!titleKey || !authorKey) return null
    const books = existingBooks ?? []
    return (
      books.find(
        (book) =>
          normalizeBookText(book.title) === titleKey &&
          normalizeBookText(book.author) === authorKey,
      ) ?? null
    )
  }, [lookupReady, title, author, existingBooks])
  const isDuplicate = duplicateBook !== null

  const canSubmit =
    lookupReady &&
    title.trim().length > 0 &&
    author.trim().length > 0 &&
    !isDuplicate &&
    !submitting &&
    !coverBusy &&
    !linkBusy &&
    pendingFinish === null

  async function handleSubmit() {
    if (!canSubmit || submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setSubmitError(null)
    try {
      const uploadCoverDataUrl = coverDataUrl ?? pendingCoverDataUrl
      const fallbackCoverUrl =
        !coverDataUrl && !pendingCoverDataUrl && pendingCoverUrl ? pendingCoverUrl : undefined
      const lib = await api.createBook({
        title: title.trim(),
        author: author.trim(),
        category,
        state,
        description: description.trim() || undefined,
        ...(fallbackCoverUrl ? { coverUrl: fallbackCoverUrl } : {}),
      })
      const created: Book | undefined =
        lib.books.find((b) => !existingIdsRef.current.includes(b.id)) ??
        lib.books[lib.books.length - 1]

      if (!created) {
        setSubmitError('Could not add the book. Try again.')
        setSubmitting(false)
        submittingRef.current = false
        return
      }

      if (uploadCoverDataUrl) {
        try {
          const libWithCover = await api.uploadBookCover(created.id, uploadCoverDataUrl)
          const finalBook = libWithCover.books.find((b) => b.id === created.id) ?? created
          resetForm()
          onCreatedRef.current(libWithCover, finalBook)
        } catch {
          setSubmitting(false)
          submittingRef.current = false
          setPendingFinish({ library: lib, book: created })
        }
        return
      }

      resetForm()
      onCreatedRef.current(lib, created)
    } catch (err) {
      setSubmitting(false)
      submittingRef.current = false
      setSubmitError(
        apiErrorMessage(err, 'Could not add the book. Try again.'),
      )
    }
  }

  function finishPending() {
    if (!pendingFinish) return
    const done = pendingFinish
    resetForm()
    onCreatedRef.current(done.library, done.book)
  }

  function requestClose() {
    if (submittingRef.current || submitting) return
    if (pendingFinish) {
      finishPending()
      return
    }
    onCloseRef.current()
  }

  return (
    <Sheet
      open={open}
      onClose={requestClose}
      labelledBy={sheetTitleId}
      desktopWidth={480}
      testId="add-book-sheet"
    >
      {/* Header: Anuluj / Nowa książka / Dodaj */}
      <div className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-b border-[var(--line)] px-4 pb-1 lg:px-6 lg:pt-4 lg:pb-3">
        <button
          type="button"
          onClick={requestClose}
          disabled={submitting}
          data-testid="add-book-cancel"
          className="-ml-2 min-h-[44px] justify-self-start rounded-[10px] px-2 text-[17px] leading-[22px] text-[var(--ink-2)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-40"
        >
          Cancel
        </button>
        <h2
          id={sheetTitleId}
          className="text-center text-[17px] leading-[22px] font-semibold whitespace-nowrap text-[var(--ink)]"
        >
          New book
        </h2>
        <button
          type="submit"
          form={formId}
          disabled={!canSubmit}
          data-testid="add-book-submit"
          className="flex min-h-[44px] min-w-[72px] items-center justify-center gap-1.5 justify-self-end rounded-[12px] bg-[var(--accent-fill)] px-3.5 text-[17px] leading-[22px] font-semibold text-[var(--on-accent)] transition-transform duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:scale-[0.98] disabled:bg-[var(--bg-fill)] disabled:text-[var(--ink-3)] disabled:opacity-100 disabled:active:scale-100 motion-reduce:transition-none"
        >
          {submitting && (
            <Loader2
              size={16}
              strokeWidth={2}
              aria-hidden="true"
              className="animate-spin motion-reduce:animate-none"
            />
          )}
          Add
        </button>
      </div>

      {submitError && (
        <div className="shrink-0 px-4 pt-3 lg:px-6">
          <p
            role="alert"
            data-testid="add-book-error"
            className="rounded-[10px] bg-[var(--danger-tint)] px-3 py-2 text-[13px] leading-[18px] text-[var(--danger)]"
          >
            {submitError}
          </p>
        </div>
      )}

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-4 pb-[max(24px,env(safe-area-inset-bottom))] lg:px-6 lg:pb-6"
      >
        {pendingFinish ? (
          <div className="pt-2" role="alert" data-testid="add-book-cover-failed">
            <p className="text-[15px] leading-[20px] text-[var(--ink)]">
              Book added, but the cover could not be uploaded.
            </p>
            <button
              type="button"
              onClick={finishPending}
              data-testid="add-book-cover-failed-ok"
              className="mt-4 flex min-h-[44px] w-full items-center justify-center rounded-[12px] bg-[var(--accent-fill)] px-5 text-[17px] leading-[22px] font-semibold text-[var(--on-accent)] transition-transform duration-150 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:scale-[0.98]"
            >
              OK
            </button>
          </div>
        ) : (
          <form
            id={formId}
            onSubmit={(e) => {
              e.preventDefault()
              void handleSubmit()
            }}
            noValidate
          >
            {/* Start: wklejenie linku i przygotowanie pozycji */}
            <div
              className={
                lookupReady
                  ? 'flex flex-col items-center gap-3'
                  : 'flex flex-col items-center justify-center gap-3'
              }
              style={lookupReady ? undefined : INITIAL_STAGE_STYLE}
            >
              <button
                type="button"
                onClick={() => {
                  void handlePasteLink()
                }}
                disabled={locked || linkBusy}
                data-testid="add-book-paste"
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[12px] bg-[var(--bg-fill)] px-5 text-[15px] leading-[20px] font-semibold text-[var(--ink)] transition-opacity duration-150 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-70 disabled:opacity-50 motion-reduce:transition-none"
              >
                <ClipboardPaste size={17} strokeWidth={1.75} aria-hidden="true" />
                Paste link
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleLookup()
                }}
                disabled={!linkUrl.trim() || linkBusy || locked}
                aria-busy={linkBusy || undefined}
                data-testid="add-book-lookup"
                className="flex min-h-[48px] w-full max-w-[280px] items-center justify-center gap-2 rounded-[12px] bg-[var(--accent-fill)] px-5 text-[15px] leading-[20px] font-semibold text-[var(--on-accent)] transition-transform duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:scale-[0.99] disabled:bg-[var(--bg-fill)] disabled:text-[var(--ink-3)] disabled:opacity-100 disabled:active:scale-100 motion-reduce:transition-none"
              >
                {linkBusy ? (
                  <Loader2
                    size={18}
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="animate-spin motion-reduce:animate-none"
                  />
                ) : (
                  <Link2 size={18} strokeWidth={1.75} aria-hidden="true" />
                )}
                {linkBusy ? 'Preparing…' : 'Fetch book'}
              </button>
              {manualEntry && (
                <input
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  value={linkUrl}
                  onChange={(e) => handleLinkChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      if (linkUrl.trim() && !linkBusy && !locked) void handleLookup()
                    }
                  }}
                  disabled={locked || linkBusy}
                  placeholder="Paste book link"
                  aria-label="Book link"
                  data-testid="add-book-link-manual"
                  className="h-11 w-full max-w-[280px] rounded-[12px] bg-[var(--bg-fill)] px-3.5 text-[16px] leading-[21px] text-[var(--ink)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60"
                />
              )}
              {linkUrl.trim().length > 0 && (
                <div className="flex max-w-[280px] items-center justify-center gap-1">
                  <p
                    data-testid="add-book-link-value"
                    title={linkUrl}
                    className="min-w-0 truncate text-[13px] leading-[18px] text-[var(--ink-2)]"
                  >
                    {linkUrl}
                  </p>
                  <button
                    type="button"
                    onClick={handleClearLink}
                    disabled={locked || linkBusy}
                    data-testid="add-book-link-clear"
                    className="min-h-[44px] shrink-0 rounded-[8px] px-1.5 text-[13px] leading-[18px] font-medium text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-50 motion-reduce:transition-none"
                  >
                    Clear
                  </button>
                </div>
              )}
              {linkError && (
                <p
                  role="alert"
                  data-testid="add-book-link-error"
                  className="max-w-[280px] rounded-[10px] bg-[var(--danger-tint)] px-3 py-2 text-center text-[13px] leading-[18px] break-words text-[var(--danger)]"
                >
                  {linkError}
                </p>
              )}
              {linkSuccess && (
                <p
                  role="status"
                  data-testid="add-book-link-success"
                  className="max-w-[280px] text-center text-[13px] leading-[18px] text-[var(--ink-2)]"
                >
                  {linkSuccess}
                </p>
              )}
            </div>

            {lookupReady ? (
              <>
                <div className="my-5 h-px bg-[var(--line)]" aria-hidden="true" />

                {isDuplicate && (
                  <p
                    role="alert"
                    data-testid="add-book-duplicate"
                    className="mb-4 rounded-[10px] bg-[var(--accent-tint)] px-3 py-2 text-[13px] leading-[18px] text-[var(--accent)]"
                  >
                    This book is already in your library.
                  </p>
                )}

                {/* Okładka */}
                <div className="flex items-center gap-4">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    tabIndex={-1}
                    aria-hidden="true"
                    disabled={locked || coverBusy || linkBusy}
                    onChange={(e) => {
                      void handleFileChange(e)
                    }}
                    data-testid="add-book-cover-input"
                  />
                  {coverPreviewSrc ? (
                    <img
                      src={coverPreviewSrc}
                      alt="Cover preview"
                      className="h-[96px] w-[64px] shrink-0 rounded-[8px] object-cover shadow-[var(--elev-cover)] ring-1 ring-[var(--line)]"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={locked || coverBusy || linkBusy}
                      aria-label="Add cover (optional)"
                      data-testid="add-book-cover-tile"
                      className="flex h-[96px] w-[64px] shrink-0 items-center justify-center rounded-[8px] bg-[var(--bg-fill)] text-[var(--ink-3)] transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-70 disabled:opacity-60"
                    >
                      {coverBusy ? (
                        <Loader2
                          size={22}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="animate-spin motion-reduce:animate-none"
                        />
                      ) : (
                        <ImagePlus size={22} strokeWidth={1.75} aria-hidden="true" />
                      )}
                    </button>
                  )}

                  <div className="min-w-0 flex-1">
                    {coverBusy ? (
                      <p
                        className="flex items-center gap-2 text-[13px] leading-[18px] text-[var(--ink-2)]"
                        role="status"
                      >
                        <Loader2
                          size={16}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="animate-spin motion-reduce:animate-none"
                        />
                        Preparing photo…
                      </p>
                    ) : coverPreviewSrc ? (
                      <div className="flex flex-wrap items-center gap-x-2">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          disabled={locked || linkBusy}
                          data-testid="add-book-cover-change"
                          className="min-h-[44px] rounded-[8px] px-1 text-[15px] leading-[20px] font-medium text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-50"
                        >
                          Change
                        </button>
                        <button
                          type="button"
                          onClick={removeCover}
                          disabled={locked || linkBusy}
                          data-testid="add-book-cover-remove"
                          className="min-h-[44px] rounded-[8px] px-1 text-[15px] leading-[20px] text-[var(--ink-2)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-50"
                        >
                          Remove
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={locked || coverBusy || linkBusy}
                        data-testid="add-book-cover-pick"
                        className="min-h-[44px] rounded-[8px] text-left text-[15px] leading-[20px] text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-50"
                      >
                        Add cover (optional)
                      </button>
                    )}
                  </div>
                </div>
                {coverError && (
                  <p
                    role="alert"
                    data-testid="add-book-cover-error"
                    className="mt-2 text-[13px] leading-[18px] break-words text-[var(--danger)]"
                  >
                    {coverError}
                  </p>
                )}

                <div className="mt-5 space-y-5">
                  <div>
                    <label
                      htmlFor={titleFieldId}
                      className="block text-[13px] leading-[18px] text-[var(--ink-2)]"
                    >
                      Title
                    </label>
                    <input
                      id={titleFieldId}
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      disabled={locked}
                      required
                      autoComplete="off"
                      placeholder="Book title"
                      data-testid="add-book-title"
                      className="mt-1.5 h-12 w-full rounded-[12px] bg-[var(--bg-fill)] px-4 text-[17px] leading-[22px] text-[var(--ink)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={authorFieldId}
                      className="block text-[13px] leading-[18px] text-[var(--ink-2)]"
                    >
                      Author
                    </label>
                    <input
                      id={authorFieldId}
                      type="text"
                      value={author}
                      onChange={(e) => setAuthor(e.target.value)}
                      disabled={locked}
                      required
                      autoComplete="off"
                      placeholder="Author"
                      data-testid="add-book-author"
                      className="mt-1.5 h-12 w-full rounded-[12px] bg-[var(--bg-fill)] px-4 text-[17px] leading-[22px] text-[var(--ink)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={shelfFieldId}
                      className="block text-[13px] leading-[18px] text-[var(--ink-2)]"
                    >
                      Shelf
                    </label>
                    <ShelfSelect
                      id={shelfFieldId}
                      value={category}
                      shelves={shelves}
                      disabled={locked}
                      testId="add-book-shelf"
                      className="mt-1.5"
                      onChange={(next) => setCategory(next)}
                      onShelfCreated={(lib) => onLibraryUpdatedRef.current?.(lib)}
                    />
                  </div>

                  <div aria-disabled={locked || undefined}>
                    <StatusPicker
                      value={state}
                      allowWishlist
                      onChange={setState}
                      onClear={() => setState('queue_desk')}
                      className={locked ? 'pointer-events-none opacity-60' : undefined}
                    />
                  </div>

                  {state === 'queue_desk' || state === 'queue_night' ? (
                    <p
                      className="text-[12px] leading-[16px] text-[var(--ink-2)]"
                      data-testid="add-book-queue-caption"
                    >
                      {state === 'queue_desk'
                        ? 'Added to the Desk queue by default. You can set the order in the queue.'
                        : 'Added to the Nightstand queue by default. You can set the order in the queue.'}
                    </p>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setState('queue_desk')}
                      disabled={locked}
                      data-testid="add-book-queue-reset"
                      className="inline-flex min-h-[44px] items-center rounded-[8px] text-[13px] leading-[18px] font-medium text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-50 motion-reduce:transition-none"
                    >
                      Add to queue
                    </button>
                  )}

                  <div>
                    <label
                      htmlFor={descFieldId}
                      className="block text-[13px] leading-[18px] text-[var(--ink-2)]"
                    >
                      Description
                    </label>
                    <textarea
                      ref={descriptionRef}
                      id={descFieldId}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      disabled={locked}
                      rows={1}
                      placeholder="Short description (optional)"
                      data-testid="add-book-description"
                      className="mt-1.5 min-h-[88px] w-full resize-none overflow-hidden rounded-[12px] bg-[var(--bg-fill)] px-4 py-3 text-[16px] leading-[21px] text-[var(--ink)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60"
                    />
                  </div>
                </div>
              </>
            ) : null}
          </form>
        )}
      </div>
    </Sheet>
  )
}
