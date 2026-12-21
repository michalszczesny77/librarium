// Przygotowanie zdjęcia okładki / notatki (z telefonu / pliku) do wysyłki jako data URL.
// Backend akceptuje JPEG/PNG/WebP/GIF do 8 MB po zdekodowaniu (BASE64).

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
/** Małe PNG/WebP zostawiamy bez rekompresji (żeby nie tracić jakości grafiki). */
const KEEP_ORIGINAL_BYTES = 800 * 1024
const KEEP_ORIGINAL_MIMES = new Set(['image/png', 'image/webp'])
const SUPPORTED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
const HEIC_MIMES = new Set(['image/heic', 'image/heif'])

const SHRINK_SCALE = 0.75
const MAX_SHRINK_ATTEMPTS = 5

const ERR_NOT_IMAGE =
  'This is not an image file. Choose a JPG, PNG, WebP, or GIF photo.'
const ERR_UNREADABLE =
  'Could not read the photo. The file may be damaged or in an unsupported format.'
const ERR_TOO_LARGE =
  'The photo is too large (maximum 8 MB). Choose a smaller photo or reduce its resolution.'

const COVER_HEIC_ERROR =
  'HEIC/HEIF is not supported. In Camera settings choose “Most Compatible” (JPEG), or take a screenshot of the cover.'
const COVER_EMPTY_ERROR = 'The selected file is empty. Choose a cover photo.'

const NOTE_HEIC_ERROR =
  'HEIC/HEIF is not supported. In Camera settings choose “Most Compatible” (JPEG), or take a screenshot of the photo.'
const NOTE_EMPTY_ERROR = 'The selected file is empty. Choose a photo.'

function inferMimeFromName(name: string): string | null {
  const lower = name.toLowerCase()
  if (/\.(jpe?g)$/.test(lower)) return 'image/jpeg'
  if (/\.png$/.test(lower)) return 'image/png'
  if (/\.webp$/.test(lower)) return 'image/webp'
  if (/\.gif$/.test(lower)) return 'image/gif'
  if (/\.(heic|heif)$/.test(lower)) return 'image/heic'
  return null
}

function resolveMime(file: File): string | null {
  const declared = (file.type || '').toLowerCase().split(';')[0].trim()
  if (declared) return declared
  return inferMimeFromName(file.name)
}

/** Rozmiar danych obrazu po zdekodowaniu base64 (bez prefiksu data:). */
export function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return 0
  const base64 = dataUrl.slice(comma + 1).replace(/\s+/g, '')
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.floor((base64.length * 3) / 4) - padding
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error(ERR_UNREADABLE))
    }
    reader.onerror = () => reject(new Error(ERR_UNREADABLE))
    reader.readAsDataURL(blob)
  })
}

interface LoadedImage {
  img: HTMLImageElement
  width: number
  height: number
  release: () => void
}

function loadImage(file: File): Promise<LoadedImage> {
  const url = URL.createObjectURL(file)
  const img = new Image()
  img.decoding = 'async'

  return new Promise<LoadedImage>((resolve, reject) => {
    const cleanup = () => URL.revokeObjectURL(url)

    img.onload = () => {
      const width = img.naturalWidth
      const height = img.naturalHeight
      if (!width || !height) {
        cleanup()
        reject(new Error(ERR_UNREADABLE))
        return
      }
      const finish = () => resolve({ img, width, height, release: cleanup })
      if (typeof img.decode === 'function') {
        img.decode().then(finish, finish)
      } else {
        finish()
      }
    }
    img.onerror = () => {
      cleanup()
      reject(new Error(ERR_UNREADABLE))
    }
    img.src = url
  })
}

function renderJpeg(
  img: HTMLImageElement,
  width: number,
  height: number,
  quality: number,
): string {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not process the photo in the browser.')

  // Białe tło, żeby przezroczyste PNG/WebP nie robiły czarnych plam w JPEG.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, width, height)

  const dataUrl = canvas.toDataURL('image/jpeg', quality)
  // Zwalniamy pamięć canvasu (ważne na telefonach przy dużych zdjęciach).
  canvas.width = 0
  canvas.height = 0
  if (!dataUrl.startsWith('data:image/jpeg;base64,')) {
    throw new Error(ERR_UNREADABLE)
  }
  return dataUrl
}

interface EncodeImageOptions {
  maxDim: number
  quality: number
  shrinkQualities: number[]
  heicError: string
  emptyError: string
}

async function encodeImageDataUrl(file: File, options: EncodeImageOptions): Promise<string> {
  if (!file || file.size === 0) {
    throw new Error(options.emptyError)
  }

  const mime = resolveMime(file)
  if (mime && HEIC_MIMES.has(mime)) {
    throw new Error(options.heicError)
  }
  if (!mime || !SUPPORTED_MIMES.has(mime)) {
    throw new Error(ERR_NOT_IMAGE)
  }

  const limit = Math.max(64, Math.floor(options.maxDim) || options.maxDim)

  let loaded: LoadedImage
  try {
    loaded = await loadImage(file)
  } catch (err) {
    if (err instanceof Error && err.message === ERR_UNREADABLE) throw err
    throw new Error(ERR_UNREADABLE)
  }

  const { img, width, height, release } = loaded
  try {
    const fitsOriginal = width <= limit && height <= limit
    if (fitsOriginal && file.size <= KEEP_ORIGINAL_BYTES && KEEP_ORIGINAL_MIMES.has(mime)) {
      // Oryginalne PNG/WebP (np. grafika okładki) - bez utraty jakości.
      const source = file.type.toLowerCase() === mime ? file : new Blob([file], { type: mime })
      const dataUrl = await readAsDataUrl(source)
      if (dataUrl.startsWith(`data:${mime};base64,`)) {
        if (dataUrlBytes(dataUrl) <= MAX_IMAGE_BYTES) return dataUrl
      }
    }

    const scale = Math.min(1, limit / Math.max(width, height))
    let targetWidth = Math.max(1, Math.round(width * scale))
    let targetHeight = Math.max(1, Math.round(height * scale))

    let dataUrl = renderJpeg(img, targetWidth, targetHeight, options.quality)
    let attempt = 0
    while (dataUrlBytes(dataUrl) > MAX_IMAGE_BYTES && attempt < MAX_SHRINK_ATTEMPTS) {
      if (attempt < options.shrinkQualities.length) {
        dataUrl = renderJpeg(img, targetWidth, targetHeight, options.shrinkQualities[attempt])
      } else {
        targetWidth = Math.max(1, Math.round(targetWidth * SHRINK_SCALE))
        targetHeight = Math.max(1, Math.round(targetHeight * SHRINK_SCALE))
        dataUrl = renderJpeg(img, targetWidth, targetHeight, 0.8)
      }
      attempt++
    }

    if (dataUrlBytes(dataUrl) > MAX_IMAGE_BYTES) {
      throw new Error(ERR_TOO_LARGE)
    }
    return dataUrl
  } finally {
    release()
  }
}

/**
 * Zamienia plik graficzny na data URL gotowy do `POST /api/books/:id/cover`.
 * - Małe PNG/WebP (≤ 800 KB, wymiary ≤ maxDim) zostają w oryginale.
 * - Wszystko inne jest proporcjonalnie skalowane do maxDim i eksportowane jako JPEG (~0.85).
 * - Jeśli wynik przekracza 8 MB, zmniejszamy jakość i wymiary; ostatecznie rzucamy czytelny błąd.
 */
export async function fileToCoverDataUrl(file: File, maxDim = 1200): Promise<string> {
  return encodeImageDataUrl(file, {
    maxDim,
    quality: 0.85,
    shrinkQualities: [0.75, 0.65],
    heicError: COVER_HEIC_ERROR,
    emptyError: COVER_EMPTY_ERROR,
  })
}

/**
 * Zamienia zdjęcie notatek (ręczne notatki, tablica, zrzut) na data URL gotowy do
 * `POST /api/books/:id/notes/attachments`.
 * - Skalowanie do maxDim (domyślnie 1600 px), JPEG ~0.82, limit 8 MB.
 * - Małe PNG/WebP (≤ 800 KB, wymiary ≤ maxDim) zostają w oryginale.
 * - Czytelne polskie komunikaty błędów (nie-obraz, HEIC/HEIF, za duży plik).
 */
export async function fileToNoteDataUrl(file: File, maxDim = 1600): Promise<string> {
  return encodeImageDataUrl(file, {
    maxDim,
    quality: 0.82,
    shrinkQualities: [0.72, 0.62],
    heicError: NOTE_HEIC_ERROR,
    emptyError: NOTE_EMPTY_ERROR,
  })
}

export interface SquareCropArea {
  /** Pozycja lewego górnego rogu kadru w pikselach oryginalnego zdjęcia. */
  x: number
  y: number
  /** Długość boku kwadratowego kadru w pikselach oryginalnego zdjęcia. */
  size: number
}

/**
 * Wycina kwadratowy kadr ze zdjęcia (współrzędne w pikselach oryginału)
 * i eksportuje go jako JPEG na białym tle (domyślnie 512x512, jakość 0.88).
 */
export function cropImageToSquareDataUrl(
  img: HTMLImageElement,
  crop: SquareCropArea,
  outputSize = 512,
  quality = 0.88,
): string {
  const naturalW = img.naturalWidth || img.width
  const naturalH = img.naturalHeight || img.height
  if (!naturalW || !naturalH) {
    throw new Error(ERR_UNREADABLE)
  }
  const out = Math.max(1, Math.round(outputSize))
  const size = Math.max(1, Math.min(crop.size, Math.min(naturalW, naturalH)))
  const maxX = Math.max(0, naturalW - size)
  const maxY = Math.max(0, naturalH - size)
  const sx = Math.min(maxX, Math.max(0, Number.isFinite(crop.x) ? crop.x : 0))
  const sy = Math.min(maxY, Math.max(0, Number.isFinite(crop.y) ? crop.y : 0))

  const canvas = document.createElement('canvas')
  canvas.width = out
  canvas.height = out
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not process the photo in the browser.')

  // Białe tło, żeby przezroczyste PNG/WebP nie robiły czarnych plam w JPEG.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, out, out)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, sx, sy, size, size, 0, 0, out, out)

  const dataUrl = canvas.toDataURL('image/jpeg', quality)
  canvas.width = 0
  canvas.height = 0
  if (!dataUrl.startsWith('data:image/jpeg;base64,')) {
    throw new Error(ERR_UNREADABLE)
  }
  return dataUrl
}

const MAX_NOTE_PDF_BYTES = 20 * 1024 * 1024

const PDF_EMPTY_ERROR = 'The selected file is empty. Choose a PDF document.'
const PDF_NOT_PDF_ERROR = 'This is not a PDF file. Choose a PDF document.'
const PDF_TOO_LARGE_ERROR = 'The PDF is too large (max 20 MB).'
const PDF_UNREADABLE_ERROR =
  'Could not read the PDF file. The file may be damaged.'

/**
 * Zamienia dokument PDF (notatki, skan, artykuł) na data URL gotowy do
 * `POST /api/books/:id/notes/attachments`.
 * - Waliduje typ PDF (MIME lub rozszerzenie .pdf), nagłówek magic `%PDF-` oraz limit 20 MB.
 * - Czyta plik przez FileReader (base64 data URL).
 */
export async function fileToNoteAttachmentDataUrl(file: File): Promise<string> {
  if (!file || file.size === 0) {
    throw new Error(PDF_EMPTY_ERROR)
  }

  const declared = (file.type || '').toLowerCase().split(';')[0].trim()
  const looksPdf = declared === 'application/pdf' || /\.pdf$/i.test(file.name)
  if (!looksPdf) {
    throw new Error(PDF_NOT_PDF_ERROR)
  }
  if (file.size > MAX_NOTE_PDF_BYTES) {
    throw new Error(PDF_TOO_LARGE_ERROR)
  }

  let magicOk = false
  try {
    const head = new Uint8Array(await file.slice(0, 5).arrayBuffer())
    magicOk =
      head.length >= 5 &&
      head[0] === 0x25 && // %
      head[1] === 0x50 && // P
      head[2] === 0x44 && // D
      head[3] === 0x46 && // F
      head[4] === 0x2d // -
  } catch {
    magicOk = false
  }
  if (!magicOk) {
    throw new Error(PDF_NOT_PDF_ERROR)
  }

  const source =
    file.type.toLowerCase() === 'application/pdf'
      ? file
      : new Blob([file], { type: 'application/pdf' })
  let dataUrl: string
  try {
    dataUrl = await readAsDataUrl(source)
  } catch {
    throw new Error(PDF_UNREADABLE_ERROR)
  }
  if (!dataUrl.startsWith('data:application/pdf;base64,')) {
    throw new Error(PDF_UNREADABLE_ERROR)
  }
  return dataUrl
}
