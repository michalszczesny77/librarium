import http from 'node:http'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type {
  Book,
  BookState,
  Category,
  Library,
  LibraryResponse,
  NoteAttachment,
  ShelfId,
  ShelfMeta,
} from '../shared/types.js'
import {
  UNASSIGNED_SHELF_ID,
  defaultShelfIdFor,
  isKnownShelfId,
  makeShelfId,
  resolveShelves,
  sanitizeShelfLabel,
} from '../shared/types.js'
import {
  deleteNotes,
  loadLibrary,
  NOTE_ATTACHMENTS_DIR,
  NOTE_IMAGES_DIR,
  readNotes,
  saveLibrary,
  writeNotes,
} from './store.js'
import {
  CoverError,
  coverMime,
  decodeCoverDataUrl,
  decodeNoteAttachmentDataUrl,
  deleteCoverFile,
  readCoverHistory,
  resolveCoverPath,
  saveCoverFile,
  writeCoverHistory,
} from './covers.js'
import { lookupBook } from './openlibrary.js'
import { lookupFromUrl, LookupError } from './bookLookup.js'
import {
  exportLibraryToMarkdown,
  MarkdownExportNotConfiguredError,
} from './markdownExport.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DIST_DIR = path.resolve(__dirname, '..', 'dist')
const DIST_INDEX = path.join(DIST_DIR, 'index.html')
const PORT = Number(process.env.PORT || 3001)

// Body musi pomieścić data URL załącznika PDF: 20 MB po zdekodowaniu ≈ 26,7 MB base64 + JSON.
const MAX_BODY_BYTES = 32 * 1024 * 1024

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

// ---------- pomocnicze ----------

interface Ctx {
  req: http.IncomingMessage
  res: http.ServerResponse
  body: any
  params: Record<string, string>
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const payload = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  })
  res.end(payload)
}

interface HttpError extends Error {
  status: number
  code?: string
  slot?: 'desk' | 'nightstand'
  holder?: { id: string; title: string }
}

function httpError(status: number, message: string): HttpError {
  const err = new Error(message) as HttpError
  err.status = status
  return err
}

function readBody(req: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false

    const fail = (status: number, message: string) => {
      if (settled) return
      settled = true
      reject(httpError(status, message))
    }

    req.on('data', (chunk: Buffer) => {
      if (settled) return
      size += chunk.length
      if (size > maxBytes) {
        // Nie niszczymy gniazda od razu. Klient najpierw dostaje czytelne 413.
        fail(
          413,
          `Request is too large. Maximum size is ${Math.round(maxBytes / (1024 * 1024))} MB.`,
        )
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      const raw = Buffer.concat(chunks).toString('utf-8')
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(httpError(400, 'Invalid JSON.'))
      }
    })
    req.on('error', (err) => {
      if (settled) return
      settled = true
      reject(err)
    })
  })
}

function libraryResponse(lib: Library): LibraryResponse {
  return {
    books: lib.books,
    shelves: resolveShelves(lib.shelves),
    ...(lib.shelfOrder && Object.keys(lib.shelfOrder).length > 0
      ? { shelfOrder: lib.shelfOrder }
      : {}),
    ...(lib.archive && lib.archive.length > 0 ? { archive: lib.archive } : {}),
  }
}

function newId(prefix: string): string {
  return `${prefix}_${randomUUID().slice(0, 8)}`
}

function touch(book: Book): Book {
  return { ...book, updatedAt: new Date().toISOString() }
}

function isBookState(value: unknown): value is BookState {
  return typeof value === 'string' && (BOOK_STATES as string[]).includes(value)
}

function isQueueState(value: unknown): value is QueueState {
  return value === 'queue_desk' || value === 'queue_night'
}

function isShelfId(value: unknown, lib?: Library): value is ShelfId {
  return isKnownShelfId(value, lib?.shelves)
}

function slotError(
  slot: 'desk' | 'nightstand',
  holder: { id: string; title: string },
): HttpError {
  const message =
    slot === 'desk'
      ? `“${holder.title}” is already on the desk. Change its status first.`
      : `“${holder.title}” is already on the nightstand. Change its status first.`
  const err = httpError(409, message)
  err.code = 'SLOT_TAKEN'
  err.slot = slot
  err.holder = { id: holder.id, title: holder.title }
  return err
}

// ---------- załączniki notatek (bezpieczne ścieżki) ----------

const SAFE_BOOK_ID_RE = /^[A-Za-z0-9_-]+$/
const NOTE_ATTACHMENT_FILENAME_RE = /^[A-Za-z0-9._-]+\.(?:jpg|jpeg|png|webp|gif|pdf)$/i

interface AttachmentSidecar {
  name?: string
  createdAt?: string
  kind?: 'image' | 'pdf'
}

function safeBookIdForPath(bookId: unknown): string | null {
  if (
    typeof bookId !== 'string' ||
    !bookId ||
    bookId.includes('..') ||
    !SAFE_BOOK_ID_RE.test(bookId)
  ) {
    return null
  }
  return bookId
}

function attachmentsDirFor(bookId: string): string | null {
  const safe = safeBookIdForPath(bookId)
  if (!safe) return null
  const dir = path.resolve(NOTE_ATTACHMENTS_DIR, safe)
  if (dir !== NOTE_ATTACHMENTS_DIR && !dir.startsWith(NOTE_ATTACHMENTS_DIR + path.sep)) {
    return null
  }
  return dir
}

function legacyNoteImagesDirFor(bookId: string): string | null {
  const safe = safeBookIdForPath(bookId)
  if (!safe) return null
  const dir = path.resolve(NOTE_IMAGES_DIR, safe)
  if (dir !== NOTE_IMAGES_DIR && !dir.startsWith(NOTE_IMAGES_DIR + path.sep)) {
    return null
  }
  return dir
}

function isSafeAttachmentFilename(filename: unknown): boolean {
  return (
    typeof filename === 'string' &&
    !filename.includes('..') &&
    NOTE_ATTACHMENT_FILENAME_RE.test(filename)
  )
}

function resolveAttachmentPath(bookId: string, filename: string): string | null {
  const dir = attachmentsDirFor(bookId)
  if (!dir || !isSafeAttachmentFilename(filename)) return null
  const resolved = path.resolve(dir, filename)
  if (!resolved.startsWith(dir + path.sep)) return null
  return resolved
}

function attachmentExt(filename: string): string {
  return path.extname(filename).slice(1).toLowerCase()
}

function attachmentKind(filename: string): 'image' | 'pdf' {
  return attachmentExt(filename) === 'pdf' ? 'pdf' : 'image'
}

function defaultAttachmentName(ext: string): string {
  const e = ext.toLowerCase()
  if (e === 'pdf') return 'Attachment.pdf'
  if (e === 'jpg' || e === 'jpeg') return 'Photo.jpg'
  if (e === 'png') return 'Photo.png'
  if (e === 'webp') return 'Photo.webp'
  if (e === 'gif') return 'Photo.gif'
  return 'Attachment'
}

function sanitizeAttachmentName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const base = (raw.split(/[\\/]/).pop() ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
  if (!base || base === '.' || base === '..') return undefined
  return base.slice(0, 200)
}

function sidecarPathFor(dir: string, stem: string): string | null {
  if (
    !stem ||
    stem.includes('..') ||
    !/^[A-Za-z0-9._-]+$/.test(stem)
  ) {
    return null
  }
  const resolved = path.resolve(dir, `${stem}.json`)
  if (!resolved.startsWith(dir + path.sep)) return null
  return resolved
}

async function readAttachmentSidecar(
  dir: string,
  stem: string,
): Promise<AttachmentSidecar> {
  const sidecarPath = sidecarPathFor(dir, stem)
  if (!sidecarPath) return {}
  try {
    const parsed = JSON.parse(await fs.readFile(sidecarPath, 'utf-8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return {
      name: sanitizeAttachmentName(parsed.name),
      createdAt:
        typeof parsed.createdAt === 'string' ? parsed.createdAt : undefined,
      kind:
        parsed.kind === 'image' || parsed.kind === 'pdf'
          ? parsed.kind
          : undefined,
    }
  } catch {
    return {}
  }
}

async function listNoteAttachments(bookId: string): Promise<NoteAttachment[]> {
  const dir = attachmentsDirFor(bookId)
  if (!dir) return []
  let names: string[]
  try {
    names = await fs.readdir(dir)
  } catch (err: any) {
    if (err?.code === 'ENOENT') return []
    throw err
  }
  names = names
    .filter((name) => isSafeAttachmentFilename(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const attachments: NoteAttachment[] = []
  for (const filename of names) {
    try {
      const stat = await fs.stat(path.join(dir, filename))
      if (!stat.isFile()) continue
      const stem = filename.replace(/\.[^.]+$/, '')
      const sidecar = await readAttachmentSidecar(dir, stem)
      const ext = attachmentExt(filename)
      const kind = attachmentKind(filename)
      const name =
        sidecar.name ?? defaultAttachmentName(ext)
      attachments.push({
        id: stem,
        url: `/api/note-attachments/${encodeURIComponent(bookId)}/${encodeURIComponent(filename)}`,
        kind: sidecar.kind ?? kind,
        name,
        createdAt: sidecar.createdAt ?? stat.mtime.toISOString(),
      })
    } catch {
      continue
    }
  }
  return attachments
}

async function removeDirIfEmpty(dir: string): Promise<void> {
  try {
    const entries = await fs.readdir(dir)
    if (entries.length === 0) await fs.rmdir(dir)
  } catch (err: any) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTEMPTY') throw err
  }
}

function attachmentMimeType(filename: string): string {
  if (attachmentExt(filename) === 'pdf') return 'application/pdf'
  return coverMime(filename)
}

function contentDispositionInline(name: string, filename: string): string {
  const ext = attachmentExt(filename)
  const fallback = defaultAttachmentName(ext)
  const ascii =
    name
      .normalize('NFKD')
      .replace(/[^\x20-\x7e]/g, '')
      .replace(/["\\\r\n]/g, '_')
      .trim() || fallback
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

// ---------- serwowanie frontendu (produkcja) ----------

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isFile()
  } catch {
    return false
  }
}

function staticCacheControl(pathname: string): string {
  if (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/sw.js' ||
    pathname === '/manifest.webmanifest'
  ) {
    return 'no-cache'
  }
  if (pathname.startsWith('/assets/')) return 'public, max-age=31536000, immutable'
  if (pathname.startsWith('/covers/')) return 'public, max-age=604800'
  return 'public, max-age=3600'
}

async function sendStaticFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  cachePath: string,
): Promise<void> {
  const data = await fs.readFile(filePath)
  const ext = path.extname(filePath).toLowerCase()
  res.writeHead(200, {
    'Content-Type': STATIC_MIME[ext] ?? 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': staticCacheControl(cachePath),
    'X-Content-Type-Options': 'nosniff',
  })
  if (req.method === 'HEAD') res.end()
  else res.end(data)
}

/**
 * Serwuje build z dist/ (jeśli istnieje dist/index.html).
 * Zwraca false, gdy build nie istnieje (dev: frontend obsługuje Vite na :5173).
 */
async function serveFrontend(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (!(await isFile(DIST_INDEX))) return false

  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    throw httpError(400, 'Invalid path.')
  }
  if (decoded.includes('\0')) throw httpError(400, 'Invalid path.')

  const rel = decoded.replace(/^\/+/, '')
  const candidate = path.resolve(DIST_DIR, rel || 'index.html')
  if (candidate !== DIST_DIR && !candidate.startsWith(DIST_DIR + path.sep)) {
    sendJson(res, 404, { error: 'Resource not found.' })
    return true
  }

  let stat: import('node:fs').Stats | null = null
  try {
    stat = await fs.stat(candidate)
  } catch {
    stat = null
  }
  if (stat?.isFile()) {
    await sendStaticFile(req, res, candidate, pathname === '/' ? '/index.html' : pathname)
    return true
  }

  // Brak pliku z rozszerzeniem zwraca 404 (nie serwujemy wtedy index.html).
  const lastSegment = rel.split('/').pop() ?? ''
  if (rel !== '' && lastSegment.includes('.')) {
    sendJson(res, 404, { error: 'File not found.' })
    return true
  }

  // SPA fallback dla tras frontendu.
  await sendStaticFile(req, res, DIST_INDEX, '/index.html')
  return true
}

// ---------- operacje ----------

/** Kolejna pozycja w kolejce: max(queuePosition w tej kolejce) + 1. */
function nextQueuePosition(
  lib: Library,
  queueState: QueueState,
  excludeId?: string,
): number {
  let max = 0
  for (const b of lib.books) {
    if (b.state !== queueState || b.id === excludeId) continue
    const pos = Number(b.queuePosition)
    if (Number.isFinite(pos) && pos > max) max = pos
  }
  return max + 1
}

/** Pakuje pozostałe książki kolejki do ciągłego 1..n (zachowując kolejność). */
function packQueue(lib: Library, queueState: QueueState, now: string): void {
  const books = lib.books
    .filter((b) => b.state === queueState)
    .sort((a, b) => {
      const pa = Number.isInteger(a.queuePosition)
        ? (a.queuePosition as number)
        : Number.MAX_SAFE_INTEGER
      const pb = Number.isInteger(b.queuePosition)
        ? (b.queuePosition as number)
        : Number.MAX_SAFE_INTEGER
      if (pa !== pb) return pa - pb
      return lib.books.indexOf(a) - lib.books.indexOf(b)
    })
  books.forEach((book, index) => {
    const position = index + 1
    if (book.queuePosition !== position) {
      book.queuePosition = position
      book.updatedAt = now
    }
  })
}

async function createBook(body: any, lib: Library): Promise<Book> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Invalid JSON.')
  }
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  const author = typeof body.author === 'string' ? body.author.trim() : ''
  if (!title) throw httpError(400, 'Enter a book title.')
  if (!author) throw httpError(400, 'Enter an author.')

  let state: BookState = 'queue_desk'
  if (body.state !== undefined) {
    if (!isBookState(body.state)) {
      throw httpError(400, 'Invalid book state.')
    }
    state = body.state
  }

  let category: Category
  if (body.category === undefined) {
    category = defaultShelfIdFor(lib.shelves)
  } else if (isShelfId(body.category, lib)) {
    category = body.category
  } else {
    throw httpError(400, 'Invalid category (shelf).')
  }

  if (state === 'desk') {
    const occupying = lib.books.find((b) => b.state === 'desk')
    if (occupying) throw slotError('desk', occupying)
  }
  if (state === 'nightstand') {
    const occupying = lib.books.find((b) => b.state === 'nightstand')
    if (occupying) throw slotError('nightstand', occupying)
  }

  const description =
    typeof body.description === 'string' && body.description.trim()
      ? body.description.trim()
      : undefined
  const coverUrl =
    typeof body.coverUrl === 'string' && body.coverUrl.trim()
      ? body.coverUrl.trim()
      : undefined

  const now = new Date().toISOString()
  const book: Book = {
    id: newId('bk'),
    title,
    author,
    ...(coverUrl ? { coverUrl } : {}),
    ...(description ? { description } : {}),
    category,
    state,
    ...(isQueueState(state)
      ? { queuePosition: nextQueuePosition(lib, state) }
      : {}),
    createdAt: now,
    updatedAt: now,
  }
  lib.books.push(book)
  await saveLibrary(lib)
  return book
}

async function patchBook(id: string, body: any, lib: Library): Promise<Book | null> {
  const book = lib.books.find((b) => b.id === id)
  if (!book) return null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Invalid JSON.')
  }

  const oldState = book.state

  let newState: BookState = book.state
  if ('state' in body) {
    if (!isBookState(body.state)) {
      throw httpError(400, 'Invalid book state.')
    }
    newState = body.state
  }

  let newTitle = book.title
  if ('title' in body) {
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (!title) throw httpError(400, 'Title cannot be empty.')
    newTitle = title
  }

  let newAuthor = book.author
  if ('author' in body) {
    const author = typeof body.author === 'string' ? body.author.trim() : ''
    if (!author) throw httpError(400, 'Author cannot be empty.')
    newAuthor = author
  }

  let newDescription: string | undefined = book.description
  if ('description' in body) {
    if (body.description !== null && typeof body.description !== 'string') {
      throw httpError(400, 'Invalid description.')
    }
    const description =
      typeof body.description === 'string' ? body.description.trim() : ''
    newDescription = description || undefined
  }

  let newCoverUrl: string | undefined = book.coverUrl
  if ('coverUrl' in body) {
    if (body.coverUrl === null || body.coverUrl === '') {
      newCoverUrl = undefined
    } else if (typeof body.coverUrl === 'string') {
      const coverUrl = body.coverUrl.trim()
      newCoverUrl = coverUrl || undefined
    } else {
      throw httpError(400, 'Invalid coverUrl.')
    }
  }

  let newCategory: Category = book.category
  if ('category' in body) {
    if (!isShelfId(body.category, lib)) {
      throw httpError(400, 'Invalid category (shelf).')
    }
    newCategory = body.category
  }

  if (oldState !== 'wishlist' && newState === 'wishlist') {
    throw httpError(400, 'A library book cannot be moved to the wishlist.')
  }

  if (newState === 'desk') {
    const occupying = lib.books.find((b) => b.id !== book.id && b.state === 'desk')
    if (occupying) throw slotError('desk', occupying)
  }
  if (newState === 'nightstand') {
    const occupying = lib.books.find(
      (b) => b.id !== book.id && b.state === 'nightstand',
    )
    if (occupying) throw slotError('nightstand', occupying)
  }

  // Wszystkie walidacje przeszły. Dopiero teraz mutujemy książkę.
  const now = new Date().toISOString()
  book.title = newTitle
  book.author = newAuthor
  if (newDescription !== undefined) book.description = newDescription
  else delete book.description
  if (newCoverUrl !== undefined) book.coverUrl = newCoverUrl
  else delete book.coverUrl
  book.category = newCategory

  if (isQueueState(newState) && oldState === newState) {
    // Pozostanie w tej samej kolejce: zachowaj pozycję.
    if (!Number.isInteger(book.queuePosition) || (book.queuePosition ?? 0) < 1) {
      book.queuePosition = nextQueuePosition(lib, newState, book.id)
    }
    book.state = newState
  } else if (isQueueState(newState)) {
    // Wejście do kolejki (z innego stanu lub drugiej kolejki).
    if (isQueueState(oldState)) {
      delete book.queuePosition
      book.state = newState
      packQueue(lib, oldState, now)
    } else {
      book.state = newState
    }
    book.queuePosition = nextQueuePosition(lib, newState, book.id)
  } else {
    // Wyjście z kolejki lub zmiana między stanami poza kolejkami.
    if (isQueueState(oldState)) {
      delete book.queuePosition
      book.state = newState
      packQueue(lib, oldState, now)
    } else {
      delete book.queuePosition
      book.state = newState
    }
  }

  book.updatedAt = now
  await saveLibrary(lib)
  return book
}

function uploadedCoverFilename(url: unknown): string | null {
  if (typeof url !== 'string' || !url.startsWith('/api/covers/')) return null
  const file = url.slice('/api/covers/'.length)
  return resolveCoverPath(file) ? file : null
}

/** Miękkie usunięcie: książka trafia do archiwum (notatki, załączniki i okładka zostają). */
async function archiveBook(id: string, lib: Library): Promise<boolean> {
  const idx = lib.books.findIndex((b) => b.id === id)
  if (idx === -1) return false
  const [removed] = lib.books.splice(idx, 1)

  const now = new Date().toISOString()
  if (isQueueState(removed.state)) {
    packQueue(lib, removed.state, now)
  }
  const archivedBook: Book = { ...removed }
  delete archivedBook.queuePosition
  const archive = lib.archive ?? []
  if (!archive.some((entry) => entry.book.id === id)) {
    archive.push({ book: archivedBook, archivedAt: now })
  }
  lib.archive = archive
  await saveLibrary(lib)
  return true
}

/** Przywraca książkę z archiwum (bezpiecznie rozwiązuje kolizje slotów i kolejki). */
async function restoreBookFromArchive(id: string, lib: Library): Promise<Book> {
  const archive = lib.archive ?? []
  const entry = archive.find((item) => item.book.id === id)
  if (!entry) throw httpError(404, 'Archived book not found.')
  if (lib.books.some((book) => book.id === id)) {
    throw httpError(409, 'A book with this id already exists in the library.')
  }
  lib.archive = archive.filter((item) => item.book.id !== id)
  if (lib.archive.length === 0) delete lib.archive

  const now = new Date().toISOString()
  const book: Book = { ...entry.book }
  delete book.queuePosition
  if (!isShelfId(book.category, lib)) {
    book.category = UNASSIGNED_SHELF_ID
  }
  if (book.state === 'desk' && lib.books.some((item) => item.state === 'desk')) {
    book.state = 'queue_desk'
  } else if (
    book.state === 'nightstand' &&
    lib.books.some((item) => item.state === 'nightstand')
  ) {
    book.state = 'queue_night'
  }
  if (isQueueState(book.state)) {
    book.queuePosition = nextQueuePosition(lib, book.state)
  }
  book.updatedAt = now
  lib.books.push(book)
  await saveLibrary(lib)
  return book
}

/** Trwałe usunięcie książki z archiwum wraz z notatkami, załącznikami i wgraną okładką. */
async function purgeArchivedBook(id: string, lib: Library): Promise<boolean> {
  const archive = lib.archive ?? []
  const idx = archive.findIndex((entry) => entry.book.id === id)
  if (idx === -1) return false
  const [entry] = archive.splice(idx, 1)
  if (archive.length > 0) lib.archive = archive
  else delete lib.archive

  // Sprzątamy wgrane okładki i wpis historii (statyczne /covers/ zostają).
  const history = await readCoverHistory()
  const historyEntry = history[id]
  const uploaded = new Set<string>(historyEntry?.uploaded ?? [])
  const current = uploadedCoverFilename(entry.book.coverUrl)
  if (current) uploaded.add(current)
  for (const file of uploaded) await deleteCoverFile(file)
  if (historyEntry) {
    delete history[id]
    await writeCoverHistory(history)
  }
  await deleteNotes(id)
  const attachmentsDir = attachmentsDirFor(id)
  if (attachmentsDir) {
    await fs.rm(attachmentsDir, { recursive: true, force: true })
  }
  const legacyImagesDir = legacyNoteImagesDirFor(id)
  if (legacyImagesDir) {
    await fs.rm(legacyImagesDir, { recursive: true, force: true })
  }
  await saveLibrary(lib)
  return true
}

function createShelf(body: any, lib: Library): ShelfMeta {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Invalid JSON.')
  }
  const label = sanitizeShelfLabel(body.label)
  if (!label) throw httpError(400, 'Enter a shelf name.')
  if (body.description !== undefined && typeof body.description !== 'string') {
    throw httpError(400, 'Invalid shelf description.')
  }
  const existing = resolveShelves(lib.shelves)
  const normalized = label.toLocaleLowerCase('pl')
  if (existing.some((shelf) => shelf.label.toLocaleLowerCase('pl') === normalized)) {
    throw httpError(409, 'A shelf with this name already exists.')
  }
  const id = makeShelfId(label, [...existing.map((shelf) => shelf.id), UNASSIGNED_SHELF_ID])
  const description =
    typeof body.description === 'string'
      ? body.description
          .replace(/[\u0000-\u001f\u007f]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 240)
      : ''
  const shelf: ShelfMeta = { id, label, description }
  lib.shelves = [...existing, shelf]
  return shelf
}

function updateShelf(id: string, body: any, lib: Library): ShelfMeta {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Invalid JSON.')
  }
  const existing = resolveShelves(lib.shelves)
  const current = existing.find((shelf) => shelf.id === id)
  if (!current) throw httpError(404, 'Shelf not found.')
  let label = current.label
  if ('label' in body && body.label !== undefined) {
    label = sanitizeShelfLabel(body.label)
    if (!label) throw httpError(400, 'Enter a shelf name.')
  }
  let description = current.description
  if ('description' in body && body.description !== undefined) {
    if (typeof body.description !== 'string') {
      throw httpError(400, 'Invalid shelf description.')
    }
    description = body.description
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240)
  }
  const normalized = label.toLocaleLowerCase('pl')
  if (
    existing.some(
      (shelf) => shelf.id !== id && shelf.label.toLocaleLowerCase('pl') === normalized,
    )
  ) {
    throw httpError(409, 'A shelf with this name already exists.')
  }
  const shelf: ShelfMeta = { id, label, description }
  lib.shelves = existing.map((item) => (item.id === id ? shelf : item))
  return shelf
}

function deleteShelf(id: string, lib: Library): number {
  const existing = resolveShelves(lib.shelves)
  if (!existing.some((shelf) => shelf.id === id)) {
    throw httpError(404, 'Shelf not found.')
  }
  lib.shelves = existing.filter((shelf) => shelf.id !== id)
  let movedBooks = 0
  const now = new Date().toISOString()
  for (const book of lib.books) {
    if (book.category === id) {
      book.category = UNASSIGNED_SHELF_ID
      book.updatedAt = now
      movedBooks += 1
    }
  }
  if (lib.archive) {
    for (const entry of lib.archive) {
      if (entry.book.category === id) {
        entry.book.category = UNASSIGNED_SHELF_ID
        movedBooks += 1
      }
    }
  }
  if (lib.shelfOrder && id in lib.shelfOrder) {
    const { [id]: _removed, ...rest } = lib.shelfOrder
    lib.shelfOrder = rest
  }
  return movedBooks
}

function reorderShelf(body: any, lib: Library): void {
  const shelfId = typeof body?.shelf === 'string' ? body.shelf : ''
  const orderedIds = body?.orderedIds
  if (!shelfId) throw httpError(400, 'Missing shelf field (shelf id).')
  if (!Array.isArray(orderedIds)) {
    throw httpError(400, 'Missing orderedIds field (array of ids).')
  }
  if (!isShelfId(shelfId, lib)) throw httpError(400, 'Invalid shelf.')

  const booksById = new Map(lib.books.map((book) => [book.id, book]))
  const seen = new Set<string>()
  for (const raw of orderedIds) {
    if (typeof raw !== 'string' || !raw) {
      throw httpError(400, 'Invalid id in orderedIds.')
    }
    if (seen.has(raw)) {
      throw httpError(400, `Duplicate id in orderedIds: ${raw}.`)
    }
    seen.add(raw)
    const book = booksById.get(raw)
    if (!book) throw httpError(400, `Book not found: ${raw}.`)
    if (book.category !== shelfId) {
      throw httpError(400, `Book ${raw} does not belong to shelf ${shelfId}.`)
    }
  }
  lib.shelfOrder = { ...(lib.shelfOrder ?? {}), [shelfId]: orderedIds.slice() }
}

function reorderQueue(body: any, lib: Library): void {
  const orderedIds = body?.orderedIds
  if (!Array.isArray(orderedIds)) {
    throw httpError(400, 'Missing orderedIds field (array of ids).')
  }

  let targetState: QueueState | undefined
  const rawQueueState =
    body?.state !== undefined && body.state !== null && body.state !== ''
      ? body.state
      : body?.queue
  if (rawQueueState !== undefined && rawQueueState !== null && rawQueueState !== '') {
    if (!isQueueState(rawQueueState)) {
      throw httpError(
        400,
        'Invalid queue state. Allowed: queue_desk, queue_night.',
      )
    }
    targetState = rawQueueState
  }

  if (orderedIds.length === 0 && !targetState) {
    throw httpError(400, 'Provide state or orderedIds.')
  }

  const seen = new Set<string>()
  const booksById = new Map(lib.books.map((b) => [b.id, b]))
  for (const raw of orderedIds) {
    if (typeof raw !== 'string' || !raw) {
      throw httpError(400, 'Invalid id in orderedIds.')
    }
    if (seen.has(raw)) {
      throw httpError(400, `Duplicate id in orderedIds: ${raw}.`)
    }
    seen.add(raw)
    const book = booksById.get(raw)
    if (!book) {
      throw httpError(400, `Book not found: ${raw}.`)
    }
    if (!targetState) {
      if (!isQueueState(book.state)) {
        throw httpError(400, `Book ${raw} is not in a queue.`)
      }
      targetState = book.state
    } else if (book.state !== targetState) {
      throw httpError(400, `Book ${raw} is not in queue ${targetState}.`)
    }
  }

  if (!targetState) {
    throw httpError(400, 'Provide state or orderedIds.')
  }

  const queueBooks = lib.books.filter((b) => b.state === targetState)
  const ordered = orderedIds.map((id: string) => booksById.get(id)!)
  const bookIndex = new Map(lib.books.map((b, i) => [b.id, i]))
  const remaining = queueBooks
    .filter((b) => !seen.has(b.id))
    .sort((a, b) => {
      const pa = a.queuePosition ?? Number.MAX_SAFE_INTEGER
      const pb = b.queuePosition ?? Number.MAX_SAFE_INTEGER
      if (pa !== pb) return pa - pb
      return (bookIndex.get(a.id) ?? 0) - (bookIndex.get(b.id) ?? 0)
    })

  const finalOrder = [...ordered, ...remaining]
  const now = new Date().toISOString()
  finalOrder.forEach((book, index) => {
    const position = index + 1
    if (book.queuePosition !== position) {
      book.queuePosition = position
      book.updatedAt = now
    }
  })
}

// ---------- router ----------

type Handler = (ctx: Ctx) => Promise<void> | void

interface Route {
  method: string
  pattern: RegExp
  handler: Handler
  paramNames: string[]
}

const routes: Route[] = []

function route(method: string, path: string, handler: Handler): void {
  const paramNames: string[] = []
  const source = path.replace(/:[^/]+/g, (m) => {
    paramNames.push(m.slice(1))
    return '([^/]+)'
  })
  const pattern = new RegExp('^' + source + '/?$')
  routes.push({ method, pattern, handler, paramNames })
}

// Library
route('GET', '/api/library', async (ctx) => {
  const lib = await loadLibrary()
  sendJson(ctx.res, 200, libraryResponse(lib))
})

// Books
route('POST', '/api/books', async (ctx) => {
  const lib = await loadLibrary()
  await createBook(ctx.body, lib)
  sendJson(ctx.res, 201, libraryResponse(lib))
})

route('POST', '/api/books/reorder', async (ctx) => {
  const lib = await loadLibrary()
  const shelf = ctx.body && typeof ctx.body === 'object' ? ctx.body.shelf : undefined
  if (shelf !== undefined && shelf !== null && shelf !== '') {
    reorderShelf(ctx.body, lib)
  } else {
    reorderQueue(ctx.body, lib)
  }
  await saveLibrary(lib)
  sendJson(ctx.res, 200, libraryResponse(lib))
})

// Shelves
route('POST', '/api/shelves', async (ctx) => {
  const lib = await loadLibrary()
  createShelf(ctx.body, lib)
  await saveLibrary(lib)
  sendJson(ctx.res, 201, libraryResponse(lib))
})

route('PATCH', '/api/shelves/:id', async (ctx) => {
  const lib = await loadLibrary()
  updateShelf(ctx.params.id, ctx.body, lib)
  await saveLibrary(lib)
  sendJson(ctx.res, 200, libraryResponse(lib))
})

route('DELETE', '/api/shelves/:id', async (ctx) => {
  const lib = await loadLibrary()
  deleteShelf(ctx.params.id, lib)
  await saveLibrary(lib)
  sendJson(ctx.res, 200, libraryResponse(lib))
})

route('POST', '/api/books/:id/restore', async (ctx) => {
  const lib = await loadLibrary()
  await restoreBookFromArchive(ctx.params.id, lib)
  sendJson(ctx.res, 200, libraryResponse(lib))
})

route('DELETE', '/api/archive/:id', async (ctx) => {
  const lib = await loadLibrary()
  const ok = await purgeArchivedBook(ctx.params.id, lib)
  if (!ok) return sendJson(ctx.res, 404, { error: 'Archived book not found.' })
  sendJson(ctx.res, 200, libraryResponse(lib))
})

route('POST', '/api/books/bulk-import', async (ctx) => {
  const lib = await loadLibrary()
  const items = Array.isArray(ctx.body?.books) ? ctx.body.books : null
  if (!items) return sendJson(ctx.res, 400, { error: 'Missing books array.' })
  for (const item of items) {
    await createBook(item, lib)
  }
  sendJson(ctx.res, 200, libraryResponse(lib))
})

route('POST', '/api/books/lookup', async (ctx) => {
  const body = ctx.body
  const hasUrl =
    body &&
    typeof body === 'object' &&
    'url' in body &&
    body.url !== undefined &&
    body.url !== null
  if (hasUrl) {
    try {
      const result = await lookupFromUrl(body.url)
      return sendJson(ctx.res, 200, { result })
    } catch (err: any) {
      if (err instanceof LookupError) {
        return sendJson(ctx.res, err.status, { error: err.message })
      }
      return sendJson(ctx.res, 422, {
        error: 'Could not read data from this link. Fill in the fields manually.',
      })
    }
  }
  const title = String(body?.title ?? '')
  if (!title.trim()) return sendJson(ctx.res, 400, { error: 'Enter a title.' })
  const result = await lookupBook(title)
  sendJson(ctx.res, 200, { result })
})

route('GET', '/api/books/:id/notes', async (ctx) => {
  const lib = await loadLibrary()
  if (!lib.books.some((b) => b.id === ctx.params.id)) {
    return sendJson(ctx.res, 404, { error: 'Book not found.' })
  }
  const markdown = await readNotes(ctx.params.id)
  const attachments = await listNoteAttachments(ctx.params.id)
  sendJson(ctx.res, 200, { markdown, attachments })
})

route('PUT', '/api/books/:id/notes', async (ctx) => {
  const lib = await loadLibrary()
  if (!lib.books.some((b) => b.id === ctx.params.id)) {
    return sendJson(ctx.res, 404, { error: 'Book not found.' })
  }
  const markdown = String(ctx.body?.markdown ?? '')
  await writeNotes(ctx.params.id, markdown)
  sendJson(ctx.res, 200, { ok: true, markdown })
})

// Załączniki notatek (obrazy + PDF)
route('POST', '/api/books/:id/notes/attachments', async (ctx) => {
  const lib = await loadLibrary()
  if (!lib.books.some((b) => b.id === ctx.params.id)) {
    return sendJson(ctx.res, 404, { error: 'Book not found.' })
  }
  const dir = attachmentsDirFor(ctx.params.id)
  if (!dir) {
    return sendJson(ctx.res, 400, { error: 'Invalid book id.' })
  }

  let decoded: ReturnType<typeof decodeNoteAttachmentDataUrl>
  try {
    decoded = decodeNoteAttachmentDataUrl(ctx.body?.dataUrl)
  } catch (err) {
    if (err instanceof CoverError) {
      return sendJson(ctx.res, err.status, { error: err.message })
    }
    throw err
  }

  await fs.mkdir(dir, { recursive: true })
  const attachmentId = `${Date.now()}-${randomUUID().slice(0, 8)}`
  const filename = `${attachmentId}.${decoded.ext}`
  const filePath = resolveAttachmentPath(ctx.params.id, filename)
  if (!filePath) {
    return sendJson(ctx.res, 400, { error: 'Invalid file name.' })
  }
  const createdAt = new Date().toISOString()
  const name =
    sanitizeAttachmentName(ctx.body?.name) ??
    defaultAttachmentName(decoded.ext)
  await fs.writeFile(filePath, decoded.buffer)
  const sidecar = sidecarPathFor(dir, attachmentId)
  if (sidecar) {
    await fs.writeFile(
      sidecar,
      JSON.stringify({ name, createdAt, kind: decoded.kind }, null, 2),
      'utf-8',
    )
  }
  const attachments = await listNoteAttachments(ctx.params.id)
  const url = `/api/note-attachments/${encodeURIComponent(ctx.params.id)}/${encodeURIComponent(filename)}`
  const attachment =
    attachments.find((item) => item.id === attachmentId && item.url === url) ?? {
      id: attachmentId,
      url,
      kind: decoded.kind,
      name,
      createdAt,
    }
  sendJson(ctx.res, 201, { attachment, attachments })
})

route('DELETE', '/api/books/:id/notes/attachments/:attachmentId', async (ctx) => {
  const lib = await loadLibrary()
  if (!lib.books.some((b) => b.id === ctx.params.id)) {
    return sendJson(ctx.res, 404, { error: 'Book not found.' })
  }
  const dir = attachmentsDirFor(ctx.params.id)
  if (!dir) {
    return sendJson(ctx.res, 400, { error: 'Invalid book id.' })
  }

  const requested = ctx.params.attachmentId
  let filename: string | null = null
  if (isSafeAttachmentFilename(requested)) {
    filename = requested
  } else if (
    typeof requested === 'string' &&
    requested &&
    !requested.includes('..') &&
    /^[A-Za-z0-9._-]+$/.test(requested)
  ) {
    let names: string[] = []
    try {
      names = await fs.readdir(dir)
    } catch (err: any) {
      if (err?.code !== 'ENOENT') throw err
    }
    names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    const match = names.find(
      (name) =>
        isSafeAttachmentFilename(name) &&
        name.replace(/\.[^.]+$/, '') === requested,
    )
    if (!match) {
      return sendJson(ctx.res, 404, { error: 'Attachment not found.' })
    }
    filename = match
  } else {
    return sendJson(ctx.res, 400, { error: 'Invalid attachment name.' })
  }

  if (!filename) {
    return sendJson(ctx.res, 404, { error: 'Attachment not found.' })
  }
  const filePath = resolveAttachmentPath(ctx.params.id, filename)
  if (!filePath) {
    return sendJson(ctx.res, 400, { error: 'Invalid attachment name.' })
  }
  try {
    await fs.unlink(filePath)
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      return sendJson(ctx.res, 404, { error: 'Attachment not found.' })
    }
    throw err
  }
  const stem = filename.replace(/\.[^.]+$/, '')
  const sidecar = sidecarPathFor(dir, stem)
  if (sidecar) {
    try {
      await fs.unlink(sidecar)
    } catch (err: any) {
      if (err?.code !== 'ENOENT') throw err
    }
  }
  await removeDirIfEmpty(dir)
  const attachments = await listNoteAttachments(ctx.params.id)
  sendJson(ctx.res, 200, { attachments })
})

route('GET', '/api/note-attachments/:bookId/:filename', async (ctx) => {
  const filePath = resolveAttachmentPath(ctx.params.bookId, ctx.params.filename)
  if (!filePath) {
    return sendJson(ctx.res, 400, { error: 'Invalid attachment path.' })
  }
  let data: Buffer
  try {
    data = await fs.readFile(filePath)
  } catch {
    return sendJson(ctx.res, 404, { error: 'Attachment not found.' })
  }
  const dir = attachmentsDirFor(ctx.params.bookId)!
  const stem = ctx.params.filename.replace(/\.[^.]+$/, '')
  const sidecar = await readAttachmentSidecar(dir, stem)
  const name =
    sidecar.name ?? defaultAttachmentName(attachmentExt(ctx.params.filename))
  ctx.res.writeHead(200, {
    'Content-Type': attachmentMimeType(ctx.params.filename),
    'Content-Length': data.length,
    'Content-Disposition': contentDispositionInline(name, ctx.params.filename),
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
  })
  ctx.res.end(data)
})

route('PATCH', '/api/books/:id', async (ctx) => {
  const lib = await loadLibrary()
  const book = await patchBook(ctx.params.id, ctx.body, lib)
  if (!book) return sendJson(ctx.res, 404, { error: 'Book not found.' })
  sendJson(ctx.res, 200, libraryResponse(lib))
})

route('DELETE', '/api/books/:id', async (ctx) => {
  const lib = await loadLibrary()
  const ok = await archiveBook(ctx.params.id, lib)
  if (!ok) return sendJson(ctx.res, 404, { error: 'Book not found.' })
  sendJson(ctx.res, 200, libraryResponse(lib))
})

// Okładki książek (upload zdjęcia z telefonu / pliku)
route('POST', '/api/books/:id/cover', async (ctx) => {
  const lib = await loadLibrary()
  const book = lib.books.find((b) => b.id === ctx.params.id)
  if (!book) return sendJson(ctx.res, 404, { error: 'Book not found.' })

  let decoded: ReturnType<typeof decodeCoverDataUrl>
  try {
    decoded = decodeCoverDataUrl(ctx.body?.dataUrl)
  } catch (err) {
    if (err instanceof CoverError) {
      return sendJson(ctx.res, err.status, { error: err.message })
    }
    throw err
  }

  const filename = await saveCoverFile(book.id, decoded.buffer, decoded.ext)
  const history = await readCoverHistory()
  const existing = history[book.id]
  history[book.id] = existing
    ? { previous: existing.previous, uploaded: [...existing.uploaded, filename] }
    : {
        previous: typeof book.coverUrl === 'string' && book.coverUrl ? book.coverUrl : null,
        uploaded: [filename],
      }
  await writeCoverHistory(history)

  book.coverUrl = `/api/covers/${filename}`
  Object.assign(book, touch(book))
  await saveLibrary(lib)
  sendJson(ctx.res, 200, libraryResponse(lib))
})

route('DELETE', '/api/books/:id/cover', async (ctx) => {
  const lib = await loadLibrary()
  const book = lib.books.find((b) => b.id === ctx.params.id)
  if (!book) return sendJson(ctx.res, 404, { error: 'Book not found.' })

  const history = await readCoverHistory()
  const entry = history[book.id]
  const current = uploadedCoverFilename(book.coverUrl)
  if (!entry && !current) {
    return sendJson(ctx.res, 200, libraryResponse(lib))
  }
  const uploaded = new Set<string>(entry?.uploaded ?? [])
  if (current) uploaded.add(current)
  for (const file of uploaded) await deleteCoverFile(file)
  book.coverUrl = entry?.previous ?? undefined
  if (entry) {
    delete history[book.id]
    await writeCoverHistory(history)
  }
  Object.assign(book, touch(book))
  await saveLibrary(lib)
  sendJson(ctx.res, 200, libraryResponse(lib))
})

route('GET', '/api/covers/:filename', async (ctx) => {
  const filename = ctx.params.filename
  const filePath = resolveCoverPath(filename)
  if (!filePath) return sendJson(ctx.res, 400, { error: 'Invalid cover file name.' })
  let data: Buffer
  try {
    data = await fs.readFile(filePath)
  } catch {
    return sendJson(ctx.res, 404, { error: 'Cover not found.' })
  }
  ctx.res.writeHead(200, {
    'Content-Type': coverMime(filename),
    'Content-Length': data.length,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
  })
  ctx.res.end(data)
})

// Optional Markdown export (enabled by MARKDOWN_EXPORT_DIR or BRAIN_BOOKS_DIR)
route('POST', '/api/export/markdown', async (ctx) => {
  try {
    const lib = await loadLibrary()
    const result = await exportLibraryToMarkdown(lib)
    sendJson(ctx.res, 200, result)
  } catch (err: any) {
    if (err instanceof MarkdownExportNotConfiguredError) {
      return sendJson(ctx.res, 503, { error: err.message, code: err.code })
    }
    sendJson(ctx.res, 500, {
      error: err?.message ?? 'Could not export Markdown.',
    })
  }
})

// Health
route('GET', '/api/health', async (ctx) => {
  sendJson(ctx.res, 200, { ok: true })
})

// ---------- serwer ----------

const server = http.createServer(async (req, res) => {
  const method = req.method ?? 'GET'
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  const pathname = url.pathname

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    })
    return res.end()
  }

  // Produkcja: statyczne pliki z dist/ + SPA fallback (API obsługiwane niżej).
  if ((method === 'GET' || method === 'HEAD') && !pathname.startsWith('/api/')) {
    try {
      if (await serveFrontend(req, res, pathname)) return
    } catch (err: any) {
      if (!res.headersSent) {
        const status = typeof err?.status === 'number' ? err.status : 500
        sendJson(res, status, { error: err?.message ?? 'Error serving file.' })
      } else {
        res.end()
      }
      return
    }
  }

  const matched = routes.find(
    (r) => r.method === method && r.pattern.test(pathname),
  )
  if (!matched) {
    return sendJson(res, 404, { error: 'Resource not found.' })
  }

  try {
    const match = pathname.match(matched.pattern)!
    const params: Record<string, string> = {}
    matched.paramNames.forEach((name, i) => {
      try {
        params[name] = decodeURIComponent(match[i + 1] ?? '')
      } catch {
        throw httpError(400, 'Invalid path parameter.')
      }
    })
    const body = method === 'GET' || method === 'DELETE' ? {} : await readBody(req)
    await matched.handler({ req, res, body, params })
  } catch (err: any) {
    if (res.headersSent) {
      res.end()
      return
    }
    const status = typeof err?.status === 'number' ? err.status : 500
    const payload: Record<string, unknown> = {
      error: err?.message ?? 'Server error.',
    }
    if (err?.code) payload.code = err.code
    if (err?.slot) payload.slot = err.slot
    if (err?.holder) payload.holder = err.holder
    sendJson(res, status, payload)
  }
})

server.listen(PORT, () => {
  console.log(`📚 Library server running at http://localhost:${PORT}`)
})
