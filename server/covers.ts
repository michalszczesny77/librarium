import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'))
export const COVERS_DIR = path.join(DATA_DIR, 'covers')
const HISTORY_FILE = path.join(DATA_DIR, 'cover-history.json')

export const MAX_COVER_BYTES = 8 * 1024 * 1024
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024
export const MAX_PDF_BYTES = 20 * 1024 * 1024

export type CoverExt = 'jpg' | 'png' | 'webp' | 'gif'
export type AttachmentExt = CoverExt | 'pdf'

const MIME_BY_EXT: Record<CoverExt, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
}

export function detectImageMime(buffer: Buffer): string | null {
  const ext = detectImageExt(buffer)
  if (!ext) return null
  return MIME_BY_EXT[ext]
}

export class CoverError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function ensureCoversDir(): Promise<void> {
  await fs.mkdir(COVERS_DIR, { recursive: true })
}

/** Rozpoznaje format na podstawie magic bytes (nie ufa nagłówkowi data URL). */
function detectImageExt(buf: Buffer): CoverExt | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg'
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png'
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp'
  }
  if (buf.length >= 6) {
    const sig = buf.toString('ascii', 0, 6)
    if (sig === 'GIF87a' || sig === 'GIF89a') return 'gif'
  }
  return null
}

const DECLARED_MIME_RE = /^data:(image\/(?:jpeg|png|webp|gif));base64,([\s\S]+)$/i

export interface DecodedCover {
  buffer: Buffer
  ext: CoverExt
  mime: string
}

export function decodeCoverDataUrl(dataUrl: unknown): DecodedCover {
  if (typeof dataUrl !== 'string' || !dataUrl.trim()) {
    throw new CoverError(400, 'Missing image data (dataUrl).')
  }
  const match = dataUrl.trim().match(DECLARED_MIME_RE)
  if (!match) {
    throw new CoverError(400, 'Unsupported format. Allowed: JPEG, PNG, WebP, GIF.')
  }
  const base64 = match[2].replace(/\s+/g, '')
  if (!base64 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new CoverError(400, 'Invalid base64 image data.')
  }
  // Rozmiar po zdekodowaniu oszacowany przed alokacją bufora.
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const estimatedBytes = (base64.length / 4) * 3 - padding
  if (estimatedBytes > MAX_COVER_BYTES) {
    throw new CoverError(413, 'The photo is too large (maximum 8 MB).')
  }
  const buffer = Buffer.from(base64, 'base64')
  if (buffer.length === 0) {
    throw new CoverError(400, 'Empty image.')
  }
  if (buffer.length > MAX_COVER_BYTES) {
    throw new CoverError(413, 'The photo is too large (maximum 8 MB).')
  }
  const ext = detectImageExt(buffer)
  if (!ext) {
    throw new CoverError(400, 'File is not a valid image (JPEG/PNG/WebP/GIF).')
  }
  return { buffer, ext, mime: MIME_BY_EXT[ext] }
}

export interface DecodedAttachment {
  buffer: Buffer
  kind: 'image' | 'pdf'
  ext: AttachmentExt
  mime: string
}

const ATTACHMENT_DATA_URL_RE =
  /^data:(image\/(?:jpeg|png|webp|gif)|application\/pdf|application\/octet-stream);base64,([\s\S]+)$/i

/**
 * Dekoduje załącznik notatki: obraz (JPEG/PNG/WebP/GIF, max 8 MB)
 * albo PDF (magic bytes %PDF-, max 20 MB). Waliduje magic bytes.
 */
export function decodeNoteAttachmentDataUrl(dataUrl: unknown): DecodedAttachment {
  if (typeof dataUrl !== 'string' || !dataUrl.trim()) {
    throw new CoverError(400, 'Missing file data (dataUrl).')
  }
  const match = dataUrl.trim().match(ATTACHMENT_DATA_URL_RE)
  if (!match) {
    throw new CoverError(
      400,
      'Unsupported format. Allowed: JPEG, PNG, WebP, GIF, PDF.',
    )
  }
  const base64 = match[2].replace(/\s+/g, '')
  if (!base64 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new CoverError(400, 'Invalid base64 file data.')
  }
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const estimatedBytes = (base64.length / 4) * 3 - padding
  if (estimatedBytes > MAX_PDF_BYTES) {
    throw new CoverError(413, 'The file is too large (maximum 20 MB).')
  }
  const buffer = Buffer.from(base64, 'base64')
  if (buffer.length === 0) {
    throw new CoverError(400, 'Empty file.')
  }
  if (buffer.length > MAX_PDF_BYTES) {
    throw new CoverError(413, 'The file is too large (maximum 20 MB).')
  }

  const isPdf =
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  if (isPdf) {
    return { buffer, kind: 'pdf', ext: 'pdf', mime: 'application/pdf' }
  }

  const imageExt = detectImageExt(buffer)
  if (imageExt) {
    if (buffer.length > MAX_IMAGE_BYTES) {
      throw new CoverError(413, 'The photo is too large (maximum 8 MB).')
    }
    return {
      buffer,
      kind: 'image',
      ext: imageExt,
      mime: MIME_BY_EXT[imageExt],
    }
  }

  throw new CoverError(400, 'File is not a valid image or PDF.')
}

export function safeBookId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_')
}

export async function saveCoverFile(
  bookId: string,
  buffer: Buffer,
  ext: CoverExt,
): Promise<string> {
  await ensureCoversDir()
  const filename = `${safeBookId(bookId)}-${Date.now()}.${ext}`
  await fs.writeFile(path.join(COVERS_DIR, filename), buffer)
  return filename
}

const FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** Zwraca bezpieczną ścieżkę w data/covers albo null (blokada path traversal). */
export function resolveCoverPath(filename: string): string | null {
  if (!filename || !FILENAME_RE.test(filename) || filename.includes('..')) return null
  const resolved = path.resolve(COVERS_DIR, filename)
  if (!resolved.startsWith(COVERS_DIR + path.sep)) return null
  return resolved
}

export function coverMime(filename: string): string {
  const ext = path.extname(filename).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.png') return 'image/png'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  return 'application/octet-stream'
}

export async function deleteCoverFile(filename: string): Promise<void> {
  const filePath = resolveCoverPath(filename)
  if (!filePath) return
  try {
    await fs.unlink(filePath)
  } catch {
    /* plik mógł już zniknąć. Ignorujemy. */
  }
}

interface CoverHistoryEntry {
  /** Okładka sprzed pierwszego uploadu (null = brak / domyślna). */
  previous: string | null
  /** Pliki wgrane przez użytkownika dla tej książki (do sprzątania). */
  uploaded: string[]
}

export type CoverHistory = Record<string, CoverHistoryEntry>

export async function readCoverHistory(): Promise<CoverHistory> {
  try {
    const raw = await fs.readFile(HISTORY_FILE, 'utf-8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export async function writeCoverHistory(history: CoverHistory): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true })
  await fs.writeFile(HISTORY_FILE, JSON.stringify(history, null, 2), 'utf-8')
}
