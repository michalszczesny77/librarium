// Wspólne typy domenowe używane zarówno przez backend (server/) jak i frontend (src/).

export type DefaultShelfId = 'biznes' | 'rozwoj' | 'nauka' | 'fikcja' | 'finanse' | 'inne'

/** Id półki: sześć domyślnych albo półka dodana przez użytkownika. */
export type ShelfId = string

/** Każda książka (także wishlist) ma jedną z półek tematycznych (domyślną lub własną). */
export type Category = ShelfId

export type BookState =
  | 'desk'
  | 'nightstand'
  | 'queue_desk'
  | 'queue_night'
  | 'read'
  | 'dnf'
  | 'wishlist'

export interface ShelfMeta {
  id: ShelfId
  label: string
  description: string
}

export interface Book {
  id: string
  title: string
  author: string
  coverUrl?: string
  description?: string
  category: Category
  state: BookState
  /** Tylko dla queue_desk / queue_night; ciągłe 1..n osobno w każdej kolejce. */
  queuePosition?: number
  /** Techniczne, opcjonalne (kolor grzbietu 3D); nie jest polem formularza. */
  spineColor?: string
  createdAt: string
  updatedAt: string
}

export interface ArchivedBook {
  book: Book
  archivedAt: string
}

export interface Library {
  schemaVersion: 3
  books: Book[]
  /**
   * Pełna lista półek użytkownika (także edytowane/usunięte domyślne).
   * Brak pola = domyślne 6 półek (SHELVES); [] = brak półek (wszystko w „Bez półki”).
   */
  shelves?: ShelfMeta[]
  /** Ręczna kolejność książek na półce: shelfId -> lista identyfikatorów. */
  shelfOrder?: Record<string, string[]>
  /** Usunięte książki (miękkie usunięcie); można je przywrócić z archiwum. */
  archive?: ArchivedBook[]
}

export interface LibraryResponse {
  books: Book[]
  shelves: ShelfMeta[]
  shelfOrder?: Record<string, string[]>
  archive?: ArchivedBook[]
}

export interface LookupResult {
  title: string
  author: string
  coverUrl?: string
  coverDataUrl?: string
  pageCount?: number
  description?: string
  isbn?: string
  source?: string
  tags?: string[]
}

export interface NoteAttachment {
  id: string
  url: string
  kind: 'image' | 'pdf'
  name?: string
  createdAt?: string
}

/** @deprecated Używaj NoteAttachment (kontrakt v3.1). */
export type NoteImage = NoteAttachment

export interface MarkdownExportResponse {
  ok: boolean
  targetDir: string
  indexFile: string
  booksWritten: number
  files: string[]
}

export const SHELVES: ShelfMeta[] = [
  {
    id: 'biznes',
    label: 'Business & Startups',
    description:
      'Starting, validating, and scaling a company, plus stories of the people who built it.',
  },
  {
    id: 'rozwoj',
    label: 'Growth & Psychology',
    description: 'Habits, focus, psychology, relationships, and reflecting on life.',
  },
  {
    id: 'nauka',
    label: 'Science & Technology',
    description:
      'Physics, math, popular science, and engineering in practice.',
  },
  {
    id: 'fikcja',
    label: 'Fiction & Relaxation',
    description: 'Novels, thrillers, humor, and light reads for the evening.',
  },
  {
    id: 'finanse',
    label: 'Finance',
    description: 'Money, investing, financial independence.',
  },
  {
    id: 'inne',
    label: 'Other',
    description:
      'Guides, languages, health, and books that do not fit a single shelf.',
  },
]

export const SHELF_IDS: DefaultShelfId[] = SHELVES.map((s) => s.id as DefaultShelfId)

/** Wirtualna półka na końcu listy: książki bez przypisanej półki (np. po usunięciu półki). */
export const UNASSIGNED_SHELF_ID = 'unassigned'
export const UNASSIGNED_SHELF: ShelfMeta = {
  id: UNASSIGNED_SHELF_ID,
  label: 'Unassigned',
  description: '',
}

export function isDefaultShelfId(value: unknown): value is DefaultShelfId {
  return typeof value === 'string' && (SHELF_IDS as string[]).includes(value)
}

export const MAX_SHELF_LABEL_LENGTH = 60

/** Normalizuje nazwę półki: zwykły tekst, bez znaków kontrolnych, max 60 znaków. */
export function sanitizeShelfLabel(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SHELF_LABEL_LENGTH)
    .trim()
}

/** Bezpieczny identyfikator półki z nazwy (bez polskich znaków, małe litery, myślniki). */
export function shelfSlugFromLabel(label: string): string {
  const slug = label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '')
  return slug || 'polka'
}

export function makeShelfId(label: string, existingIds: Iterable<string>): string {
  const existing = new Set<string>(existingIds)
  const base = shelfSlugFromLabel(label)
  if (!existing.has(base)) return base
  let n = 2
  while (existing.has(`${base}-${n}`)) n += 1
  return `${base}-${n}`
}

/** Sanityzuje pełną listę półek (zwraca tylko poprawne, unikalne wpisy). */
export function normalizeShelves(raw: unknown): ShelfMeta[] {
  if (!Array.isArray(raw)) return []
  const out: ShelfMeta[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const source = item as Record<string, unknown>
    if (typeof source.id !== 'string') continue
    const id = source.id.trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) continue
    if (id === UNASSIGNED_SHELF_ID || seen.has(id)) continue
    const label = sanitizeShelfLabel(source.label)
    if (!label) continue
    const description =
      typeof source.description === 'string'
        ? source.description
            .replace(/[\u0000-\u001f\u007f]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 240)
        : ''
    seen.add(id)
    out.push({ id, label, description })
  }
  return out
}

/** @deprecated Użyj normalizeShelves (pełna lista półek). */
export function normalizeCustomShelves(raw: unknown): ShelfMeta[] {
  return normalizeShelves(raw)
}

/**
 * Pełna lista półek: brak pola (undefined/null) = domyślne 6 półek;
 * tablica = zapisana lista użytkownika (może być pusta, jeśli usunięto wszystkie).
 */
export function resolveShelves(shelves?: readonly ShelfMeta[] | null): ShelfMeta[] {
  if (shelves === undefined || shelves === null) return SHELVES
  return normalizeShelves(shelves)
}

export function isKnownShelfId(
  value: unknown,
  shelves?: readonly ShelfMeta[] | null,
): value is ShelfId {
  if (typeof value !== 'string' || !value) return false
  if (value === UNASSIGNED_SHELF_ID) return true
  return resolveShelves(shelves).some((shelf) => shelf.id === value)
}

/** Domyślna półka dla nowej książki: rozwoj (jeśli istnieje), pierwsza dostępna albo unassigned. */
export function defaultShelfIdFor(shelves?: readonly ShelfMeta[] | null): ShelfId {
  const list = resolveShelves(shelves)
  if (list.some((shelf) => shelf.id === 'rozwoj')) return 'rozwoj'
  return list[0]?.id ?? UNASSIGNED_SHELF_ID
}

const ARCHIVE_BOOK_STATES: string[] = [
  'desk',
  'nightstand',
  'queue_desk',
  'queue_night',
  'read',
  'dnf',
  'wishlist',
]

/** Sanityzuje archiwum usuniętych książek (zachowuje pełne obiekty książek). */
export function normalizeArchive(raw: unknown): ArchivedBook[] {
  if (!Array.isArray(raw)) return []
  const out: ArchivedBook[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>
    const rawBook = entry.book
    if (!rawBook || typeof rawBook !== 'object' || Array.isArray(rawBook)) continue
    const source = rawBook as Record<string, unknown>
    if (typeof source.id !== 'string' || !source.id.trim()) continue
    if (seen.has(source.id)) continue
    if (typeof source.title !== 'string' || typeof source.author !== 'string') continue
    if (typeof source.state !== 'string' || !ARCHIVE_BOOK_STATES.includes(source.state)) continue
    if (typeof source.category !== 'string') continue
    const book = { ...(source as unknown as Book) }
    delete book.queuePosition
    const archivedAt =
      typeof entry.archivedAt === 'string' && entry.archivedAt
        ? entry.archivedAt
        : new Date().toISOString()
    seen.add(source.id)
    out.push({ book, archivedAt })
    if (out.length >= 500) break
  }
  return out
}

export function normalizeShelfOrder(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [shelfId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!shelfId || !Array.isArray(value)) continue
    const ids: string[] = []
    const seen = new Set<string>()
    for (const entry of value) {
      if (typeof entry !== 'string' || !entry || seen.has(entry)) continue
      seen.add(entry)
      ids.push(entry)
      if (ids.length >= 2000) break
    }
    if (ids.length > 0) out[shelfId] = ids
  }
  return out
}

export const STATE_LABELS: Record<
  Exclude<BookState, 'queue_desk' | 'queue_night'>,
  string
> = {
  desk: 'Desk',
  nightstand: 'Nightstand',
  read: 'Read',
  dnf: 'Did Not Finish',
  wishlist: 'Wishlist',
}

export function bookLabel(book: Pick<Book, 'state' | 'queuePosition'>): string {
  if (book.state === 'queue_desk') {
    return typeof book.queuePosition === 'number'
      ? `Queue · Desk #${book.queuePosition}`
      : 'Queue · Desk'
  }
  if (book.state === 'queue_night') {
    return typeof book.queuePosition === 'number'
      ? `Queue · Nightstand #${book.queuePosition}`
      : 'Queue · Nightstand'
  }
  return STATE_LABELS[book.state]
}

export function categoryLabel(category: Category, shelves?: readonly ShelfMeta[] | null): string {
  if (category === UNASSIGNED_SHELF_ID) return UNASSIGNED_SHELF.label
  const list = resolveShelves(shelves)
  return list.find((s) => s.id === category)?.label ?? category
}
