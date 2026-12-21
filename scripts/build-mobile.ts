/**
 * Build the mobile offline snapshot into dist-mobile and sync the iOS project
 * (Capacitor, SPM).
 *
 * Steps:
 *  1. vite build --outDir dist-mobile --emptyOutDir (also copies public/: covers, icons, manifest, sw).
 *  2. mobile-snapshot.json: data/library.json + SHELVES + notes from data/notes/<id>.md
 *     plus attachments copied from data/note-attachments/<bookId>/ into dist-mobile/note-attachments/<bookId>/.
 *  3. Verify covers in dist-mobile/covers (cover files + manifest.json).
 *  4. npx cap sync ios (when the ios/ directory exists).
 *
 * Run: npm run build:mobile
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveShelves } from '../shared/types.js'
import type { ArchivedBook, Book, Library, NoteAttachment, ShelfMeta } from '../shared/types.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT, 'data')
const LIBRARY_FILE = path.join(DATA_DIR, 'library.json')
const NOTES_DIR = path.join(DATA_DIR, 'notes')
const NOTE_ATTACHMENTS_DIR = path.join(DATA_DIR, 'note-attachments')
const OUT_DIR = path.join(ROOT, 'dist-mobile')
const SNAPSHOT_FILE = path.join(OUT_DIR, 'mobile-snapshot.json')
const COVERS_PUBLIC_DIR = path.join(ROOT, 'public', 'covers')
const IOS_DIR = path.join(ROOT, 'ios')

const SAFE_BOOK_ID_RE = /^[A-Za-z0-9_-]+$/
const ATTACHMENT_FILENAME_RE = /^[A-Za-z0-9._-]+\.(?:jpg|jpeg|png|webp|gif|pdf)$/i
const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|gif|avif|svg)$/i

interface SnapshotNote {
  markdown: string
  attachments: NoteAttachment[]
}

interface MobileSnapshot {
  generatedAt: string
  books: Book[]
  shelves: ShelfMeta[]
  shelfOrder?: Record<string, string[]>
  archive?: ArchivedBook[]
  notes: Record<string, SnapshotNote>
}

interface AttachmentSidecar {
  name?: string
  createdAt?: string
  kind?: 'image' | 'pdf'
}

function log(message: string): void {
  console.log(`[build-mobile] ${message}`)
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

async function readAttachmentSidecar(dir: string, stem: string): Promise<AttachmentSidecar> {
  if (!/^[A-Za-z0-9._-]+$/.test(stem)) return {}
  try {
    const raw = await fs.readFile(path.join(dir, `${stem}.json`), 'utf-8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return {
      name: sanitizeAttachmentName(parsed.name),
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : undefined,
      kind: parsed.kind === 'image' || parsed.kind === 'pdf' ? parsed.kind : undefined,
    }
  } catch {
    return {}
  }
}

async function readLibrary(): Promise<Library> {
  let parsed: Library
  try {
    parsed = JSON.parse(await fs.readFile(LIBRARY_FILE, 'utf-8')) as Library
  } catch (err) {
    throw new Error(
      `Could not read ${path.relative(ROOT, LIBRARY_FILE)}: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  if (!parsed || parsed.schemaVersion !== 3 || !Array.isArray(parsed.books)) {
    throw new Error(
      `${path.relative(ROOT, LIBRARY_FILE)} does not use schema v3 (schemaVersion: 3, books[]).`,
    )
  }
  return parsed
}

async function buildNotes(books: Book[]): Promise<{ notes: Record<string, SnapshotNote>; attachments: number }> {
  const notes: Record<string, SnapshotNote> = {}
  let attachmentCount = 0

  for (const book of books) {
    if (!SAFE_BOOK_ID_RE.test(book.id)) {
      throw new Error(`Unsafe book id: ${book.id}`)
    }

    let markdown = ''
    try {
      markdown = await fs.readFile(path.join(NOTES_DIR, `${book.id}.md`), 'utf-8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
    }

    const attachments: NoteAttachment[] = []
    const srcDir = path.join(NOTE_ATTACHMENTS_DIR, book.id)
    let names: string[] = []
    try {
      names = await fs.readdir(srcDir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
    }
    names = names
      .filter((name) => ATTACHMENT_FILENAME_RE.test(name))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

    if (names.length > 0) {
      const destDir = path.join(OUT_DIR, 'note-attachments', book.id)
      await fs.mkdir(destDir, { recursive: true })
    }

    for (const filename of names) {
      const src = path.join(srcDir, filename)
      const stat = await fs.stat(src)
      if (!stat.isFile()) continue
      const stem = filename.replace(/\.[^.]+$/, '')
      const sidecar = await readAttachmentSidecar(srcDir, stem)
      const ext = attachmentExt(filename)
      attachments.push({
        id: stem,
        url: `note-attachments/${book.id}/${filename}`,
        kind: sidecar.kind ?? attachmentKind(filename),
        name: sidecar.name ?? defaultAttachmentName(ext),
        createdAt: sidecar.createdAt ?? stat.mtime.toISOString(),
      })
      await fs.copyFile(src, path.join(OUT_DIR, 'note-attachments', book.id, filename))
      attachmentCount += 1
    }

    notes[book.id] = { markdown, attachments }
  }

  return { notes, attachments: attachmentCount }
}

function runViteBuild(): void {
  const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js')
  if (!existsSync(viteBin)) {
    throw new Error('Local Vite (node_modules/vite) is missing. Run npm install.')
  }
  log('vite build -> dist-mobile')
  execFileSync(process.execPath, [viteBin, 'build', '--outDir', 'dist-mobile', '--emptyOutDir'], {
    cwd: ROOT,
    stdio: 'inherit',
  })
}

function verifyCovers(books: Book[]): number {
  const coversDir = path.join(OUT_DIR, 'covers')
  if (!existsSync(coversDir)) {
    throw new Error('dist-mobile/covers does not exist (Vite did not copy public/covers).')
  }
  const entries = readdirSync(coversDir)
  const images = entries.filter((name) => IMAGE_EXT_RE.test(name))
  const hasManifest = entries.includes('manifest.json')
  if (!hasManifest) {
    throw new Error('dist-mobile/covers/manifest.json does not exist.')
  }
  const expectedPublicCovers = existsSync(COVERS_PUBLIC_DIR)
    ? readdirSync(COVERS_PUBLIC_DIR).filter((name) => IMAGE_EXT_RE.test(name)).length
    : 0
  if (expectedPublicCovers > 0 && images.length < expectedPublicCovers) {
    throw new Error(
      `Incomplete covers in dist-mobile/covers: ${images.length}/${expectedPublicCovers}.`,
    )
  }
  const localCovers = books.filter(
    (book) => typeof book.coverUrl === 'string' && book.coverUrl.startsWith('/covers/'),
  )
  const missing = localCovers.filter(
    (book) => !existsSync(path.join(coversDir, path.basename(book.coverUrl as string))),
  )
  if (missing.length > 0) {
    throw new Error(
      `Missing covers in dist-mobile/covers for: ${missing.map((book) => book.id).join(', ')}`,
    )
  }
  log(
    `covers: ${images.length} files + manifest.json (books with local cover: ${localCovers.length}/${books.length})`,
  )
  return images.length
}

function syncIOS(): void {
  if (!existsSync(IOS_DIR)) {
    log('ios/ not found, skipping cap sync ios')
    return
  }
  log('cap sync ios')
  const capBin = path.join(ROOT, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor')
  if (!existsSync(capBin)) {
    throw new Error('@capacitor/cli (node_modules/@capacitor/cli) is missing. Run npm install.')
  }
  execFileSync(process.execPath, [capBin, 'sync', 'ios'], { cwd: ROOT, stdio: 'inherit' })
}

async function main(): Promise<void> {
  runViteBuild()
  if (!existsSync(path.join(OUT_DIR, 'index.html'))) {
    throw new Error('dist-mobile/index.html was not created.')
  }

  const library = await readLibrary()
  const books = library.books
  const shelves = resolveShelves(library.shelves)
  const { notes, attachments } = await buildNotes(books)
  const snapshot: MobileSnapshot = {
    generatedAt: new Date().toISOString(),
    books,
    shelves,
    ...(library.shelfOrder ? { shelfOrder: library.shelfOrder } : {}),
    ...(library.archive && library.archive.length > 0 ? { archive: library.archive } : {}),
    notes,
  }
  await fs.writeFile(SNAPSHOT_FILE, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf-8')
  const noteCount = Object.values(notes).filter((note) => note.markdown.length > 0).length
  log(
    `snapshot: ${books.length} books, ${Object.keys(notes).length} notes (${noteCount} with content), ${attachments} attachments, ${shelves.length} shelves`,
  )

  verifyCovers(books)
  syncIOS()
  log('done')
}

main().catch((err) => {
  console.error('[build-mobile] Error:', err instanceof Error ? err.message : err)
  process.exitCode = 1
})
