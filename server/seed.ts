import type { Book, BookState, Category, Library } from '../shared/types.js'
import { bookLabel, categoryLabel } from '../shared/types.js'

/**
 * Clean demo library used on first launch when data/library.json does not exist.
 * All titles, statuses, shelves, and notes are neutral sample data.
 */
const DEMO_BOOKS: Book[] = [
  {
    id: 'bk_ddia',
    title: 'Designing Data-Intensive Applications',
    author: 'Martin Kleppmann',
    coverUrl: '/covers/bk_ddia.svg',
    description:
      'A practical tour of reliability, scalability, and maintainability in modern data systems.',
    category: 'nauka',
    state: 'desk',
    spineColor: '#2f4a63',
    createdAt: '2026-01-01T09:00:00.000Z',
    updatedAt: '2026-01-06T09:00:00.000Z',
  },
  {
    id: 'bk_pragprog',
    title: 'The Pragmatic Programmer',
    author: 'Andrew Hunt, David Thomas',
    coverUrl: '/covers/bk_pragprog.svg',
    description:
      'Timeless habits and patterns for writing software that stays understandable and easy to change.',
    category: 'nauka',
    state: 'queue_desk',
    queuePosition: 1,
    spineColor: '#8b3a2f',
    createdAt: '2026-01-01T09:00:00.000Z',
    updatedAt: '2026-01-06T09:00:00.000Z',
  },
  {
    id: 'bk_deepwork',
    title: 'Deep Work',
    author: 'Cal Newport',
    coverUrl: '/covers/bk_deepwork.svg',
    description:
      'Rules and routines for focused, distraction-free work in a noisy world.',
    category: 'rozwoj',
    state: 'wishlist',
    spineColor: '#3f6b57',
    createdAt: '2026-01-01T09:00:00.000Z',
    updatedAt: '2026-01-06T09:00:00.000Z',
  },
  {
    id: 'bk_sapiens',
    title: 'Sapiens',
    author: 'Yuval Noah Harari',
    coverUrl: '/covers/bk_sapiens.svg',
    description:
      'A wide-angle history of how imaginative stories shaped human societies.',
    category: 'nauka',
    state: 'read',
    spineColor: '#9a6b2f',
    createdAt: '2026-01-01T09:00:00.000Z',
    updatedAt: '2026-01-06T09:00:00.000Z',
  },
  {
    id: 'bk_dune',
    title: 'Dune',
    author: 'Frank Herbert',
    coverUrl: '/covers/bk_dune.svg',
    description:
      'A classic science fiction novel about power, ecology, and survival on a desert planet.',
    category: 'fikcja',
    state: 'nightstand',
    spineColor: '#b3542e',
    createdAt: '2026-01-01T09:00:00.000Z',
    updatedAt: '2026-01-06T09:00:00.000Z',
  },
  {
    id: 'bk_meditations',
    title: 'Meditations',
    author: 'Marcus Aurelius',
    coverUrl: '/covers/bk_meditations.svg',
    description:
      'Personal reflections on discipline, perspective, and living with intention.',
    category: 'rozwoj',
    state: 'queue_night',
    queuePosition: 1,
    spineColor: '#5b4b7a',
    createdAt: '2026-01-01T09:00:00.000Z',
    updatedAt: '2026-01-06T09:00:00.000Z',
  },
]

const CATEGORY_SORT_ORDER: Record<Category, number> = {
  biznes: 0,
  rozwoj: 1,
  nauka: 2,
  fikcja: 3,
  finanse: 4,
  inne: 5,
}

const STATE_SORT_ORDER: Record<BookState, number> = {
  desk: 0,
  nightstand: 1,
  queue_desk: 2,
  queue_night: 3,
  read: 4,
  dnf: 5,
  wishlist: 6,
}

function buildBooks(): Book[] {
  return DEMO_BOOKS.map((book) => ({ ...book })).sort((a, b) => {
    const ca = CATEGORY_SORT_ORDER[a.category] ?? 99
    const cb = CATEGORY_SORT_ORDER[b.category] ?? 99
    if (ca !== cb) return ca - cb
    const sa = STATE_SORT_ORDER[a.state] ?? 99
    const sb = STATE_SORT_ORDER[b.state] ?? 99
    if (sa !== sb) return sa - sb
    if (
      (a.state === 'queue_desk' && b.state === 'queue_desk') ||
      (a.state === 'queue_night' && b.state === 'queue_night')
    ) {
      return (a.queuePosition ?? 0) - (b.queuePosition ?? 0)
    }
    return 0
  })
}

const SEED_BOOKS = buildBooks()

export function buildSeedLibrary(): Library {
  return {
    schemaVersion: 3,
    books: SEED_BOOKS.map((book) => ({ ...book })),
  }
}

const DEMO_NOTES: Record<string, string> = {
  bk_ddia: [
    'Designing Data-Intensive Applications',
    'Author: Martin Kleppmann. Shelf: Science & Technology. Status: Desk.',
    '',
    'Reading notes:',
    '- Reliability, scalability, and maintainability are the three pillars.',
    '- Revisit replication and partitioning trade-offs before the next project.',
    '- Keep a short summary of each chapter as I go.',
  ].join('\n'),
  bk_pragprog: [
    'The Pragmatic Programmer',
    'Author: Andrew Hunt, David Thomas. Shelf: Science & Technology. Status: Queue - Desk #1.',
    '',
    'Queued for the desk queue.',
    'Topics to revisit: DRY, orthogonality, tracer bullets, and refactoring.',
  ].join('\n'),
  bk_deepwork: [
    'Deep Work',
    'Author: Cal Newport. Shelf: Growth & Psychology. Status: Wishlist.',
    '',
    'On the wishlist for a focused reading block.',
  ].join('\n'),
  bk_sapiens: [
    'Sapiens',
    'Author: Yuval Noah Harari. Shelf: Science & Technology. Status: Read.',
    '',
    'Finished.',
    'Favorite idea: shared fictions make large-scale cooperation possible.',
  ].join('\n'),
  bk_dune: [
    'Dune',
    'Author: Frank Herbert. Shelf: Fiction & Relaxation. Status: Nightstand.',
    '',
    'Reading notes:',
    '- The desert ecology and political world-building are excellent.',
    '- Keep track of the factions and their motives.',
  ].join('\n'),
  bk_meditations: [
    'Meditations',
    'Author: Marcus Aurelius. Shelf: Growth & Psychology. Status: Queue - Nightstand #1.',
    '',
    'Queued for evening reading.',
    'Highlight passages about focus and perspective.',
  ].join('\n'),
}

function seedNoteFor(book: Book): string {
  const lines = [
    book.title,
    `Author: ${book.author}. Shelf: ${categoryLabel(book.category)}. Status: ${bookLabel(book)}.`,
  ]
  if (book.description) lines.push('', book.description)
  lines.push('', 'Notes:')
  return lines.join('\n')
}

/** Starter plain-text notes for the demo books (key = book id). */
export const SEED_NOTES: Record<string, string> = Object.fromEntries(
  SEED_BOOKS.map((book) => [book.id, DEMO_NOTES[book.id] ?? seedNoteFor(book)]),
)
