import type { Book, BookState } from '../../shared/types.js'

export type ShelfQueueState = 'queue_desk' | 'queue_night'

// Kolejnosc w rzedzie polki bez recznej listy shelfOrder:
// pinned (Biurko, Szafka nocna), kolejki wg queuePosition, Przeczytane, Nie czytam.
export const STATE_ORDER: Record<BookState, number> = {
  desk: 0,
  nightstand: 1,
  queue_desk: 2,
  queue_night: 3,
  dnf: 4,
  read: 5,
  wishlist: 6,
}

export function isQueueBookState(state: BookState): state is ShelfQueueState {
  return state === 'queue_desk' || state === 'queue_night'
}

/** Dotychczasowe sortowanie polki (bez recznej listy shelfOrder). */
export function baseSortShelfBooks(books: readonly Book[]): Book[] {
  return books
    .map((book, index) => ({ book, index }))
    .sort((a, b) => {
      const orderA = STATE_ORDER[a.book.state] ?? 99
      const orderB = STATE_ORDER[b.book.state] ?? 99
      if (orderA !== orderB) return orderA - orderB
      if (isQueueBookState(a.book.state) && a.book.state === b.book.state) {
        const posA = a.book.queuePosition ?? Number.MAX_SAFE_INTEGER
        const posB = b.book.queuePosition ?? Number.MAX_SAFE_INTEGER
        if (posA !== posB) return posA - posB
      }
      return a.index - b.index
    })
    .map((entry) => entry.book)
}

/**
 * Sortowanie ksiazek na polce. Gdy istnieje reczna lista shelfOrder, ksiazki z listy
 * ida najpierw w jej kolejnosci, a pozostale na koncu wg dotychczasowego sortowania.
 * Funkcja czysta, wspolna dla renderu i logiki drag and drop.
 */
export function sortShelfBooks(
  books: readonly Book[],
  order?: readonly string[] | null,
): Book[] {
  let sorted: Book[]
  if (!order || order.length === 0) {
    sorted = baseSortShelfBooks(books)
  } else {
    const byId = new Map(books.map((book) => [book.id, book]))
    const ordered: Book[] = []
    const used = new Set<string>()
    for (const id of order) {
      if (used.has(id)) continue
      const book = byId.get(id)
      if (!book) continue
      ordered.push(book)
      used.add(id)
    }
    const rest = baseSortShelfBooks(books.filter((book) => !used.has(book.id)))
    sorted = [...ordered, ...rest]
  }
  // Pinowane (Desk/Nightstand) zawsze na poczatku, przeczytane zawsze na prawo,
  // niezaleznie od recznej kolejnosci.
  const pinned: Book[] = []
  const middle: Book[] = []
  const read: Book[] = []
  for (const book of sorted) {
    if (book.state === 'desk' || book.state === 'nightstand') pinned.push(book)
    else if (book.state === 'read') read.push(book)
    else middle.push(book)
  }
  return [...pinned, ...middle, ...read]
}

/** Pelna lista id posiadanych ksiazek na polce w aktualnej kolejnosci (bez wishlist). */
export function shelfBookIds(
  books: readonly Book[],
  shelfId: string,
  order?: readonly string[] | null,
): string[] {
  return sortShelfBooks(
    books.filter((book) => book.category === shelfId && book.state !== 'wishlist'),
    order,
  ).map((book) => book.id)
}

export function sameBookOrder(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false
  }
  return true
}

/**
 * Wstawia ksiazke do listy na indeksie liczonym w aktualnej pelnej liscie
 * (przed usunieciem, 0..ids.length). Indeks 0 to poczatek, ids.length to koniec.
 */
export function moveBookToIndex(
  ids: readonly string[],
  bookId: string,
  targetIndex: number,
): string[] {
  const from = ids.indexOf(bookId)
  if (from === -1) return [...ids]
  const rest = ids.filter((id) => id !== bookId)
  const rawTarget = Number.isFinite(targetIndex) ? Math.trunc(targetIndex) : ids.length
  let insertAt = Math.max(0, Math.min(rawTarget, ids.length))
  if (from < insertAt) insertAt -= 1
  insertAt = Math.max(0, Math.min(insertAt, rest.length))
  rest.splice(insertAt, 0, bookId)
  return rest
}

/** Wstawia ksiazke (spoza listy) na indeksie 0..ids.length. */
export function insertBookAtIndex(
  ids: readonly string[],
  bookId: string,
  targetIndex: number,
): string[] {
  const without = ids.filter((id) => id !== bookId)
  const rawTarget = Number.isFinite(targetIndex) ? Math.trunc(targetIndex) : without.length
  const insertAt = Math.max(0, Math.min(rawTarget, without.length))
  const result = without.slice()
  result.splice(insertAt, 0, bookId)
  return result
}

/** Przeniesienie miedzy polkami: lista zrodlowa bez ksiazki + lista docelowa z ksiazka. */
export function moveBookAcrossShelves(
  sourceIds: readonly string[],
  targetIds: readonly string[],
  bookId: string,
  targetIndex: number,
): { sourceIds: string[]; targetIds: string[] } {
  return {
    sourceIds: sourceIds.filter((id) => id !== bookId),
    targetIds: insertBookAtIndex(targetIds, bookId, targetIndex),
  }
}

export interface ShelfDropRequest {
  bookId: string
  sourceShelf: string
  targetShelf: string
  /** Indeks wstawienia liczony w aktualnej pelnej liscie kart polki docelowej. */
  targetIndex: number
}
