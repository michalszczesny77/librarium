import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Book, BookState, Library, MarkdownExportResponse } from '../shared/types.js'
import { bookLabel, categoryLabel, SHELVES } from '../shared/types.js'
import { readNotes } from './store.js'

/** Optional target directory for Markdown export (disabled unless configured). */
export function markdownExportDir(): string | null {
  const raw = (process.env.MARKDOWN_EXPORT_DIR || process.env.BRAIN_BOOKS_DIR || '').trim()
  return raw ? path.resolve(raw) : null
}

const POLISH_CHARS: Record<string, string> = {
  ą: 'a',
  ć: 'c',
  ę: 'e',
  ł: 'l',
  ń: 'n',
  ó: 'o',
  ś: 's',
  ź: 'z',
  ż: 'z',
  Ą: 'a',
  Ć: 'c',
  Ę: 'e',
  Ł: 'l',
  Ń: 'n',
  Ó: 'o',
  Ś: 's',
  Ź: 'z',
  Ż: 'z',
}

/** Turn a title into a safe slug: lowercase, hyphens, no diacritics. */
export function slugify(input: string): string {
  return input
    .replace(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g, (ch) => POLISH_CHARS[ch] ?? ch)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function buildSlugMap(books: Book[]): Map<string, string> {
  const used = new Map<string, number>()
  const slugs = new Map<string, string>()
  for (const book of books) {
    const base = slugify(book.title) || slugify(book.id) || 'book'
    let slug = base
    if (used.has(base)) {
      const n = (used.get(base) ?? 1) + 1
      used.set(base, n)
      slug = `${base}-${n}`
      while (used.has(slug)) {
        const next = (used.get(base) ?? n) + 1
        used.set(base, next)
        slug = `${base}-${next}`
      }
    }
    used.set(slug, 1)
    used.set(base, Math.max(used.get(base) ?? 1, 1))
    slugs.set(book.id, slug)
  }
  return slugs
}

function yamlStr(value: string): string {
  return JSON.stringify(value)
}

function yamlList(key: string, items: string[]): string[] {
  if (items.length === 0) return [`${key}: []`]
  return [`${key}:`, ...items.map((item) => `  - ${yamlStr(item)}`)]
}

function dateOnly(iso: string): string {
  const d = iso ? new Date(iso) : new Date()
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10)
  return d.toISOString().slice(0, 10)
}

interface RenderContext {
  book: Book
  notes: string
  nowDate: string
}

function renderBookNote(ctx: RenderContext): string {
  const { book, nowDate } = ctx

  const fm: string[] = [
    '---',
    `title: ${yamlStr(book.title)}`,
    'type: book',
    `summary: ${yamlStr(book.description ?? '')}`,
    `author: ${yamlStr(book.author)}`,
    `shelf: ${book.category}`,
    `shelf_label: ${yamlStr(categoryLabel(book.category))}`,
    `state: ${book.state}`,
    `state_label: ${yamlStr(bookLabel(book))}`,
    ...((book.state === 'queue_desk' || book.state === 'queue_night') &&
    book.queuePosition !== undefined
      ? [`queue_position: ${book.queuePosition}`]
      : []),
    `book_id: ${book.id}`,
    ...(book.spineColor ? [`spine_color: ${yamlStr(book.spineColor)}`] : []),
    `created: ${dateOnly(book.createdAt)}`,
    `updated: ${nowDate}`,
    ...yamlList('sources', [
      `Librarium: data/library.json#${book.id}`,
      `Notes: data/notes/${book.id}.md`,
      ...(book.coverUrl ? [`Cover: ${book.coverUrl}`] : []),
    ]),
    '---',
  ]

  const body: string[] = [
    '',
    `# ${book.title}`,
    '',
    `**Author:** ${book.author} · **Shelf:** ${categoryLabel(book.category)} · **Status:** ${bookLabel(book)}`,
    '',
  ]
  if (book.description) body.push(`> ${book.description}`, '')
  body.push('## Notes', ctx.notes.trim() ? ctx.notes.trim() : '_No notes._', '')
  return [...fm, ...body].join('\n')
}

interface IndexContext {
  library: Library
  slugs: Map<string, string>
  nowDate: string
}

function renderIndex(ctx: IndexContext): string {
  const { library, slugs, nowDate } = ctx
  const books = library.books
  const createdDates = books.map((b) => dateOnly(b.createdAt)).sort()
  const created = createdDates[0] ?? nowDate
  const owned = books.filter((b) => b.state !== 'wishlist').length
  const toBuy = books.filter((b) => b.state === 'wishlist').length

  const fm: string[] = [
    '---',
    `title: ${yamlStr('Library Index')}`,
    'type: index',
    `summary: ${yamlStr(`Library index generated from Librarium: ${books.length} titles (${owned} owned + ${toBuy} wishlist).`)}`,
    ...yamlList('tags', ['books', 'library', 'index']),
    'status: active',
    `created: ${created}`,
    `updated: ${nowDate}`,
    ...yamlList('sources', ['Librarium: data/library.json', 'Notes: data/notes/*.md']),
    ...yamlList('shelves', [...SHELVES.map((s) => `${s.id}: ${s.label}`)]),
    '---',
  ]

  const body: string[] = [
    '',
    '# Library Index',
    '',
    `Generated from Librarium. Books: **${books.length}** (owned: ${owned}, wishlist: ${toBuy}).`,
    '',
  ]

  const stateOrder: Record<BookState, number> = {
    desk: 0,
    nightstand: 1,
    queue_desk: 2,
    queue_night: 3,
    read: 4,
    dnf: 5,
    wishlist: 6,
  }
  for (const shelf of SHELVES) {
    const shelfBooks = books.filter(
      (b) => b.category === shelf.id && b.state !== 'wishlist',
    )
    shelfBooks.sort((a, b) => {
      const stateDiff = stateOrder[a.state] - stateOrder[b.state]
      if (stateDiff !== 0) return stateDiff
      if (
        (a.state === 'queue_desk' && b.state === 'queue_desk') ||
        (a.state === 'queue_night' && b.state === 'queue_night')
      ) {
        return (a.queuePosition ?? 0) - (b.queuePosition ?? 0)
      }
      return 0
    })
    body.push(`## ${shelf.label} (${shelf.id}) - ${shelfBooks.length}`, '')
    if (shelfBooks.length === 0) {
      body.push('_No books._', '')
      continue
    }
    for (const b of shelfBooks) {
      const slug = slugs.get(b.id) ?? b.id
      body.push(`- [[${slug}]] · **${b.title}** · ${b.author} · ${bookLabel(b)}`)
    }
    body.push('')
  }

  const wishlistBooks = books.filter((b) => b.state === 'wishlist')
  body.push(`## Wishlist - ${wishlistBooks.length}`, '')
  if (wishlistBooks.length === 0) {
    body.push('_No books._', '')
  } else {
    for (const shelf of SHELVES) {
      const categoryBooks = wishlistBooks.filter((b) => b.category === shelf.id)
      if (categoryBooks.length === 0) continue
      body.push(`### ${categoryLabel(shelf.id)} (${categoryBooks.length})`, '')
      for (const b of categoryBooks) {
        const slug = slugs.get(b.id) ?? b.id
        body.push(`- [[${slug}]] · **${b.title}** · ${b.author} · ${bookLabel(b)}`)
      }
      body.push('')
    }
  }

  return [...fm, ...body].join('\n')
}

/**
 * Write book notes and an index to a local Markdown directory.
 * Disabled unless MARKDOWN_EXPORT_DIR (or legacy alias BRAIN_BOOKS_DIR) is set.
 * Does not run git commands; committing and pushing are left to the user.
 */
export async function exportLibraryToMarkdown(
  library: Library,
): Promise<MarkdownExportResponse> {
  const configuredDir = markdownExportDir()
  if (!configuredDir) {
    throw new MarkdownExportNotConfiguredError(
      'Markdown export is not configured. Set MARKDOWN_EXPORT_DIR and restart the server.',
    )
  }
  const targetDir = path.resolve(configuredDir)
  await fs.mkdir(targetDir, { recursive: true })

  const slugs = buildSlugMap(library.books)
  const nowDate = new Date().toISOString().slice(0, 10)

  const files: string[] = []
  for (const book of library.books) {
    const slug = slugs.get(book.id)!
    const notes = await readNotes(book.id)
    const content = renderBookNote({ book, notes, nowDate })
    const fileName = `${slug}.md`
    await fs.writeFile(path.join(targetDir, fileName), content, 'utf-8')
    files.push(fileName)
  }

  const indexContent = renderIndex({ library, slugs, nowDate })
  await fs.writeFile(path.join(targetDir, '_index.md'), indexContent, 'utf-8')

  return {
    ok: true,
    targetDir,
    indexFile: path.join(targetDir, '_index.md'),
    booksWritten: library.books.length,
    files: ['_index.md', ...files],
  }
}

export class MarkdownExportNotConfiguredError extends Error {
  status = 503
  code = 'MARKDOWN_EXPORT_NOT_CONFIGURED'
}
