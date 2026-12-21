// Czyste typy i reguly trybu cloud (bez sieci, latwe do testow).
// Reguly biznesowe v3.1 sa identyczne z backendem Node (server/index.ts, server/covers.ts).
import type {
  ArchivedBook,
  Book,
  BookState,
  Category,
  ShelfId,
  ShelfMeta,
} from '../../shared/types.js'
import {
  UNASSIGNED_SHELF_ID,
  defaultShelfIdFor,
  isKnownShelfId,
  makeShelfId,
  normalizeArchive,
  normalizeShelves,
  normalizeShelfOrder,
  resolveShelves,
  sanitizeShelfLabel,
} from '../../shared/types.js'
import { ApiError } from './errors.js'

// ---------- stale / limity ----------

export const MAX_COVER_BYTES = 8 * 1024 * 1024
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024
export const MAX_PDF_BYTES = 20 * 1024 * 1024

export const AUTH_REQUIRED_MESSAGE =
  'Sign in with Google to use your cloud library.'

/** Flaga localStorage: uzytkownik celowo wszedl w podglad wbudowanej kopii offline. */
export const OFFLINE_COPY_STORAGE_KEY = 'librarium-offline-copy-v1'

// ---------- typy CloudState ----------

/** Wersja modelu danych = schemaVersion v3 (zgodna z shared/types.ts i danymi). */
export type CloudSchemaVersion = 3

export interface CloudAttachment {
  id: string
  name: string
  kind: 'image' | 'pdf'
  /** Ścieżka w prywatnym bucketie: `${userId}/note-attachments/${bookId}/${file}`. */
  path: string
  createdAt: string
  mime?: string
  size?: number
}

export interface CloudNote {
  /** Zwykły tekst (plain text, bez Markdownu), ta sama treść co data/notes/<id>.md. */
  text: string
  attachments: CloudAttachment[]
}

/** Book z shared/types.ts. coverUrl: "/covers/<plik>" | "cloud://<path>" | "https://..." | brak. */
export type CloudBook = Book

export type SessionSource = 'manual' | 'notification'

export interface CloudSession {
  id: string
  bookId: string
  bookTitle?: string
  date?: string
  createdAt?: string
  source?: SessionSource
  startedAt?: string
  minutes?: number
  note?: string
}

export interface ReadingReminderSettings {
  deskEnabled?: boolean
  deskTime?: string
  nightEnabled?: boolean
  nightTime?: string
  expiryEnabled?: boolean
  /** Stan urzadzenia (iOS): pierwsze uruchomienie apki, do przypomnienia o podpisie. */
  firstLaunchAt?: string
  /** Stan urzadzenia (iOS): sygnatura zaplanowanych powiadomien. */
  scheduledSignature?: string
}

export interface CloudProfile {
  displayName?: string
  /** Ścieżka w prywatnym bucketie: `${userId}/profile/avatar-<timestamp>.<ext>`. */
  avatarPath?: string
  avatarUpdatedAt?: string
  [key: string]: unknown
}

export const MAX_PROFILE_NAME_LENGTH = 40

export interface CloudSettings {
  readingReminders?: ReadingReminderSettings
  profile?: CloudProfile
  theme?: 'light' | 'dark' | 'system'
  [key: string]: unknown
}

/** Normalizuje pseudonim: zwykły tekst, bez znaków kontrolnych, max 40 znaków. */
export function normalizeProfileDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_PROFILE_NAME_LENGTH)
    .trim()
}

/** Sanityzuje profil w settings.profile, zachowując nieznane pola. */
export function sanitizeCloudProfile(raw: unknown): CloudProfile | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const source = raw as Record<string, unknown>
  const profile: CloudProfile = { ...(source as object) } as CloudProfile
  if ('displayName' in profile) {
    const displayName = normalizeProfileDisplayName(source.displayName)
    if (displayName) profile.displayName = displayName
    else delete profile.displayName
  }
  if ('avatarPath' in profile) {
    const rawPath = source.avatarPath
    if (
      typeof rawPath === 'string' &&
      rawPath.trim() &&
      !rawPath.includes('..') &&
      !rawPath.includes('\\')
    ) {
      profile.avatarPath = rawPath.trim()
    } else {
      delete profile.avatarPath
    }
  }
  if ('avatarUpdatedAt' in profile) {
    if (typeof source.avatarUpdatedAt === 'string' && source.avatarUpdatedAt.trim()) {
      profile.avatarUpdatedAt = source.avatarUpdatedAt
    } else {
      delete profile.avatarUpdatedAt
    }
  }
  return Object.keys(profile).length > 0 ? profile : undefined
}

export interface CloudState {
  schemaVersion: 3
  updatedAt: string
  books: CloudBook[]
  notes: Record<string, CloudNote>
  sessions: CloudSession[]
  settings: CloudSettings
  /** Pełna lista półek użytkownika; brak = domyślne 6 półek. */
  shelves?: ShelfMeta[]
  /** Ręczna kolejność książek na półce: shelfId -> lista identyfikatorów. */
  shelfOrder?: Record<string, string[]>
  /** Usunięte książki (miękkie usunięcie); można przywrócić. */
  archive?: ArchivedBook[]
}

export interface CloudCreateShelfInput {
  label: string
  description?: string
}

export interface CloudUpdateShelfInput {
  label?: string
  description?: string
}

export interface CloudCreateBookInput {
  title: string
  author: string
  category?: Category
  state?: BookState
  description?: string
  coverUrl?: string
}

export type CloudBookPatch = Partial<{
  title: string
  author: string
  description: string | null
  category: Category
  state: BookState
  coverUrl: string | null
}>

export type QueueState = 'queue_desk' | 'queue_night'

const BOOK_STATES: BookState[] = [
  'desk',
  'nightstand',
  'queue_desk',
  'queue_night',
  'read',
  'dnf',
  'wishlist',
]

const QUEUE_STATES: QueueState[] = ['queue_desk', 'queue_night']

// ---------- podstawowe predykaty / id ----------

export function isShelfId(value: unknown, shelves?: readonly ShelfMeta[] | null): value is ShelfId {
  return isKnownShelfId(value, shelves)
}

export function isBookState(value: unknown): value is BookState {
  return typeof value === 'string' && (BOOK_STATES as string[]).includes(value)
}

export function isQueueState(value: unknown): value is QueueState {
  return value === 'queue_desk' || value === 'queue_night'
}

/** UUID v4 z bezpiecznym fallbackiem takze dla http:// w sieci LAN (brak crypto.randomUUID). */
export function randomUuid(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto
  if (c && typeof c.randomUUID === 'function') {
    try {
      return c.randomUUID()
    } catch {
      /* niektore przegladarki rzucaja poza secure context */
    }
  }
  const bytes = new Uint8Array(16)
  if (c && typeof c.getRandomValues === 'function') {
    try {
      c.getRandomValues(bytes)
    } catch {
      fillRandomFallback(bytes)
    }
  } else {
    fillRandomFallback(bytes)
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function fillRandomFallback(bytes: Uint8Array): void {
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256)
  }
}

export function sanitizeBookId(id: string): string {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, '_')
}

function sanitizeAttachmentName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const base = (raw.split(/[\\/]/).pop() ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
  if (!base || base === '.' || base === '..') return undefined
  return base.slice(0, 200)
}

export function defaultAttachmentName(ext: string): string {
  const e = ext.toLowerCase()
  if (e === 'pdf') return 'Attachment.pdf'
  if (e === 'jpg' || e === 'jpeg') return 'Photo.jpg'
  if (e === 'png') return 'Photo.png'
  if (e === 'webp') return 'Photo.webp'
  if (e === 'gif') return 'Photo.gif'
  return 'Attachment'
}

export function normalizeAttachmentName(raw: unknown, ext: string): string {
  return sanitizeAttachmentName(raw) ?? defaultAttachmentName(ext)
}

// ---------- normalizacja / klonowanie stanu ----------

export function createEmptyCloudState(now: string = new Date().toISOString()): CloudState {
  return {
    schemaVersion: 3,
    updatedAt: now,
    books: [],
    notes: {},
    sessions: [],
    settings: {},
  }
}

/** Inicjalizacja liczy sie tylko gdy schemaVersion === 3 i books jest tablica (takze pusta). */
export function isValidCloudState(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const candidate = raw as { schemaVersion?: unknown; books?: unknown }
  return candidate.schemaVersion === 3 && Array.isArray(candidate.books)
}

export function cloneCloudState(state: CloudState): CloudState {
  return JSON.parse(JSON.stringify(state)) as CloudState
}

function normalizeAttachment(raw: unknown, now: string): CloudAttachment | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const a = raw as Record<string, unknown>
  if (typeof a.id !== 'string' || !a.id) return null
  if (typeof a.path !== 'string' || !a.path) return null
  if (a.kind !== 'image' && a.kind !== 'pdf') return null
  const pathExt = /\.[A-Za-z0-9]+$/.exec(a.path)?.[0]?.slice(1) ?? (a.kind === 'pdf' ? 'pdf' : 'jpg')
  const attachment: CloudAttachment = {
    id: a.id,
    name:
      typeof a.name === 'string' && a.name.trim()
        ? a.name
        : defaultAttachmentName(pathExt),
    kind: a.kind,
    path: a.path,
    createdAt: typeof a.createdAt === 'string' && a.createdAt ? a.createdAt : now,
  }
  if (typeof a.mime === 'string') attachment.mime = a.mime
  if (typeof a.size === 'number' && Number.isFinite(a.size)) attachment.size = a.size
  return attachment
}

export function normalizeCloudSessions(raw: unknown): CloudSession[] {
  if (!Array.isArray(raw)) return []
  const sessions: CloudSession[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const s = item as Record<string, unknown>
    if (typeof s.id !== 'string' || !s.id) continue
    if (typeof s.bookId !== 'string' || !s.bookId) continue
    const copy: CloudSession = { ...(s as object) } as CloudSession
    if (copy.source !== 'manual' && copy.source !== 'notification') delete copy.source
    if (typeof copy.bookTitle !== 'string') delete copy.bookTitle
    if (typeof copy.date !== 'string') delete copy.date
    if (typeof copy.createdAt !== 'string') delete copy.createdAt
    if (typeof copy.startedAt !== 'string') delete copy.startedAt
    if (typeof copy.minutes !== 'number' || !Number.isFinite(copy.minutes)) delete copy.minutes
    if (typeof copy.note !== 'string') delete copy.note
    sessions.push(copy)
  }
  return sessions
}

export function normalizeCloudState(raw: unknown, now: string = new Date().toISOString()): CloudState | null {
  if (!isValidCloudState(raw)) return null
  const source = raw as Record<string, unknown>
  const notes: Record<string, CloudNote> = {}
  if (source.notes && typeof source.notes === 'object' && !Array.isArray(source.notes)) {
    for (const [bookId, rawNote] of Object.entries(source.notes as Record<string, unknown>)) {
      if (!rawNote || typeof rawNote !== 'object' || Array.isArray(rawNote)) continue
      const note = rawNote as { text?: unknown; attachments?: unknown }
      const text = typeof note.text === 'string' ? note.text : ''
      const attachments: CloudAttachment[] = []
      if (Array.isArray(note.attachments)) {
        for (const rawAttachment of note.attachments) {
          const attachment = normalizeAttachment(rawAttachment, now)
          if (attachment) attachments.push(attachment)
        }
      }
      if (text !== '' || attachments.length > 0) {
        notes[bookId] = { text, attachments }
      }
    }
  }
  const settings: CloudSettings =
    source.settings && typeof source.settings === 'object' && !Array.isArray(source.settings)
      ? { ...(source.settings as CloudSettings) }
      : {}
  if ('profile' in settings) {
    const profile = sanitizeCloudProfile(settings.profile)
    if (profile) settings.profile = profile
    else delete settings.profile
  }
  const shelves = normalizeShelves(source.shelves)
  const shelfOrder = normalizeShelfOrder(source.shelfOrder)
  const archive = normalizeArchive(source.archive)
  return {
    schemaVersion: 3,
    updatedAt: typeof source.updatedAt === 'string' && source.updatedAt ? source.updatedAt : now,
    books: (source.books as CloudBook[]).map((book) =>
      book && typeof book === 'object' ? { ...book } : book,
    ),
    notes,
    sessions: normalizeCloudSessions(source.sessions),
    settings,
    ...(Array.isArray(source.shelves) ? { shelves } : {}),
    ...(Object.keys(shelfOrder).length > 0 ? { shelfOrder } : {}),
    ...(archive.length > 0 ? { archive } : {}),
  }
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/** Wybiera tylko przenosne ustawienia przypomnien (bez scheduledSignature i firstLaunchAt). */
export function sanitizeCloudReminderSettings(raw: unknown): ReadingReminderSettings | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const out: ReadingReminderSettings = {}
  if (typeof r.deskEnabled === 'boolean') out.deskEnabled = r.deskEnabled
  if (typeof r.deskTime === 'string' && TIME_RE.test(r.deskTime.trim())) {
    out.deskTime = r.deskTime.trim()
  }
  if (typeof r.nightEnabled === 'boolean') out.nightEnabled = r.nightEnabled
  if (typeof r.nightTime === 'string' && TIME_RE.test(r.nightTime.trim())) {
    out.nightTime = r.nightTime.trim()
  }
  if (typeof r.expiryEnabled === 'boolean') out.expiryEnabled = r.expiryEnabled
  return Object.keys(out).length > 0 ? out : undefined
}

export function mergeSessionsById(
  primary: CloudSession[],
  secondary: CloudSession[],
): CloudSession[] {
  const seen = new Set<string>()
  const out: CloudSession[] = []
  for (const session of [...primary, ...secondary]) {
    if (!session || typeof session.id !== 'string' || !session.id) continue
    if (seen.has(session.id)) continue
    seen.add(session.id)
    out.push({ ...session })
  }
  return out
}

function sessionFieldEqual(a: CloudSession, b: CloudSession): boolean {
  return (
    a.id === b.id &&
    a.bookId === b.bookId &&
    (a.bookTitle ?? '') === (b.bookTitle ?? '') &&
    (a.date ?? '') === (b.date ?? '') &&
    (a.createdAt ?? '') === (b.createdAt ?? '') &&
    (a.source ?? '') === (b.source ?? '') &&
    (a.startedAt ?? '') === (b.startedAt ?? '') &&
    (a.minutes ?? null) === (b.minutes ?? null) &&
    (a.note ?? '') === (b.note ?? '')
  )
}

/** Porownanie list sesji po id i polach (niezalezne od kolejnosci i kolejnosci kluczy w JSONB). */
export function sessionListsEqual(a: CloudSession[], b: CloudSession[]): boolean {
  if (a.length !== b.length) return false
  const map = new Map<string, CloudSession>()
  for (const session of b) map.set(session.id, session)
  for (const session of a) {
    const other = map.get(session.id)
    if (!other || !sessionFieldEqual(session, other)) return false
  }
  return true
}

export function reminderSettingsEqual(
  a: ReadingReminderSettings | undefined | null,
  b: ReadingReminderSettings | undefined | null,
): boolean {
  if (!a || !b) return false
  return (
    a.deskEnabled === b.deskEnabled &&
    a.deskTime === b.deskTime &&
    a.nightEnabled === b.nightEnabled &&
    a.nightTime === b.nightTime &&
    a.expiryEnabled === b.expiryEnabled
  )
}

// ---------- kolejki / sloty ----------

function nextQueuePosition(books: CloudBook[], queueState: QueueState, excludeId?: string): number {
  let max = 0
  for (const book of books) {
    if (book.state !== queueState || book.id === excludeId) continue
    const pos = Number(book.queuePosition)
    if (Number.isFinite(pos) && pos > max) max = pos
  }
  return max + 1
}

function packQueue(books: CloudBook[], queueState: QueueState, now: string): void {
  const indices = new Map<CloudBook, number>()
  books.forEach((book, index) => indices.set(book, index))
  const queue = books
    .filter((book) => book.state === queueState)
    .sort((a, b) => {
      const pa = Number.isInteger(a.queuePosition) ? (a.queuePosition as number) : Number.MAX_SAFE_INTEGER
      const pb = Number.isInteger(b.queuePosition) ? (b.queuePosition as number) : Number.MAX_SAFE_INTEGER
      if (pa !== pb) return pa - pb
      return (indices.get(a) ?? 0) - (indices.get(b) ?? 0)
    })
  queue.forEach((book, index) => {
    const position = index + 1
    if (book.queuePosition !== position) {
      book.queuePosition = position
      book.updatedAt = now
    }
  })
}

function slotError(slot: 'desk' | 'nightstand', holder: { id: string; title: string }): ApiError {
  const message =
    slot === 'desk'
      ? `“${holder.title}” is already on the desk. Change its status first.`
      : `“${holder.title}” is already on the nightstand. Change its status first.`
  return new ApiError(message, 409, 'SLOT_TAKEN')
}

function generateBookId(books: CloudBook[]): string {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = `bk_${randomUuid().slice(0, 12)}`
    if (!books.some((book) => book.id === id)) return id
  }
  return `bk_${randomUuid().replace(/-/g, '').slice(0, 16)}`
}

// ---------- ksiazki: create / patch / delete / reorder ----------

export function createBookInState(
  state: CloudState,
  input: CloudCreateBookInput,
  options: { id?: string; now?: string } = {},
): { state: CloudState; book: CloudBook } {
  const now = options.now ?? new Date().toISOString()
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError('Invalid JSON.', 400)
  }
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  const author = typeof input.author === 'string' ? input.author.trim() : ''
  if (!title) throw new ApiError('Enter a book title.', 400)
  if (!author) throw new ApiError('Enter an author.', 400)

  let bookState: BookState = 'queue_desk'
  if (input.state !== undefined) {
    if (!isBookState(input.state)) throw new ApiError('Invalid book state.', 400)
    bookState = input.state
  }

  let category: Category
  if (input.category === undefined) {
    category = defaultShelfIdFor(state.shelves)
  } else if (isShelfId(input.category, state.shelves)) {
    category = input.category
  } else {
    throw new ApiError('Invalid category (shelf).', 400)
  }

  if (bookState === 'desk') {
    const occupying = state.books.find((book) => book.state === 'desk')
    if (occupying) throw slotError('desk', occupying)
  }
  if (bookState === 'nightstand') {
    const occupying = state.books.find((book) => book.state === 'nightstand')
    if (occupying) throw slotError('nightstand', occupying)
  }

  const description =
    typeof input.description === 'string' && input.description.trim()
      ? input.description.trim()
      : undefined
  const coverUrl =
    typeof input.coverUrl === 'string' && input.coverUrl.trim()
      ? input.coverUrl.trim()
      : undefined

  const next = cloneCloudState(state)
  let id = options.id && typeof options.id === 'string' && options.id.trim() ? options.id.trim() : ''
  if (!id || next.books.some((book) => book.id === id)) {
    id = generateBookId(next.books)
  }
  const book: CloudBook = {
    id,
    title,
    author,
    ...(coverUrl ? { coverUrl } : {}),
    ...(description ? { description } : {}),
    category,
    state: bookState,
    ...(isQueueState(bookState)
      ? { queuePosition: nextQueuePosition(next.books, bookState) }
      : {}),
    createdAt: now,
    updatedAt: now,
  }
  next.books.push(book)
  next.updatedAt = now
  return { state: next, book }
}

export function patchBookInState(
  state: CloudState,
  id: string,
  patch: CloudBookPatch,
  now: string = new Date().toISOString(),
): { state: CloudState; book: CloudBook } {
  const existing = state.books.find((book) => book.id === id)
  if (!existing) throw new ApiError('Book not found.', 404)
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new ApiError('Invalid JSON.', 400)
  }

  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(patch, key)
  const body = patch as Record<string, unknown>

  const oldState = existing.state

  let newState: BookState = existing.state
  if (has('state')) {
    if (!isBookState(body.state)) throw new ApiError('Invalid book state.', 400)
    newState = body.state
  }

  let newTitle = existing.title
  if (has('title')) {
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (!title) throw new ApiError('Title cannot be empty.', 400)
    newTitle = title
  }

  let newAuthor = existing.author
  if (has('author')) {
    const author = typeof body.author === 'string' ? body.author.trim() : ''
    if (!author) throw new ApiError('Author cannot be empty.', 400)
    newAuthor = author
  }

  let newDescription: string | undefined = existing.description
  if (has('description')) {
    if (body.description !== null && typeof body.description !== 'string') {
      throw new ApiError('Invalid description.', 400)
    }
    const description = typeof body.description === 'string' ? body.description.trim() : ''
    newDescription = description || undefined
  }

  let newCoverUrl: string | undefined = existing.coverUrl
  if (has('coverUrl')) {
    if (body.coverUrl === null || body.coverUrl === '') {
      newCoverUrl = undefined
    } else if (typeof body.coverUrl === 'string') {
      const coverUrl = body.coverUrl.trim()
      newCoverUrl = coverUrl || undefined
    } else {
      throw new ApiError('Invalid coverUrl.', 400)
    }
  }

  let newCategory: Category = existing.category
  if (has('category')) {
    if (!isShelfId(body.category, state.shelves)) {
      throw new ApiError('Invalid category (shelf).', 400)
    }
    newCategory = body.category
  }

  if (oldState !== 'wishlist' && newState === 'wishlist') {
    throw new ApiError('A library book cannot be moved to the wishlist.', 400)
  }

  if (newState === 'desk') {
    const occupying = state.books.find((book) => book.id !== id && book.state === 'desk')
    if (occupying) throw slotError('desk', occupying)
  }
  if (newState === 'nightstand') {
    const occupying = state.books.find((book) => book.id !== id && book.state === 'nightstand')
    if (occupying) throw slotError('nightstand', occupying)
  }

  const next = cloneCloudState(state)
  const book = next.books.find((item) => item.id === id)!
  book.title = newTitle
  book.author = newAuthor
  if (newDescription !== undefined) book.description = newDescription
  else delete book.description
  if (newCoverUrl !== undefined) book.coverUrl = newCoverUrl
  else delete book.coverUrl
  book.category = newCategory

  if (isQueueState(newState) && oldState === newState) {
    if (!Number.isInteger(book.queuePosition) || (book.queuePosition ?? 0) < 1) {
      book.queuePosition = nextQueuePosition(next.books, newState, book.id)
    }
    book.state = newState
  } else if (isQueueState(newState)) {
    if (isQueueState(oldState)) {
      delete book.queuePosition
      book.state = newState
      packQueue(next.books, oldState, now)
    } else {
      book.state = newState
    }
    book.queuePosition = nextQueuePosition(next.books, newState, book.id)
  } else {
    if (isQueueState(oldState)) {
      delete book.queuePosition
      book.state = newState
      packQueue(next.books, oldState, now)
    } else {
      delete book.queuePosition
      book.state = newState
    }
  }

  book.updatedAt = now
  next.updatedAt = now
  return { state: next, book }
}

/** Miękkie usunięcie: książka trafia do archiwum (notatki, załączniki i okładka zostają). */
export function deleteBookInState(
  state: CloudState,
  id: string,
  now: string = new Date().toISOString(),
): { state: CloudState; removed: CloudBook } {
  const existing = state.books.find((book) => book.id === id)
  if (!existing) throw new ApiError('Book not found.', 404)
  const next = cloneCloudState(state)
  const index = next.books.findIndex((book) => book.id === id)
  if (index === -1) throw new ApiError('Book not found.', 404)
  const [removed] = next.books.splice(index, 1)
  if (isQueueState(removed.state)) {
    packQueue(next.books, removed.state, now)
  }
  const archivedBook: CloudBook = { ...removed }
  delete archivedBook.queuePosition
  const archive = next.archive ?? []
  if (!archive.some((entry) => entry.book.id === id)) {
    archive.push({ book: archivedBook, archivedAt: now })
  }
  next.archive = archive
  next.updatedAt = now
  return { state: next, removed }
}

/** Przywraca książkę z archiwum (bezpiecznie rozwiązuje kolizje slotów i kolejki). */
export function restoreBookInState(
  state: CloudState,
  id: string,
  now: string = new Date().toISOString(),
): { state: CloudState; book: CloudBook } {
  const archive = state.archive ?? []
  const entry = archive.find((item) => item.book.id === id)
  if (!entry) throw new ApiError('Archived book not found.', 404)
  if (state.books.some((book) => book.id === id)) {
    throw new ApiError('A book with this id already exists in the library.', 409)
  }
  const next = cloneCloudState(state)
  next.archive = (next.archive ?? []).filter((item) => item.book.id !== id)
  if (next.archive.length === 0) delete next.archive

  const restored: CloudBook = { ...entry.book }
  delete restored.queuePosition
  if (!isShelfId(restored.category, next.shelves)) {
    restored.category = UNASSIGNED_SHELF_ID
  }
  let targetState: BookState = restored.state
  if (targetState === 'desk' && next.books.some((book) => book.state === 'desk')) {
    targetState = 'queue_desk'
  } else if (
    targetState === 'nightstand' &&
    next.books.some((book) => book.state === 'nightstand')
  ) {
    targetState = 'queue_night'
  }
  restored.state = targetState
  if (isQueueState(targetState)) {
    restored.queuePosition = nextQueuePosition(next.books, targetState)
  }
  restored.updatedAt = now
  next.books.push(restored)
  next.updatedAt = now
  return { state: next, book: restored }
}

/** Trwałe usunięcie wpisu z archiwum (czyści też notatkę w stanie). */
export function purgeArchivedBookInState(
  state: CloudState,
  id: string,
  now: string = new Date().toISOString(),
): { state: CloudState; removed: CloudBook } {
  const archive = state.archive ?? []
  const entry = archive.find((item) => item.book.id === id)
  if (!entry) throw new ApiError('Archived book not found.', 404)
  const next = cloneCloudState(state)
  next.archive = (next.archive ?? []).filter((item) => item.book.id !== id)
  if (next.archive.length === 0) delete next.archive
  delete next.notes[id]
  next.updatedAt = now
  return { state: next, removed: entry.book }
}

export function reorderQueueInState(
  state: CloudState,
  orderedIds: string[],
  queueState: QueueState,
  now: string = new Date().toISOString(),
): { state: CloudState; changed: boolean } {
  if (!Array.isArray(orderedIds)) {
    throw new ApiError('Missing orderedIds field (array of ids).', 400)
  }
  if (!isQueueState(queueState)) {
    throw new ApiError(
      'Invalid queue state. Allowed: queue_desk, queue_night.',
      400,
    )
  }
  const booksById = new Map(state.books.map((book) => [book.id, book]))
  const seen = new Set<string>()
  for (const raw of orderedIds) {
    if (typeof raw !== 'string' || !raw) {
      throw new ApiError('Invalid id in orderedIds.', 400)
    }
    if (seen.has(raw)) {
      throw new ApiError(`Duplicate id in orderedIds: ${raw}.`, 400)
    }
    seen.add(raw)
    const book = booksById.get(raw)
    if (!book) throw new ApiError(`Book not found: ${raw}.`, 400)
    if (book.state !== queueState) {
      throw new ApiError(`Book ${raw} is not in queue ${queueState}.`, 400)
    }
  }

  const next = cloneCloudState(state)
  const queueBooks = next.books.filter((book) => book.state === queueState)
  const bookIndex = new Map(next.books.map((book, index) => [book.id, index]))
  const ordered = orderedIds.map((id) => next.books.find((book) => book.id === id)!)
  const remaining = queueBooks
    .filter((book) => !seen.has(book.id))
    .sort((a, b) => {
      const pa = a.queuePosition ?? Number.MAX_SAFE_INTEGER
      const pb = b.queuePosition ?? Number.MAX_SAFE_INTEGER
      if (pa !== pb) return pa - pb
      return (bookIndex.get(a.id) ?? 0) - (bookIndex.get(b.id) ?? 0)
    })
  const finalOrder = [...ordered, ...remaining]
  let changed = false
  finalOrder.forEach((book, index) => {
    const position = index + 1
    if (book.queuePosition !== position) {
      book.queuePosition = position
      book.updatedAt = now
      changed = true
    }
  })
  if (!changed) return { state, changed: false }
  next.updatedAt = now
  return { state: next, changed: true }
}

// ---------- polki: dodawanie / reczna kolejnosc ----------

export function createShelfInState(
  state: CloudState,
  input: CloudCreateShelfInput,
  now: string = new Date().toISOString(),
): { state: CloudState; shelf: ShelfMeta } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError('Invalid JSON.', 400)
  }
  const source = input as unknown as Record<string, unknown>
  const label = sanitizeShelfLabel(source.label)
  if (!label) throw new ApiError('Enter a shelf name.', 400)
  if (source.description !== undefined && typeof source.description !== 'string') {
    throw new ApiError('Invalid shelf description.', 400)
  }
  const description =
    typeof source.description === 'string'
      ? source.description
          .replace(/[\u0000-\u001f\u007f]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 240)
      : ''

  const existing = resolveShelves(state.shelves)
  const normalizedLabel = label.toLocaleLowerCase('pl')
  if (existing.some((shelf) => shelf.label.toLocaleLowerCase('pl') === normalizedLabel)) {
    throw new ApiError('A shelf with this name already exists.', 409)
  }
  const id = makeShelfId(label, [...existing.map((shelf) => shelf.id), UNASSIGNED_SHELF_ID])
  const shelf: ShelfMeta = { id, label, description }
  const next = cloneCloudState(state)
  next.shelves = [...existing, shelf]
  next.updatedAt = now
  return { state: next, shelf }
}

export function updateShelfInState(
  state: CloudState,
  shelfId: string,
  input: CloudUpdateShelfInput,
  now: string = new Date().toISOString(),
): { state: CloudState; shelf: ShelfMeta } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError('Invalid JSON.', 400)
  }
  const source = input as unknown as Record<string, unknown>
  const existing = resolveShelves(state.shelves)
  const current = existing.find((shelf) => shelf.id === shelfId)
  if (!current) throw new ApiError('Shelf not found.', 404)
  let label = current.label
  if ('label' in source && source.label !== undefined) {
    label = sanitizeShelfLabel(source.label)
    if (!label) throw new ApiError('Enter a shelf name.', 400)
  }
  let description = current.description
  if ('description' in source && source.description !== undefined) {
    if (typeof source.description !== 'string') {
      throw new ApiError('Invalid shelf description.', 400)
    }
    description = source.description
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240)
  }
  const normalizedLabel = label.toLocaleLowerCase('pl')
  if (
    existing.some(
      (shelf) =>
        shelf.id !== shelfId && shelf.label.toLocaleLowerCase('pl') === normalizedLabel,
    )
  ) {
    throw new ApiError('A shelf with this name already exists.', 409)
  }
  const shelf: ShelfMeta = { id: shelfId, label, description }
  const next = cloneCloudState(state)
  next.shelves = existing.map((item) => (item.id === shelfId ? shelf : item))
  next.updatedAt = now
  return { state: next, shelf }
}

/** Usuwa półkę; książki (także w koszyku i archiwum) trafiają do „Bez półki”. */
export function deleteShelfInState(
  state: CloudState,
  shelfId: string,
  now: string = new Date().toISOString(),
): { state: CloudState; movedBooks: number } {
  const existing = resolveShelves(state.shelves)
  if (!existing.some((shelf) => shelf.id === shelfId)) {
    throw new ApiError('Shelf not found.', 404)
  }
  const next = cloneCloudState(state)
  next.shelves = existing.filter((shelf) => shelf.id !== shelfId)
  let movedBooks = 0
  for (const book of next.books) {
    if (book.category === shelfId) {
      book.category = UNASSIGNED_SHELF_ID
      book.updatedAt = now
      movedBooks += 1
    }
  }
  if (next.archive) {
    for (const entry of next.archive) {
      if (entry.book.category === shelfId) {
        entry.book.category = UNASSIGNED_SHELF_ID
        movedBooks += 1
      }
    }
  }
  if (next.shelfOrder && shelfId in next.shelfOrder) {
    const { [shelfId]: _removed, ...rest } = next.shelfOrder
    next.shelfOrder = rest
  }
  next.updatedAt = now
  return { state: next, movedBooks }
}

export function reorderShelfInState(
  state: CloudState,
  shelfId: string,
  orderedIds: string[],
  now: string = new Date().toISOString(),
): { state: CloudState; changed: boolean } {
  if (!Array.isArray(orderedIds)) {
    throw new ApiError('Missing orderedIds field (array of ids).', 400)
  }
  if (!isShelfId(shelfId, state.shelves)) {
    throw new ApiError('Invalid shelf.', 400)
  }
  const booksById = new Map(state.books.map((book) => [book.id, book]))
  const seen = new Set<string>()
  for (const raw of orderedIds) {
    if (typeof raw !== 'string' || !raw) {
      throw new ApiError('Invalid id in orderedIds.', 400)
    }
    if (seen.has(raw)) {
      throw new ApiError(`Duplicate id in orderedIds: ${raw}.`, 400)
    }
    seen.add(raw)
    const book = booksById.get(raw)
    if (!book) throw new ApiError(`Book not found: ${raw}.`, 400)
    if (book.category !== shelfId) {
      throw new ApiError(`Book ${raw} does not belong to shelf ${shelfId}.`, 400)
    }
  }
  const previous = state.shelfOrder?.[shelfId] ?? []
  const same =
    previous.length === orderedIds.length &&
    previous.every((id, index) => id === orderedIds[index])
  if (same) return { state, changed: false }
  const next = cloneCloudState(state)
  next.shelfOrder = { ...(next.shelfOrder ?? {}), [shelfId]: orderedIds.slice() }
  next.updatedAt = now
  return { state: next, changed: true }
}

// ---------- notatki / zalaczniki ----------

export function putNotesInState(
  state: CloudState,
  id: string,
  markdown: string,
  now: string = new Date().toISOString(),
): { state: CloudState } {
  if (!state.books.some((book) => book.id === id)) {
    throw new ApiError('Book not found.', 404)
  }
  const text = typeof markdown === 'string' ? markdown : String(markdown ?? '')
  const next = cloneCloudState(state)
  const note = next.notes[id]
  if (text === '' && (!note || note.attachments.length === 0)) {
    delete next.notes[id]
  } else if (note) {
    note.text = text
  } else {
    next.notes[id] = { text, attachments: [] }
  }
  next.updatedAt = now
  return { state: next }
}

export function addAttachmentToState(
  state: CloudState,
  bookId: string,
  attachment: CloudAttachment,
  now: string = new Date().toISOString(),
): CloudState {
  if (!state.books.some((book) => book.id === bookId)) {
    throw new ApiError('Book not found.', 404)
  }
  const next = cloneCloudState(state)
  const note = next.notes[bookId] ?? { text: '', attachments: [] }
  note.attachments.push({ ...attachment })
  next.notes[bookId] = note
  next.updatedAt = now
  return next
}

export function deleteNoteAttachmentFromState(
  state: CloudState,
  bookId: string,
  attachmentId: string,
  now: string = new Date().toISOString(),
): { state: CloudState; removed: CloudAttachment } {
  if (!state.books.some((book) => book.id === bookId)) {
    throw new ApiError('Book not found.', 404)
  }
  const note = state.notes[bookId]
  const index = note?.attachments.findIndex((item) => item.id === attachmentId) ?? -1
  if (!note || index < 0) throw new ApiError('Attachment not found.', 404)
  const next = cloneCloudState(state)
  const nextNote = next.notes[bookId]
  const [removed] = nextNote.attachments.splice(index, 1)
  if (nextNote.text === '' && nextNote.attachments.length === 0) {
    delete next.notes[bookId]
  }
  next.updatedAt = now
  return { state: next, removed }
}

// ---------- dekodowanie i walidacja plikow (magic bytes) ----------

export type ImageExt = 'jpg' | 'png' | 'webp' | 'gif'
export type AttachmentExt = ImageExt | 'pdf'

export interface DecodedUpload {
  bytes: Uint8Array
  ext: AttachmentExt
  mime: string
  kind: 'image' | 'pdf'
  size: number
}

const MIME_BY_EXT: Record<ImageExt, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  let out = ''
  for (let i = start; i < end && i < bytes.length; i += 1) out += String.fromCharCode(bytes[i])
  return out
}

export function detectImageExt(bytes: Uint8Array): ImageExt | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg'
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png'
  }
  if (
    bytes.length >= 12 &&
    ascii(bytes, 0, 4) === 'RIFF' &&
    ascii(bytes, 8, 12) === 'WEBP'
  ) {
    return 'webp'
  }
  if (bytes.length >= 6) {
    const sig = ascii(bytes, 0, 6)
    if (sig === 'GIF87a' || sig === 'GIF89a') return 'gif'
  }
  return null
}

export function isPdfBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  )
}

export function mimeFromExt(ext: AttachmentExt): string {
  if (ext === 'pdf') return 'application/pdf'
  if ((ext as string) === 'jpeg') return 'image/jpeg'
  return MIME_BY_EXT[ext as ImageExt]
}

export function extFromMime(mime: string | undefined | null): AttachmentExt | null {
  if (!mime) return null
  const clean = mime.split(';')[0].trim().toLowerCase()
  if (clean === 'image/jpeg' || clean === 'image/jpg') return 'jpg'
  if (clean === 'image/png') return 'png'
  if (clean === 'image/webp') return 'webp'
  if (clean === 'image/gif') return 'gif'
  if (clean === 'application/pdf') return 'pdf'
  return null
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function validateBase64(base64: string): boolean {
  return Boolean(base64) && base64.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64)
}

function estimatedBytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return (base64.length / 4) * 3 - padding
}

const COVER_DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp|gif));base64,([\s\S]+)$/i

export function decodeCoverDataUrl(dataUrl: unknown): DecodedUpload {
  if (typeof dataUrl !== 'string' || !dataUrl.trim()) {
    throw new ApiError('Missing image data (dataUrl).', 400)
  }
  const match = dataUrl.trim().match(COVER_DATA_URL_RE)
  if (!match) {
    throw new ApiError('Unsupported format. Allowed: JPEG, PNG, WebP, GIF.', 400)
  }
  const base64 = match[2].replace(/\s+/g, '')
  if (!validateBase64(base64)) {
    throw new ApiError('Invalid base64 image data.', 400)
  }
  if (estimatedBytes(base64) > MAX_COVER_BYTES) {
    throw new ApiError('The photo is too large (maximum 8 MB).', 413)
  }
  const bytes = base64ToBytes(base64)
  if (bytes.length === 0) throw new ApiError('Empty image.', 400)
  if (bytes.length > MAX_COVER_BYTES) {
    throw new ApiError('The photo is too large (maximum 8 MB).', 413)
  }
  const ext = detectImageExt(bytes)
  if (!ext) {
    throw new ApiError('File is not a valid image (JPEG/PNG/WebP/GIF).', 400)
  }
  return { bytes, ext, mime: MIME_BY_EXT[ext], kind: 'image', size: bytes.length }
}

const ATTACHMENT_DATA_URL_RE =
  /^data:(image\/(?:jpeg|png|webp|gif)|application\/pdf|application\/octet-stream);base64,([\s\S]+)$/i

export function decodeNoteAttachmentDataUrl(dataUrl: unknown): DecodedUpload {
  if (typeof dataUrl !== 'string' || !dataUrl.trim()) {
    throw new ApiError('Missing file data (dataUrl).', 400)
  }
  const match = dataUrl.trim().match(ATTACHMENT_DATA_URL_RE)
  if (!match) {
    throw new ApiError('Unsupported format. Allowed: JPEG, PNG, WebP, GIF, PDF.', 400)
  }
  const base64 = match[2].replace(/\s+/g, '')
  if (!validateBase64(base64)) {
    throw new ApiError('Invalid base64 file data.', 400)
  }
  if (estimatedBytes(base64) > MAX_PDF_BYTES) {
    throw new ApiError('The file is too large (maximum 20 MB).', 413)
  }
  const bytes = base64ToBytes(base64)
  if (bytes.length === 0) throw new ApiError('Empty file.', 400)
  if (bytes.length > MAX_PDF_BYTES) {
    throw new ApiError('The file is too large (maximum 20 MB).', 413)
  }
  if (isPdfBytes(bytes)) {
    return { bytes, ext: 'pdf', mime: 'application/pdf', kind: 'pdf', size: bytes.length }
  }
  const ext = detectImageExt(bytes)
  if (ext) {
    if (bytes.length > MAX_IMAGE_BYTES) {
      throw new ApiError('The photo is too large (maximum 8 MB).', 413)
    }
    return { bytes, ext, mime: MIME_BY_EXT[ext], kind: 'image', size: bytes.length }
  }
  throw new ApiError('File is not a valid image or PDF.', 400)
}
