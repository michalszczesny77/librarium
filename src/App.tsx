import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LayoutGroup } from 'framer-motion'
import type { Book, BookState, LibraryResponse } from '../shared/types.js'
import {
  SHELVES,
  UNASSIGNED_SHELF,
  UNASSIGNED_SHELF_ID,
  categoryLabel,
  isDefaultShelfId,
  resolveShelves,
} from '../shared/types.js'
import {
  api,
  apiErrorMessage,
  type CloudAuthState,
  type CloudSyncStatus,
  type ProfileState,
} from './api.js'
import { AppHeader } from './components/AppHeader.js'
import { PinnedSection } from './components/PinnedSection.js'
import { ShelfSection } from './components/ShelfSection.js'
import { Toast } from './components/Toast.js'
import { BookSheet } from './components/BookSheet.js'
import { AddBookSheet } from './components/AddBookSheet.js'
import { QueueOrderSheet } from './components/QueueOrderSheet.js'
import { MoreMenu, type ThemePref } from './components/MoreMenu.js'
import { NotesSheet } from './components/NotesSheet.js'
import { CartSheet } from './components/CartSheet.js'
import { ArchiveSheet } from './components/ArchiveSheet.js'
import { ShelvesSheet } from './components/ShelvesSheet.js'
import { ShelfGridSheet } from './components/ShelfGridSheet.js'
import { RemindersSheet } from './components/RemindersSheet.js'
import { AccountSheet } from './components/AccountSheet.js'
import { CloudLoadingScreen, LoginScreen } from './components/LoginScreen.js'
import { LongPressMenu } from './components/LongPressMenu.js'
import { applyTheme, readThemePref, saveThemePref } from './lib/theme.js'
import { isNativePlatform } from './lib/supabase.js'
import { initReminders, registerNotificationActionListener } from './lib/reminders.js'
import {
  moveBookAcrossShelves,
  moveBookToIndex,
  sameBookOrder,
  shelfBookIds,
  sortShelfBooks,
  type ShelfDropRequest,
} from './lib/shelfDrag.js'
import { useShelfDrag } from './lib/useShelfDrag.js'

type QueueState = 'queue_desk' | 'queue_night'

function isQueueState(state: BookState): state is QueueState {
  return state === 'queue_desk' || state === 'queue_night'
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase()
}

function resultsLabel(count: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
  return n === 1 ? '1 result' : `${n} results`
}

function filesLabel(count: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
  return n === 1 ? '1 file' : `${n} files`
}

function ShelfSkeleton() {
  return (
    <div aria-busy="true">
      <span className="sr-only">Loading library…</span>
      <div aria-hidden="true">
        <div className="mb-4 flex items-baseline justify-between gap-4">
          <div className="skeleton h-7 w-44 max-w-[60%] rounded-sm bg-fill" />
          <div className="skeleton h-4 w-16 rounded-sm bg-fill" />
        </div>
        <div className="grid grid-cols-3 gap-x-3 gap-y-6 sm:mx-auto sm:max-w-[720px] sm:grid-cols-4 sm:gap-x-5 sm:gap-y-8 lg:mx-0 lg:max-w-none lg:grid-cols-6">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="flex flex-col">
              <div className="skeleton aspect-[2/3] w-full rounded-sm bg-fill" />
              <div className="skeleton mt-2.5 h-3 w-20 max-w-full rounded-[4px] bg-fill" />
              <div className="skeleton mt-2 h-5 w-16 rounded-pill bg-fill" />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export default function App() {
  const [library, setLibrary] = useState<LibraryResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [cartOpen, setCartOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)
  const [queueInitial, setQueueInitial] = useState<QueueState>('queue_desk')
  const [menuOpen, setMenuOpen] = useState(false)
  const [remindersOpen, setRemindersOpen] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const [notesBookId, setNotesBookId] = useState<string | null>(null)
  const [profile, setProfile] = useState<ProfileState | null>(null)
  const [theme, setTheme] = useState<ThemePref>(() => readThemePref())
  const [syncing, setSyncing] = useState(false)
  const [toast, setToast] = useState<{ id: number; message: string } | null>(null)
  const [cloudAuth, setCloudAuth] = useState<CloudAuthState>(() => api.getCloudAuthState())
  const [cloudSync, setCloudSync] = useState<CloudSyncStatus>(() => api.getCloudSyncStatus())
  const [cloudSyncError, setCloudSyncError] = useState<string | null>(() =>
    api.getCloudSyncError(),
  )
  const [offlineCopyMode, setOfflineCopyMode] = useState(() => api.isOfflineCopyRequested())
  const [longPressBookId, setLongPressBookId] = useState<string | null>(null)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [shelvesOpen, setShelvesOpen] = useState(false)
  const [shelfGrid, setShelfGrid] = useState<{ id: string; title: string } | null>(null)
  const [returnToCart, setReturnToCart] = useState(false)
  const toastIdRef = useRef(0)
  const libraryRef = useRef<LibraryResponse | null>(null)
  libraryRef.current = library

  const showToast = useCallback((message: string) => {
    toastIdRef.current += 1
    setToast({ id: toastIdRef.current, message })
  }, [])

  const handleSignOut = useCallback(async () => {
    setMenuOpen(false)
    try {
      await api.signOut()
      setAccountOpen(false)
    } catch (err) {
      showToast('Could not sign out. Try again.')
      throw err
    }
  }, [showToast])

  // Subskrypcja stanu auth i statusu zapisu chmury (w trybie local: stale 'unconfigured'/'idle').
  useEffect(() => {
    setCloudAuth(api.getCloudAuthState())
    setCloudSync(api.getCloudSyncStatus())
    setCloudSyncError(api.getCloudSyncError())
    const offAuth = api.onCloudAuthChange((next) => {
      setCloudAuth(next)
      if (next.status === 'signed-in') {
        api.clearOfflineCopyRequested()
        setOfflineCopyMode(false)
      }
    })
    const offSync = api.onCloudSyncStatus((next) => {
      setCloudSync(next)
      setCloudSyncError(api.getCloudSyncError())
    })
    return () => {
      offAuth()
      offSync()
    }
  }, [])

  // Po zalogowaniu flaga podgladu kopii offline jest ignorowana i czyszczona.
  useEffect(() => {
    if (cloudAuth.status === 'signed-in' && offlineCopyMode) {
      api.clearOfflineCopyRequested()
      setOfflineCopyMode(false)
    }
  }, [cloudAuth.status, offlineCopyMode])

  const offlineCopyActive = offlineCopyMode && cloudAuth.status !== 'signed-in'
  const cloudReady =
    cloudAuth.status === 'unconfigured' ||
    cloudAuth.status === 'signed-in' ||
    offlineCopyActive
  const cloudUserId = cloudAuth.status === 'signed-in' ? cloudAuth.user.id : null
  const cloudUserEmail = cloudAuth.status === 'signed-in' ? cloudAuth.user.email : null

  // Profil (pseudonim + zdjęcie) tylko w trybie cloud po zalogowaniu.
  useEffect(() => {
    let cancelled = false
    if (cloudAuth.status !== 'signed-in') {
      setProfile(null)
      return
    }
    setProfile({ displayName: '', email: cloudUserEmail })
    const off = api.onProfileChange((next) => {
      if (!cancelled) setProfile(next)
    })
    void api
      .getProfile()
      .then((next) => {
        if (!cancelled) setProfile(next)
      })
      .catch(() => {
        if (!cancelled) setProfile({ displayName: '', email: cloudUserEmail })
      })
    return () => {
      cancelled = true
      off()
    }
  }, [cloudAuth.status, cloudUserId, cloudUserEmail])

  const loadLibrary = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.getLibrary()
      setLibrary(data)
    } catch {
      setError('Could not load the library.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!cloudReady) {
      setLibrary(null)
      setLoading(true)
      setError(null)
      setSelectedBookId(null)
      setAddOpen(false)
      setCartOpen(false)
      setQueueOpen(false)
      setMenuOpen(false)
      setRemindersOpen(false)
      setAccountOpen(false)
      setNotesBookId(null)
      setArchiveOpen(false)
      setShelvesOpen(false)
      setShelfGrid(null)
      setReturnToCart(false)
      setQuery('')
      return
    }
    void loadLibrary()
  }, [cloudReady, cloudUserId, offlineCopyActive, loadLibrary])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 2500)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    saveThemePref(theme)
    applyTheme(theme)
    if (theme !== 'system') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => applyTheme('system')
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onChange)
      return () => media.removeEventListener('change', onChange)
    }
    media.addListener(onChange)
    return () => media.removeListener(onChange)
  }, [theme])

  const books = library?.books ?? []

  // Powiadomienia: firstLaunchAt + przypomnienie o wygaśnięciu podpisu (na web no-op).
  useEffect(() => {
    void initReminders()
  }, [])

  // Po powrocie do apki (np. z Ustawień iPhone'a) ponownie sprawdzamy uprawnienia i plan.
  useEffect(() => {
    const onActive = () => {
      if (document.visibilityState !== 'visible') return
      void initReminders()
    }
    document.addEventListener('visibilitychange', onActive)
    window.addEventListener('focus', onActive)
    return () => {
      document.removeEventListener('visibilitychange', onActive)
      window.removeEventListener('focus', onActive)
    }
  }, [])

  // Tap w powiadomienie o wygaśnięciu podpisu -> podpowiedź.
  useEffect(() => {
    let disposed = false
    let cleanup: (() => void) | null = null
    void registerNotificationActionListener((action) => {
      if (action.type === 'expiry') {
        showToast('Remember to renew your signing in Xcode.')
      }
    }).then((unsubscribe) => {
      if (disposed) unsubscribe()
      else cleanup = unsubscribe
    })
    return () => {
      disposed = true
      if (cleanup) cleanup()
    }
  }, [showToast])

  const ownedBooks = useMemo(
    () => books.filter((book) => book.state !== 'wishlist'),
    [books],
  )

  const wishlistCount = useMemo(
    () => books.filter((book) => book.state === 'wishlist').length,
    [books],
  )

  const filteredBooks = useMemo(() => {
    const raw = query.trim()
    if (!raw) return ownedBooks
    const tokens = normalizeText(raw)
      .split(/\s+/)
      .filter(Boolean)
    if (tokens.length === 0) return ownedBooks
    return ownedBooks.filter((book) => {
      const haystack = normalizeText(`${book.title} ${book.author}`)
      return tokens.every((token) => haystack.includes(token))
    })
  }, [ownedBooks, query])

  const trimmedQuery = query.trim()
  const hasQuery = trimmedQuery.length > 0

  const shelves = useMemo(
    () => resolveShelves(library?.shelves ?? null),
    [library?.shelves],
  )

  const shelfIds = useMemo(() => new Set(shelves.map((shelf) => shelf.id)), [shelves])

  const sections = useMemo(() => {
    if (!library) return []
    const result: { id: string; title: string; books: Book[] }[] = []
    for (const shelf of shelves) {
      const shelfBooks = filteredBooks.filter(
        (book) => book.category === shelf.id && book.state !== 'wishlist',
      )
      const isCustom = !isDefaultShelfId(shelf.id)
      if (shelfBooks.length === 0) {
        // Domyslne puste polki sa ukryte; pusta polka uzytkownika zostaje widoczna
        // jako miejsce na upuszczenie (tylko poza wyszukiwaniem).
        if (isCustom && !hasQuery) {
          result.push({ id: shelf.id, title: shelf.label, books: [] })
        }
        continue
      }
      result.push({
        id: shelf.id,
        title: shelf.label,
        books: sortShelfBooks(shelfBooks, library.shelfOrder?.[shelf.id]),
      })
    }
    // "Bez polki" na samym dole: posiadane ksiazki bez przypisanej (istniejacej) polki.
    const unassignedBooks = filteredBooks.filter(
      (book) =>
        book.state !== 'wishlist' &&
        (book.category === UNASSIGNED_SHELF_ID || !shelfIds.has(book.category)),
    )
    if (unassignedBooks.length > 0) {
      result.push({
        id: UNASSIGNED_SHELF_ID,
        title: UNASSIGNED_SHELF.label,
        books: sortShelfBooks(
          unassignedBooks,
          library.shelfOrder?.[UNASSIGNED_SHELF_ID],
        ),
      })
    }
    return result
  }, [library, filteredBooks, shelves, shelfIds, hasQuery])

  const sectionEntries = useMemo(() => {
    const entries: { id: string; title: string; books: Book[]; eager: number; divided: boolean }[] = []
    let eagerLeft = 6
    for (const section of sections) {
      const eager = Math.max(0, Math.min(eagerLeft, section.books.length))
      eagerLeft -= eager
      entries.push({ ...section, eager, divided: entries.length > 0 })
    }
    return entries
  }, [sections])

  const gridBooks = useMemo(() => {
    if (!shelfGrid || !library) return []
    const isUnassigned = shelfGrid.id === UNASSIGNED_SHELF_ID
    const inShelf = ownedBooks.filter((book) =>
      isUnassigned
        ? book.category === UNASSIGNED_SHELF_ID || !shelfIds.has(book.category)
        : book.category === shelfGrid.id,
    )
    return sortShelfBooks(inShelf, library.shelfOrder?.[shelfGrid.id])
  }, [shelfGrid, library, ownedBooks, shelfIds])

  const openShelfGrid = useCallback(
    (id: string) => {
      const section = sections.find((item) => item.id === id)
      const title =
        section?.title ??
        (id === UNASSIGNED_SHELF_ID ? UNASSIGNED_SHELF.label : categoryLabel(id, shelves))
      setShelfGrid({ id, title })
    },
    [sections, shelves],
  )

  const selectedBook = selectedBookId
    ? (books.find((book) => book.id === selectedBookId) ?? null)
    : null
  const lastBookRef = useRef<Book | null>(null)
  if (selectedBook) lastBookRef.current = selectedBook
  const sheetBook = selectedBook ?? lastBookRef.current
  const notesBook = notesBookId
    ? (books.find((book) => book.id === notesBookId) ?? lastBookRef.current)
    : lastBookRef.current

  const snapshotInfo = api.getSnapshotInfo()
  // Markdown export is shown only on the local web build with a local Node backend:
  // not in cloud mode, offline copy, mobile snapshot, or the native app.
  const showMarkdownExport =
    !api.isCloudConfigured() &&
    !offlineCopyActive &&
    !api.isSnapshotMode() &&
    !isNativePlatform
  const existingIds = useMemo(() => books.map((book) => book.id), [books])
  const queueBooks = useMemo(
    () =>
      books
        .filter((book) => isQueueState(book.state))
        .slice()
        .sort((a, b) => {
          const stateDiff =
            (a.state === 'queue_desk' ? 0 : 1) - (b.state === 'queue_desk' ? 0 : 1)
          if (stateDiff !== 0) return stateDiff
          return (a.queuePosition ?? Number.MAX_SAFE_INTEGER) - (b.queuePosition ?? Number.MAX_SAFE_INTEGER)
        }),
    [books],
  )

  const openBook = useCallback((book: Book) => {
    setReturnToCart(false)
    setSelectedBookId(book.id)
  }, [])

  function handleAddCreated(next: LibraryResponse, book: Book) {
    setLibrary(next)
    setAddOpen(false)
    showToast(`Added: ${book.title}`)
  }

  function handleBookUpdated(next: LibraryResponse) {
    setLibrary(next)
  }

  const openLongPressMenu = useCallback((bookId: string) => {
    setLongPressBookId(bookId)
  }, [])

  const handleLongPressEdit = useCallback((book: Book) => {
    setLongPressBookId(null)
    setReturnToCart(false)
    setSelectedBookId(book.id)
  }, [])

  const handlePinAction = useCallback(
    async (
      book: Book,
      nextState: 'desk' | 'nightstand' | 'queue_desk' | 'queue_night',
    ) => {
      setLongPressBookId(null)
      try {
        const next = await api.patchBook(book.id, { state: nextState })
        setLibrary(next)
      } catch (err) {
        showToast(apiErrorMessage(err, 'Could not change the book status.'))
      }
    },
    [showToast],
  )

  const handleShelfDrop = useCallback(
    async (request: ShelfDropRequest) => {
      const lib = libraryRef.current
      if (!lib) return
      const { bookId, sourceShelf, targetShelf, targetIndex } = request
      if (sourceShelf === targetShelf) {
        const currentIds = shelfBookIds(lib.books, sourceShelf, lib.shelfOrder?.[sourceShelf])
        if (!currentIds.includes(bookId)) return
        const nextIds = moveBookToIndex(currentIds, bookId, targetIndex)
        if (sameBookOrder(currentIds, nextIds)) {
          // Upuszczenie na tej samej pozycji (lub bez ruchu): to long-press, pokaz menu akcji.
          setLongPressBookId(bookId)
          return
        }
        try {
          const next = await api.reorderShelf(sourceShelf, nextIds)
          setLibrary(next)
        } catch (err) {
          showToast(apiErrorMessage(err, 'Could not change the shelf order.'))
          try {
            setLibrary(await api.getLibrary())
          } catch {
            /* ignorujemy, komunikat błędu już pokazany */
          }
        }
        return
      }
      const sourceIds = shelfBookIds(lib.books, sourceShelf, lib.shelfOrder?.[sourceShelf])
      const targetIds = shelfBookIds(lib.books, targetShelf, lib.shelfOrder?.[targetShelf])
      const move = moveBookAcrossShelves(sourceIds, targetIds, bookId, targetIndex)
      try {
        await api.patchBook(bookId, { category: targetShelf })
        await api.reorderShelf(targetShelf, move.targetIds)
        const final = await api.reorderShelf(sourceShelf, move.sourceIds)
        setLibrary(final)
      } catch (err) {
        showToast(apiErrorMessage(err, 'Could not move the book to another shelf.'))
        try {
          setLibrary(await api.getLibrary())
        } catch {
          /* ignorujemy, komunikat błędu już pokazany */
        }
      }
    },
    [showToast],
  )

  function handleBookDeleted(id: string, title: string, next: LibraryResponse) {
    setLibrary(next)
    setSelectedBookId((current) => (current === id ? null : current))
    setNotesBookId((current) => (current === id ? null : current))
    showToast(`Moved to archive: ${title}`)
    if (returnToCart) {
      setReturnToCart(false)
      setCartOpen(true)
    }
  }

  async function handleMarkdownExport() {
    if (syncing) return
    setSyncing(true)
    try {
      const result = await api.exportMarkdown()
      const count = Array.isArray(result.files) ? result.files.length : result.booksWritten
      showToast(`Exported Markdown (${filesLabel(count)})`)
    } catch (err) {
      showToast(apiErrorMessage(err, 'Could not export. Try again.'))
    } finally {
      setMenuOpen(false)
      setSyncing(false)
    }
  }

  function openQueueOrderFromBook(queue: QueueState) {
    setSelectedBookId(null)
    setReturnToCart(false)
    setQueueInitial(queue)
    setQueueOpen(true)
  }

  function openQueueFromPinned(queue: QueueState) {
    setQueueInitial(queue)
    setQueueOpen(true)
  }

  const showEmptyLibrary = Boolean(library) && !loading && books.length === 0
  const showLoadError = !loading && Boolean(error) && !library
  const showShelves = Boolean(library) && !loading && !showLoadError && !showEmptyLibrary

  const longPressBook = longPressBookId
    ? (books.find((book) => book.id === longPressBookId) ?? null)
    : null

  useShelfDrag({
    disabled:
      !showShelves ||
      selectedBookId !== null ||
      longPressBookId !== null ||
      addOpen ||
      cartOpen ||
      queueOpen ||
      menuOpen ||
      remindersOpen ||
      accountOpen ||
      notesBookId !== null ||
      archiveOpen ||
      shelvesOpen ||
      shelfGrid !== null,
    dragDisabled: hasQuery,
    onDrop: handleShelfDrop,
    onOpenMenu: openLongPressMenu,
  })

  if (!offlineCopyActive) {
    if (cloudAuth.status === 'loading') {
      return <CloudLoadingScreen />
    }

    if (cloudAuth.status === 'signed-out') {
      return <LoginScreen />
    }
  }

  return (
    <LayoutGroup>
      <div className="min-h-dvh bg-bg text-ink">
        <AppHeader
          query={query}
          onQueryChange={setQuery}
          onAdd={() => setAddOpen(true)}
          onMenu={() => setMenuOpen(true)}
          onCart={() => setCartOpen(true)}
          cartCount={wishlistCount}
          menuOpen={menuOpen}
        />

        <main className="container-page pt-0 pb-[calc(env(safe-area-inset-bottom)+48px)] lg:pt-6">
          {loading ? <ShelfSkeleton /> : null}

          {showLoadError ? (
            <div className="flex flex-col items-start gap-1 py-4" role="alert">
              <p className="m-0 text-[17px] leading-[22px] text-ink">
                Could not load the library.
              </p>
              <button
                type="button"
                onClick={() => void loadLibrary()}
                className="inline-flex min-h-[44px] items-center text-[17px] leading-[22px] font-normal text-accent"
              >
                Try again
              </button>
            </div>
          ) : null}

          {showEmptyLibrary ? (
            <div className="flex flex-col items-center justify-center px-4 py-20 text-center">
              <p className="m-0 text-[17px] leading-[22px] text-ink-2">
                Your library is empty
              </p>
              <button
                type="button"
                onClick={() => setAddOpen(true)}
                className="btn-primary mt-4 h-[50px] px-5 text-[17px] leading-[22px]"
              >
                Add your first book
              </button>
            </div>
          ) : null}

          {showShelves ? (
            <>
              {hasQuery && filteredBooks.length > 0 ? (
                <p
                  role="status"
                  aria-live="polite"
                  className="mt-0 mb-4 text-[12px] leading-[16px] font-medium text-ink-2"
                >
                  {resultsLabel(filteredBooks.length)}
                </p>
              ) : null}

              {hasQuery && filteredBooks.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-4 py-16 text-center">
                  <p className="m-0 text-[17px] leading-[22px] text-ink-2">
                    No results for “{trimmedQuery}”
                  </p>
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="mt-1 inline-flex min-h-[44px] items-center px-3 text-[17px] leading-[22px] font-normal text-accent"
                  >
                    Clear
                  </button>
                </div>
              ) : (
                <div className="flex flex-col">
                  {!hasQuery ? (
                    <div className="mb-6 lg:mb-8">
                      <PinnedSection
                        books={books}
                        onSelect={(id: string) => {
                          setReturnToCart(false)
                          setSelectedBookId(id)
                        }}
                        onOpenQueue={openQueueFromPinned}
                      />
                    </div>
                  ) : null}
                  {sectionEntries.map((entry) => (
                    <div
                      key={entry.id}
                      className={
                        entry.divided
                          ? 'mt-4 border-t border-line pt-4 lg:mt-6 lg:pt-6'
                          : undefined
                      }
                    >
                      <ShelfSection
                        id={entry.id}
                        title={entry.title}
                        books={entry.books}
                        onOpen={openBook}
                        eagerCount={entry.eager}
                        onOpenShelf={openShelfGrid}
                      />
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : null}
        </main>

        {sheetBook ? (
          <BookSheet
            book={sheetBook}
            open={selectedBookId !== null}
            onClose={() => {
              setSelectedBookId(null)
              if (returnToCart) {
                setReturnToCart(false)
                setCartOpen(true)
              }
            }}
            onUpdated={handleBookUpdated}
            onDeleted={handleBookDeleted}
            onOpenQueueOrder={openQueueOrderFromBook}
            onOpenNotes={(book: Book) => setNotesBookId(book.id)}
            shelves={resolveShelves(library?.shelves)}
          />
        ) : null}

        {notesBook ? (
          <NotesSheet
            book={notesBook}
            open={notesBookId !== null}
            onClose={() => setNotesBookId(null)}
          />
        ) : null}

        <AddBookSheet
          open={addOpen}
          onClose={() => setAddOpen(false)}
          onCreated={handleAddCreated}
          existingIds={existingIds}
          shelves={resolveShelves(library?.shelves)}
          existingBooks={books}
          onLibraryUpdated={handleBookUpdated}
        />

        <QueueOrderSheet
          open={queueOpen}
          onClose={() => setQueueOpen(false)}
          books={queueBooks}
          onReordered={(next: LibraryResponse) => setLibrary(next)}
          initialQueue={queueInitial}
        />

        <CartSheet
          open={cartOpen}
          onClose={() => setCartOpen(false)}
          books={library?.books ?? []}
          shelves={resolveShelves(library?.shelves)}
          onSelectBook={(book: Book) => {
            setReturnToCart(true)
            setCartOpen(false)
            setSelectedBookId(book.id)
          }}
          onUpdated={handleBookUpdated}
        />

        {library ? (
          <ArchiveSheet
            open={archiveOpen}
            onClose={() => setArchiveOpen(false)}
            archive={library.archive ?? []}
            onUpdated={(next, restored) => {
              setLibrary(next)
              if (restored) showToast(`Restored: ${restored.title}`)
            }}
          />
        ) : null}

        <ShelvesSheet
          open={shelvesOpen}
          onClose={() => setShelvesOpen(false)}
          shelves={resolveShelves(library?.shelves)}
          books={books}
          onUpdated={handleBookUpdated}
        />

        {shelfGrid && library ? (
          <ShelfGridSheet
            open={true}
            onClose={() => setShelfGrid(null)}
            shelfId={shelfGrid.id}
            title={shelfGrid.title}
            books={gridBooks}
            onUpdated={handleBookUpdated}
            onOpenBook={(book: Book) => {
              setShelfGrid(null)
              setReturnToCart(false)
              setSelectedBookId(book.id)
            }}
          />
        ) : null}

        <MoreMenu
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          theme={theme}
          onThemeChange={(next: ThemePref) => setTheme(next)}
          onExportMarkdown={() => void handleMarkdownExport()}
          showMarkdownExport={showMarkdownExport}
          onOpenReminders={() => {
            setMenuOpen(false)
            setRemindersOpen(true)
          }}
          onOpenArchive={() => {
            setMenuOpen(false)
            setArchiveOpen(true)
          }}
          archiveCount={(library?.archive ?? []).length}
          onOpenShelves={() => {
            setMenuOpen(false)
            setShelvesOpen(true)
          }}
          shelvesCount={(library?.shelves ?? SHELVES).length}
          syncing={syncing}
          snapshotInfo={snapshotInfo}
          account={
            cloudAuth.status === 'signed-in'
              ? { email: cloudAuth.user.email, name: cloudAuth.user.name }
              : null
          }
          profile={profile}
          syncStatus={cloudSync}
          syncError={cloudSyncError}
          onOpenAccount={
            cloudAuth.status === 'signed-in'
              ? () => {
                  setMenuOpen(false)
                  setAccountOpen(true)
                }
              : undefined
          }
          offlineCopy={offlineCopyActive}
          onExitOfflineCopy={() => {
            api.clearOfflineCopyRequested()
            window.location.reload()
          }}
        />

        {cloudAuth.status === 'signed-in' ? (
          <AccountSheet
            open={accountOpen}
            onClose={() => setAccountOpen(false)}
            profile={profile ?? { displayName: '', email: cloudAuth.user.email }}
            onProfileChange={setProfile}
            syncStatus={cloudSync}
            syncError={cloudSyncError}
            onSignOut={handleSignOut}
          />
        ) : null}

        <RemindersSheet
          open={remindersOpen}
          onClose={() => setRemindersOpen(false)}
        />

        <LongPressMenu
          book={longPressBook}
          onClose={() => setLongPressBookId(null)}
          onPinDesk={(book: Book) =>
            void handlePinAction(book, book.state === 'desk' ? 'queue_desk' : 'desk')
          }
          onPinNightstand={(book: Book) =>
            void handlePinAction(
              book,
              book.state === 'nightstand' ? 'queue_night' : 'nightstand',
            )
          }
          onEdit={handleLongPressEdit}
        />

        <Toast message={toast?.message ?? null} />
      </div>
    </LayoutGroup>
  )
}
