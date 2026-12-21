import { constants as fsConstants, promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Book, BookState, Category, Library, ShelfId, ShelfMeta } from '../shared/types.js'
import {
  isKnownShelfId,
  normalizeArchive,
  normalizeShelves,
  normalizeShelfOrder,
} from '../shared/types.js'
import { buildSeedLibrary, SEED_NOTES } from './seed.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'))
const LIBRARY_FILE = path.join(DATA_DIR, 'library.json')
const NOTES_DIR = path.join(DATA_DIR, 'notes')
export const BACKUPS_DIR = path.join(DATA_DIR, 'backups')
export const NOTE_ATTACHMENTS_DIR = path.join(DATA_DIR, 'note-attachments')
/** Stary katalog v3 (obrazy). Sprzątany przy DELETE książki. */
export const NOTE_IMAGES_DIR = path.join(DATA_DIR, 'note-images')

const BOOK_STATES: BookState[] = [
  'desk',
  'nightstand',
  'queue_desk',
  'queue_night',
  'read',
  'dnf',
  'wishlist',
]

type QueueState = 'queue_desk' | 'queue_night'

const QUEUE_STATES: QueueState[] = ['queue_desk', 'queue_night']

const LEGACY_BOOK_KEYS = [
  'zone',
  'status',
  'progress',
  'readingModes',
  'lifeGoalId',
  'tags',
  'collection',
  'queueReason',
  'statusConfirmed',
  'isDemo',
  'pageCount',
  'rating',
  'liked',
  'disliked',
]

let library: Library | null = null

function isShelfId(value: unknown, shelves?: readonly ShelfMeta[]): value is ShelfId {
  return isKnownShelfId(value, shelves)
}

function isBookState(value: unknown): value is BookState {
  return typeof value === 'string' && (BOOK_STATES as string[]).includes(value)
}

function isQueueState(value: unknown): value is QueueState {
  return value === 'queue_desk' || value === 'queue_night'
}

export async function ensureDataDir(): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true })
  await fs.mkdir(NOTES_DIR, { recursive: true })
}

async function writeLibrary(lib: Library): Promise<void> {
  await ensureDataDir()
  await fs.writeFile(LIBRARY_FILE, JSON.stringify(lib, null, 2), 'utf-8')
}

async function writeSeedNotes(): Promise<void> {
  await ensureDataDir()
  for (const [bookId, md] of Object.entries(SEED_NOTES)) {
    const target = path.join(NOTES_DIR, `${bookId}.md`)
    try {
      // Istniejących notatek nie nadpisujemy. Seed tworzy tylko brakujące pliki.
      await fs.access(target)
      continue
    } catch {
      // plik nie istnieje, utworzymy go poniżej
    }
    await fs.writeFile(target, md, 'utf-8')
  }
}

/**
 * Kopia surowych bajtów data/library.json do data/backups/ przed migracją.
 * Nigdy nie nadpisuje istniejącego backupu; ustawia 0o444. Błąd przerywa migrację.
 */
export async function backupLibraryBeforeMigration(
  oldSchemaVersion: number | string,
): Promise<string> {
  await fs.mkdir(BACKUPS_DIR, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  let attempt = 0
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const suffix = attempt === 0 ? '' : `-${attempt}`
    const filename = `library.v${oldSchemaVersion}.schema.${stamp}${suffix}.json`
    const target = path.resolve(BACKUPS_DIR, filename)
    if (!target.startsWith(BACKUPS_DIR + path.sep)) {
      throw new Error('Invalid library backup path.')
    }
    try {
      await fs.copyFile(LIBRARY_FILE, target, fsConstants.COPYFILE_EXCL)
      await fs.chmod(target, 0o444)
      return target
    } catch (err: any) {
      if (err?.code === 'EEXIST') {
        attempt += 1
        continue
      }
      throw err
    }
  }
}

function prefersNightModes(book: any): boolean {
  const raw: unknown[] = Array.isArray(book?.readingModes) ? book.readingModes : []
  const modes = raw.filter((m): m is string => typeof m === 'string')
  const hasNight = modes.some((m) => m === 'bedtime' || m === 'chill')
  const hasDesk = modes.some((m) => m === 'desk_notes' || m === 'growth')
  return hasNight && !hasDesk
}

function guessOldSchemaVersion(parsed: any, rawText: string): number {
  if (parsed && typeof parsed === 'object' && typeof parsed.schemaVersion === 'number') {
    return parsed.schemaVersion
  }
  const match = rawText.match(/"schemaVersion"\s*:\s*(\d+)/)
  return match ? Number(match[1]) : 1
}

interface MigrationEntry {
  book: Book
  index: number
  overflow: boolean
  queueSortKey: number
}

/**
 * Deterministic migration from v1/v2 files to schema v3.
 * Unknown books keep the closest matching state and shelf; the input is not mutated.
 */
export function migrateLibraryToV3(
  raw: any,
  now = new Date().toISOString(),
): Library {
  const rawBooks: any[] = Array.isArray(raw?.books) ? raw.books : []
  const entries: MigrationEntry[] = []

  rawBooks.forEach((b: any, index: number) => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return

    const id = typeof b.id === 'string' && b.id ? b.id : `bk_migrated_${index}`
    const rawState = typeof b.state === 'string' ? b.state : undefined

    let state: BookState
    let usedStructuredState = false

    if (rawState === 'reading') {
      usedStructuredState = true
      state = prefersNightModes(b) ? 'queue_night' : 'queue_desk'
    } else if (rawState === 'queue') {
      usedStructuredState = true
      state = 'queue_desk'
    } else if (isBookState(rawState)) {
      usedStructuredState = true
      state = rawState
    } else {
      // Legacy v1 fields: zone / status.
      const zone = typeof b.zone === 'string' ? b.zone : ''
      const status = typeof b.status === 'string' ? b.status : ''
      if (zone === 'wishlist') state = 'wishlist'
      else if (status === 'finished' || zone === 'read') state = 'read'
      else if (status === 'dnf' || status === 'parked' || zone === 'unfinished') {
        state = 'dnf'
      } else if (zone === 'desk') state = 'desk'
      else if (zone === 'nightstand') state = 'nightstand'
      else if (zone === 'queue' || status === 'unread' || status === 'reading') {
        state = prefersNightModes(b) ? 'queue_night' : 'queue_desk'
      } else {
        state = 'queue_desk'
      }
    }

    let category: Category
    if (isShelfId(b.category)) {
      category = b.category
    } else if (usedStructuredState) {
      category = 'rozwoj'
    } else {
      category = 'rozwoj'
    }

    const title = typeof b.title === 'string' ? b.title : ''
    const author = typeof b.author === 'string' ? b.author : ''
    const createdAt =
      typeof b.createdAt === 'string' && b.createdAt ? b.createdAt : now
    const description =
      typeof b.description === 'string' && b.description ? b.description : undefined
    const coverUrl =
      typeof b.coverUrl === 'string' && b.coverUrl ? b.coverUrl : undefined
    const spineColor =
      typeof b.spineColor === 'string' && b.spineColor ? b.spineColor : undefined

    const book: Book = {
      id,
      title,
      author,
      ...(coverUrl ? { coverUrl } : {}),
      ...(description ? { description } : {}),
      category,
      state,
      ...(spineColor ? { spineColor } : {}),
      createdAt,
      updatedAt: now,
    }

    const legacyPos = Number(b.queuePosition)
    const queueSortKey =
      Number.isFinite(legacyPos) && legacyPos >= 1
        ? legacyPos
        : Number.MAX_SAFE_INTEGER

    entries.push({
      book,
      index,
      overflow: false,
      queueSortKey,
    })
  })

  // Duplicate desk / nightstand slots: the first entry keeps the slot,
  // extra entries move to the end of queue_desk.
  for (const slot of ['desk', 'nightstand'] as const) {
    const occupants = entries.filter((e) => e.book.state === slot)
    if (occupants.length <= 1) continue
    const winner = occupants[0]
    for (const e of occupants) {
      if (e === winner) continue
      e.book.state = 'queue_desk'
      e.overflow = true
      e.queueSortKey = Number.MAX_SAFE_INTEGER
    }
  }

  // Normalize each queue: overflow entries last, then legacy order, then file order.
  for (const queueState of QUEUE_STATES) {
    const queueEntries = entries
      .filter((e) => e.book.state === queueState)
      .sort((a, b) => {
        const ga = a.overflow ? 1 : 0
        const gb = b.overflow ? 1 : 0
        if (ga !== gb) return ga - gb
        if (a.queueSortKey !== b.queueSortKey) return a.queueSortKey - b.queueSortKey
        return a.index - b.index
      })
    queueEntries.forEach((e, i) => {
      e.book.queuePosition = i + 1
    })
  }

  return {
    schemaVersion: 3,
    books: entries.map((e) => e.book),
  }
}

/** Pełna walidacja niezmienników v3 (idempotencja loadLibrary). */
export function isV3Library(raw: any): raw is Library {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  if (raw.schemaVersion !== 3) return false
  if (!Array.isArray(raw.books)) return false
  if (
    'connections' in raw ||
    'lifeGoals' in raw ||
    'wishlistOverlaps' in raw
  ) {
    return false
  }

  const queuePositions: Record<QueueState, number[]> = {
    queue_desk: [],
    queue_night: [],
  }
  let deskCount = 0
  let nightstandCount = 0

  let customShelves: ShelfMeta[] | undefined
  if (raw.shelves !== undefined) {
    if (!Array.isArray(raw.shelves)) return false
    customShelves = normalizeShelves(raw.shelves)
    if (customShelves.length !== raw.shelves.length) return false
  }
  if (raw.archive !== undefined) {
    if (!Array.isArray(raw.archive)) return false
    if (normalizeArchive(raw.archive).length !== raw.archive.length) return false
  }
  if (raw.shelfOrder !== undefined) {
    if (!raw.shelfOrder || typeof raw.shelfOrder !== 'object' || Array.isArray(raw.shelfOrder)) {
      return false
    }
    for (const value of Object.values(raw.shelfOrder as Record<string, unknown>)) {
      if (!Array.isArray(value)) return false
      if (value.some((id) => typeof id !== 'string' || !id)) return false
    }
  }

  for (const book of raw.books) {
    if (!book || typeof book !== 'object' || Array.isArray(book)) return false
    if (LEGACY_BOOK_KEYS.some((key) => key in book)) return false
    if (!isShelfId(book.category, customShelves)) return false
    if (!isBookState(book.state)) return false
    const state: BookState = book.state

    if (isQueueState(state)) {
      if (!Number.isInteger(book.queuePosition) || book.queuePosition < 1) {
        return false
      }
      queuePositions[state].push(book.queuePosition)
    } else if (book.queuePosition !== undefined) {
      return false
    }

    if (state === 'desk') {
      deskCount += 1
      if (deskCount > 1) return false
    }
    if (state === 'nightstand') {
      nightstandCount += 1
      if (nightstandCount > 1) return false
    }
  }

  for (const queueState of QUEUE_STATES) {
    const positions = queuePositions[queueState].slice().sort((a, b) => a - b)
    if (positions.some((pos, i) => pos !== i + 1)) return false
  }

  return true
}

export async function loadLibrary(): Promise<Library> {
  if (library) return library
  await ensureDataDir()

  let rawBytes: Buffer
  try {
    rawBytes = await fs.readFile(LIBRARY_FILE)
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      library = buildSeedLibrary()
      await writeLibrary(library)
      await writeSeedNotes()
      return library
    }
    throw err
  }

  const rawText = rawBytes.toString('utf-8')
  let parsed: any
  try {
    parsed = JSON.parse(rawText)
  } catch {
    // Uszkodzony plik: najpierw backup surowych bajtów, potem przerwij bez nadpisywania.
    await backupLibraryBeforeMigration(guessOldSchemaVersion(null, rawText))
    throw new Error('Invalid JSON in the library file.')
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    await backupLibraryBeforeMigration(guessOldSchemaVersion(parsed, rawText))
    throw new Error('Invalid library file format.')
  }

  if (isV3Library(parsed)) {
    const shelves = Array.isArray(parsed.shelves) ? normalizeShelves(parsed.shelves) : undefined
    const shelfOrder = parsed.shelfOrder ? normalizeShelfOrder(parsed.shelfOrder) : {}
    const archive = Array.isArray(parsed.archive) ? normalizeArchive(parsed.archive) : []
    library = {
      schemaVersion: 3,
      books: parsed.books,
      ...(shelves !== undefined ? { shelves } : {}),
      ...(Object.keys(shelfOrder).length > 0 ? { shelfOrder } : {}),
      ...(archive.length > 0 ? { archive } : {}),
    }
    return library
  }

  if (!Array.isArray(parsed.books)) {
    await backupLibraryBeforeMigration(guessOldSchemaVersion(parsed, rawText))
    throw new Error('No books list in the library file.')
  }

  const oldSchemaVersion = guessOldSchemaVersion(parsed, rawText)
  // Błąd backupu przerywa migrację. Oryginał zostaje nietknięty.
  await backupLibraryBeforeMigration(oldSchemaVersion)
  const migrated = migrateLibraryToV3(parsed)
  library = migrated
  await writeLibrary(migrated)
  return library
}

export async function saveLibrary(lib: Library): Promise<void> {
  library = lib
  await writeLibrary(lib)
}

export function notesPath(bookId: string): string {
  // Sanityzacja nazwy pliku.
  const safe = bookId.replace(/[^a-zA-Z0-9_-]/g, '_')
  return path.join(NOTES_DIR, `${safe}.md`)
}

export async function readNotes(bookId: string): Promise<string> {
  await ensureDataDir()
  try {
    return await fs.readFile(notesPath(bookId), 'utf-8')
  } catch {
    return ''
  }
}

export async function writeNotes(bookId: string, markdown: string): Promise<void> {
  await ensureDataDir()
  await fs.writeFile(notesPath(bookId), markdown, 'utf-8')
}

export async function deleteNotes(bookId: string): Promise<void> {
  try {
    await fs.unlink(notesPath(bookId))
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err
  }
}
