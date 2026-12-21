import type { LookupResult } from '../../shared/types.js'

export const INVALID_URL_MESSAGE = 'Enter a valid book page URL.'
export const LOOKUP_PARSE_ERROR_MESSAGE =
  'Could not read data from this link. Try again or enter a different link.'

export class BookLookupError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'BookLookupError'
    this.status = status
  }
}

const MAX_HTML_CHARS = 2 * 1024 * 1024
const MAX_HTML_BYTES = 3 * 1024 * 1024
const PROXY_TIMEOUT_MS = 8_500
const API_TIMEOUT_MS = 8_000
const JINA_GRACE_MS = 1_500
const RESULT_CACHE_TTL_MS = 5 * 60 * 1000
const RESULT_CACHE_MAX = 20

// ---------- bezpieczeństwo URL ----------

function isPrivateIpv4(host: string): boolean {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!match) return false
  const octets = match.slice(1).map(Number)
  if (octets.some((n) => n < 0 || n > 255)) return true
  const [a, b] = octets
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a >= 224) return true
  return false
}

function isPrivateIpv6(host: string): boolean {
  let h = host.toLowerCase()
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1)
  if (!h.includes(':')) return false
  if (h === '::1' || h === '::') return true
  if (
    h.startsWith('fc') ||
    h.startsWith('fd') ||
    h.startsWith('fe80') ||
    h.startsWith('ff')
  ) {
    return true
  }
  if (h.startsWith('::ffff:')) return true
  return false
}

function isPrivateHostLiteral(hostRaw: string): boolean {
  const host = hostRaw
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
  if (!host) return true
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain') ||
    host.endsWith('.lan') ||
    host.endsWith('.home.arpa')
  ) {
    return true
  }
  if (isPrivateIpv4(host)) return true
  if (isPrivateIpv6(host)) return true
  return false
}

function parsePublicUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new BookLookupError(400, INVALID_URL_MESSAGE)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BookLookupError(400, INVALID_URL_MESSAGE)
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host || isPrivateHostLiteral(host)) {
    throw new BookLookupError(400, INVALID_URL_MESSAGE)
  }
  // Pojedyncze etykiety (np. "intranet") to hosty lokalne, nie publiczne.
  if (!host.includes(':') && !host.includes('.')) {
    throw new BookLookupError(400, INVALID_URL_MESSAGE)
  }
  return url
}

function isPublicHttpUrl(raw: string): boolean {
  try {
    parsePublicUrl(raw)
    return true
  } catch {
    return false
  }
}

// ---------- pamięć podręczna ----------

interface CacheEntry {
  expiresAt: number
  result: LookupResult
}

const resultCache = new Map<string, CacheEntry>()

function readCache(key: string): LookupResult | null {
  const entry = resultCache.get(key)
  if (!entry) return null
  if (Date.now() > entry.expiresAt) {
    resultCache.delete(key)
    return null
  }
  return { ...entry.result }
}

function writeCache(key: string, result: LookupResult): void {
  if (resultCache.size >= RESULT_CACHE_MAX) {
    const oldest = resultCache.keys().next().value
    if (typeof oldest === 'string') resultCache.delete(oldest)
  }
  resultCache.set(key, { expiresAt: Date.now() + RESULT_CACHE_TTL_MS, result: { ...result } })
}

// ---------- pobieranie strony przez proxy (przeglądarka, bez backendu) ----------

type PageSource =
  | { kind: 'html'; html: string; baseUrl: string }
  | { kind: 'markdown'; text: string }

type PageAttempt = (signal: AbortSignal) => Promise<PageSource | null>

function normalizeCharset(charset: string): string {
  const cs = charset.trim().toLowerCase()
  if (!cs) return 'utf-8'
  if (cs === 'utf8' || cs === 'utf-8') return 'utf-8'
  if (cs === 'iso-8859-2' || cs === 'latin2' || cs === 'iso8859-2') return 'iso-8859-2'
  if (cs === 'windows-1250' || cs === 'cp1250') return 'windows-1250'
  if (cs === 'iso-8859-1' || cs === 'latin1') return 'windows-1252'
  return cs
}

function decodeHtmlBytes(buffer: ArrayBuffer, contentType: string): string {
  const bytes = new Uint8Array(buffer)
  let charset = ''
  const headerMatch = contentType.match(/charset\s*=\s*["']?([^;"'\s]+)/i)
  if (headerMatch) charset = headerMatch[1]
  if (!charset) {
    const headLen = Math.min(bytes.length, 4096)
    let head = ''
    for (let i = 0; i < headLen; i += 1) head += String.fromCharCode(bytes[i])
    const metaCharset = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([A-Za-z0-9._-]+)/i)
    if (metaCharset) charset = metaCharset[1]
  }
  const label = normalizeCharset(charset)
  try {
    return new TextDecoder(label).decode(bytes)
  } catch {
    try {
      return new TextDecoder('utf-8').decode(bytes)
    } catch {
      return ''
    }
  }
}

function looksLikeHtml(text: string): boolean {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  if (trimmed.length < 200) return false
  const lower = trimmed.slice(0, 30000).toLowerCase()
  if (/<title>\s*(?:4\d\d|5\d\d)\b/.test(lower)) return false
  if (/<title>\s*(?:error|internal server error|access denied|just a moment|forbidden)/i.test(lower)) {
    return false
  }
  const markers = ['<html', '<!doctype', '<head', '<meta', '<title', '<script']
  return markers.filter((marker) => lower.includes(marker)).length >= 2
}

async function fetchAllOriginsRaw(targetUrl: string, signal: AbortSignal): Promise<PageSource | null> {
  const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`
  const res = await fetch(proxyUrl, {
    method: 'GET',
    signal,
    headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
  })
  if (!res.ok) return null
  const contentType = res.headers.get('content-type') || ''
  if (/application\/json/i.test(contentType)) return null
  const buf = await res.arrayBuffer()
  if (buf.byteLength === 0 || buf.byteLength > MAX_HTML_BYTES) return null
  const html = decodeHtmlBytes(buf, contentType)
  if (!looksLikeHtml(html)) return null
  return { kind: 'html', html: html.slice(0, MAX_HTML_CHARS), baseUrl: targetUrl }
}

async function fetchAllOriginsGet(targetUrl: string, signal: AbortSignal): Promise<PageSource | null> {
  const proxyUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`
  const res = await fetch(proxyUrl, {
    method: 'GET',
    signal,
    headers: { Accept: 'application/json,text/plain,*/*;q=0.8' },
  })
  if (!res.ok) return null
  let json: any
  try {
    json = await res.json()
  } catch {
    return null
  }
  if (!json || typeof json !== 'object') return null
  const status = json.status
  if (status && typeof status === 'object') {
    const code = Number((status as Record<string, unknown>).http_code)
    if (Number.isFinite(code) && (code < 200 || code >= 300)) return null
  }
  const contents = typeof json.contents === 'string' ? json.contents : ''
  if (!looksLikeHtml(contents)) return null
  let baseUrl = targetUrl
  const finalUrl = status && typeof status === 'object' ? (status as Record<string, unknown>).url : ''
  if (typeof finalUrl === 'string' && finalUrl && isPublicHttpUrl(finalUrl)) {
    baseUrl = finalUrl
  }
  return { kind: 'html', html: contents.slice(0, MAX_HTML_CHARS), baseUrl }
}

async function fetchCodetabs(targetUrl: string, signal: AbortSignal): Promise<PageSource | null> {
  const proxyUrl = `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`
  const res = await fetch(proxyUrl, {
    method: 'GET',
    signal,
    headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
  })
  if (!res.ok) return null
  const contentType = res.headers.get('content-type') || ''
  if (/application\/json/i.test(contentType)) return null
  const buf = await res.arrayBuffer()
  if (buf.byteLength === 0 || buf.byteLength > MAX_HTML_BYTES) return null
  const html = decodeHtmlBytes(buf, contentType)
  if (!looksLikeHtml(html)) return null
  return { kind: 'html', html: html.slice(0, MAX_HTML_CHARS), baseUrl: targetUrl }
}

async function fetchJinaMarkdown(targetUrl: string, signal: AbortSignal): Promise<PageSource | null> {
  const proxyUrl = `https://r.jina.ai/${targetUrl}`
  const res = await fetch(proxyUrl, {
    method: 'GET',
    signal,
    headers: { Accept: 'text/plain,text/markdown,*/*;q=0.8' },
  })
  if (!res.ok) return null
  const text = await res.text()
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed.length < 60) return null
  if (/^(?:error code:|\{|<!doctype|<html)/i.test(trimmed)) return null
  const head = trimmed.slice(0, 1200).toLowerCase()
  if (!head.includes('title:') && !head.includes('markdown content') && !head.includes('# ')) {
    return null
  }
  return { kind: 'markdown', text: trimmed.slice(0, MAX_HTML_CHARS) }
}

/**
 * Odpytuje równolegle kilka źródeł. HTML (prawdziwe metadane strony) ma pierwszeństwo;
 * markdown z r.jina.ai jest akceptowany od razu tylko wtedy, gdy żadne proxy HTML nie
 * odpowie w krótkim oknie łaski (żeby nie czekać bez potrzeby na martwe proxy).
 */
function fetchPageSource(targetUrl: string): Promise<PageSource | null> {
  const attempts: PageAttempt[] = [
    (signal) => fetchAllOriginsRaw(targetUrl, signal),
    (signal) => fetchCodetabs(targetUrl, signal),
    (signal) => fetchAllOriginsGet(targetUrl, signal),
    (signal) => fetchJinaMarkdown(targetUrl, signal),
  ]

  return new Promise((resolve) => {
    let settled = false
    let pending = attempts.length
    let htmlWin: PageSource | null = null
    let markdownWin: PageSource | null = null
    let graceTimer: ReturnType<typeof setTimeout> | null = null
    const controllers: AbortController[] = []
    const timers: Array<ReturnType<typeof setTimeout>> = []

    const cleanup = () => {
      if (graceTimer) clearTimeout(graceTimer)
      graceTimer = null
      for (const timer of timers) clearTimeout(timer)
      for (const controller of controllers) {
        try {
          controller.abort()
        } catch {
          /* ignore */
        }
      }
    }

    const finish = (value: PageSource | null) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }

    const onSettled = (value: PageSource | null) => {
      if (settled) return
      pending -= 1
      if (value) {
        if (value.kind === 'html') {
          if (!htmlWin) htmlWin = value
          finish(htmlWin)
          return
        }
        if (!markdownWin) {
          markdownWin = value
          if (!htmlWin && !graceTimer) {
            graceTimer = setTimeout(() => {
              if (!settled) finish(htmlWin ?? markdownWin)
            }, JINA_GRACE_MS)
          }
        }
      }
      if (htmlWin) {
        finish(htmlWin)
        return
      }
      if (pending === 0) {
        finish(markdownWin)
      }
    }

    for (const attempt of attempts) {
      const controller = new AbortController()
      controllers.push(controller)
      const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS)
      timers.push(timer)
      Promise.resolve()
        .then(() => attempt(controller.signal))
        .then((value) => {
          clearTimeout(timer)
          onSettled(value)
        })
        .catch(() => {
          clearTimeout(timer)
          onSettled(null)
        })
    }
  })
}

async function fetchJson(url: string, timeoutMs = API_TIMEOUT_MS): Promise<any | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json,text/plain,*/*;q=0.8' },
    })
    if (!res.ok) return null
    const text = await res.text()
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

// ---------- dekodowanie encji / czyszczenie pól ----------

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '...',
  oacute: 'ó',
  Oacute: 'Ó',
  aacute: 'á',
  Aacute: 'Á',
  eacute: 'é',
  Eacute: 'É',
  iacute: 'í',
  Iacute: 'Í',
  ccedil: 'ç',
  Ccedil: 'Ç',
  uuml: 'ü',
  Uuml: 'Ü',
  ouml: 'ö',
  Ouml: 'Ö',
  auml: 'ä',
  Auml: 'Ä',
  szlig: 'ß',
  zacute: 'ź',
  Zacute: 'Ź',
  zdot: 'ż',
  Zdot: 'Ż',
  lstrok: 'ł',
  Lstrok: 'Ł',
  sacute: 'ś',
  Sacute: 'Ś',
  cacute: 'ć',
  Cacute: 'Ć',
  eogon: 'ę',
  Eogon: 'Ę',
  aogon: 'ą',
  Aogon: 'Ą',
  nacute: 'ń',
  Nacute: 'Ń',
}

function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const isHex = entity[1] === 'x' || entity[1] === 'X'
      const code = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10)
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code)
        } catch {
          return match
        }
      }
      return match
    }
    return NAMED_ENTITIES[entity] ?? NAMED_ENTITIES[entity.toLowerCase()] ?? match
  })
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const body = tag
    .replace(/^<\s*[a-zA-Z0-9:-]+/, '')
    .replace(/\/?>$/, '')
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  let match: RegExpExecArray | null
  while ((match = re.exec(body))) {
    attrs[match[1].toLowerCase()] = decodeEntities(
      match[2] ?? match[3] ?? match[4] ?? '',
    )
  }
  return attrs
}

// ---------- ISBN ----------

function normalizeIsbn(raw: string): string | undefined {
  const cleaned = raw.replace(/[^0-9Xx]/g, '').toUpperCase()
  if (/^97[89]\d{10}$/.test(cleaned)) return cleaned
  if (/^\d{9}[\dX]$/.test(cleaned)) {
    const core = '978' + cleaned.slice(0, 9)
    let sum = 0
    for (let i = 0; i < 12; i += 1) {
      sum += Number(core[i]) * (i % 2 === 0 ? 1 : 3)
    }
    const check = (10 - (sum % 10)) % 10
    return core + String(check)
  }
  return undefined
}

function findLabeledIsbn(input: string): string | undefined {
  if (!input) return undefined
  const re = /ISBN(?:-1[03])?\s*:?\s*([0-9Xx][0-9Xx\s-]{8,16})/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(input))) {
    const isbn = normalizeIsbn(match[1])
    if (isbn) return isbn
  }
  return undefined
}

function findIsbnInString(input: string): string | undefined {
  if (!input) return undefined
  const labeled = findLabeledIsbn(input)
  if (labeled) return labeled
  const re13 = /\b(97[89](?:[\s-]?\d){10})\b/g
  let match: RegExpExecArray | null
  while ((match = re13.exec(input))) {
    const isbn = normalizeIsbn(match[1])
    if (isbn) return isbn
  }
  return undefined
}

// ---------- czyszczenie pól ----------

function cleanAuthor(raw?: string): string | undefined {
  if (!raw) return undefined
  let value = decodeEntities(raw).replace(/\s+/g, ' ').trim()
  if (!value || /^https?:\/\//i.test(value)) return undefined
  if (/^autor nieznany$/i.test(value)) return 'autor nieznany'
  value = value.replace(/^(?:autor(?:zy)?|author|by|written by)\s*:?\s+/i, '')
  value = value.replace(/\s*[|]\s*.*$/, '').trim()
  value = value.replace(/[;,]\s*$/, '').trim()
  return value || undefined
}

function joinAuthors(values: Array<string | undefined>): string | undefined {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const cleaned = cleanAuthor(value)
    if (!cleaned) continue
    for (const part of cleaned.split(/\s*;\s*/)) {
      const name = part.trim()
      if (!name || seen.has(name.toLowerCase())) continue
      seen.add(name.toLowerCase())
      out.push(name)
    }
  }
  return out.length > 0 ? out.join(', ') : undefined
}

function cleanTitle(raw?: string): string | undefined {
  if (!raw) return undefined
  let title = decodeEntities(raw).replace(/\s+/g, ' ').trim()
  if (!title) return undefined
  title = title.replace(/^(?:tytuł|title)\s*:\s*/i, '')
  const suffixSites =
    /\s*[|\-\u2013\u2014]\s*(?:Empik(?:\.com|\.pl)?|Lubimyczytać(?:\.pl)?|Lubimyczytac\.pl|Goodreads|Amazon(?:\.pl)?|Merlin\.pl|TaniaKsiazka\.pl|Booklips\.pl|Księgarnia[^|]*|Kup książkę.*|Wydawnictwo[^|]*|Google\s+(?:Książki|Books)|Książka w Empik)\s*$/i
  title = title.replace(suffixSites, '')
  title = title.replace(
    /\s*[|\-\u2013\u2014]\s*[^|]{0,80}(?:kup książkę|księgarnia|empik|lubimyczytać)[^|]*$/i,
    '',
  )
  title = title.replace(/\s*[,|-]\s*kup książkę.*$/i, '')
  title = title.replace(/\s*\|\s*[^|]{1,60}$/, '')
  title = title.replace(/\s+/g, ' ').trim()
  return title || undefined
}

function cleanDescription(raw?: string): string | undefined {
  if (!raw) return undefined
  let value = decodeEntities(raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!value) return undefined
  if (value.length > 600) {
    value = value.slice(0, 597).trimEnd() + '...'
  }
  return value
}

function resolveUrl(candidate: string | undefined, base: string): string | undefined {
  if (!candidate) return undefined
  let value = decodeEntities(candidate).trim()
  if (!value) return undefined
  if (value.startsWith('//')) value = `https:${value}`
  try {
    const url = new URL(value, base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    // Okładki w przeglądarce/cloudzie muszą być https (brak mixed content).
    if (url.protocol === 'http:') url.protocol = 'https:'
    return url.toString()
  } catch {
    return undefined
  }
}

// ---------- parsowanie HTML ----------

interface Candidate {
  title?: string
  author?: string
  description?: string
  coverUrl?: string
  isbn?: string
  source: string
  weight: number
  bookEvidence?: boolean
}

function extractMetaTags(html: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const re = /<meta\b[^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html))) {
    const attrs = parseAttributes(match[0])
    const key = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase()
    const content = attrs.content
    if (!key || !content) continue
    ;(out[key] ??= []).push(content)
  }
  return out
}

function extractTitleTag(html: string): string | undefined {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  return match ? decodeEntities(match[1]).replace(/\s+/g, ' ').trim() : undefined
}

function extractCanonical(html: string): string | undefined {
  const re = /<link\b[^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html))) {
    const attrs = parseAttributes(match[0])
    const rel = (attrs.rel || '').toLowerCase()
    if (rel.split(/\s+/).includes('canonical') && attrs.href) return attrs.href
  }
  return undefined
}

function asStringValue(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || undefined
  }
  if (typeof value === 'number') return String(value)
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>
    return asStringValue(obj.name ?? obj.value ?? obj['@value'])
  }
  return undefined
}

function extractAuthorValue(value: unknown): string | undefined {
  if (typeof value === 'string') return cleanAuthor(value)
  if (Array.isArray(value)) {
    return joinAuthors(value.map((item) => extractAuthorValue(item)))
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (obj.name !== undefined) return extractAuthorValue(obj.name)
    if (obj.alternateName !== undefined) return extractAuthorValue(obj.alternateName)
  }
  return undefined
}

function extractImageValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractImageValue(item)
      if (found) return found
    }
    return undefined
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    for (const key of ['url', 'contentUrl', 'thumbnailUrl', '@id']) {
      const found = extractImageValue(obj[key])
      if (found) return found
    }
  }
  return undefined
}

function extractIsbnFromNode(node: Record<string, unknown>): string | undefined {
  for (const key of ['isbn', 'isbn13', 'isbn10', 'gtin13']) {
    const raw = asStringValue(node[key])
    if (raw) {
      const isbn = normalizeIsbn(raw)
      if (isbn) return isbn
    }
  }
  const identifier = node.identifier
  if (Array.isArray(identifier)) {
    for (const item of identifier) {
      const found = extractIsbnFromNode(
        typeof item === 'object' && item
          ? (item as Record<string, unknown>)
          : { isbn: item },
      )
      if (found) return found
    }
  } else if (identifier && typeof identifier === 'object') {
    const idObj = identifier as Record<string, unknown>
    const idVal = asStringValue(idObj.value ?? idObj.identifier)
    if (idVal) {
      const fromVal = normalizeIsbn(idVal) ?? findIsbnInString(idVal)
      if (fromVal) return fromVal
    }
    const found = extractIsbnFromNode(idObj)
    if (found) return found
  } else if (typeof identifier === 'string') {
    return normalizeIsbn(identifier) ?? findIsbnInString(identifier)
  }
  return undefined
}

const BOOK_TYPE_HINTS = ['book', 'product']

function collectJsonLdCandidates(node: unknown, baseUrl: string, out: Candidate[], depth = 0): void {
  if (depth > 8 || node === null || node === undefined) return
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdCandidates(item, baseUrl, out, depth + 1)
    return
  }
  if (typeof node !== 'object') return
  const obj = node as Record<string, unknown>

  if (obj['@graph'] !== undefined) {
    collectJsonLdCandidates(obj['@graph'], baseUrl, out, depth + 1)
  }

  const rawTypes = obj['@type']
  const types = (Array.isArray(rawTypes) ? rawTypes : [rawTypes])
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.toLowerCase())
  const hasBookType = types.some((t) => BOOK_TYPE_HINTS.some((hint) => t.includes(hint)))
  const typeLooksLikeBook =
    hasBookType ||
    (Boolean(obj.author) && Boolean(obj.isbn || obj.isbn13 || obj.identifier)) ||
    Boolean(obj.isbn || obj.isbn13 || obj.isbn10)

  const title = asStringValue(obj.name ?? obj.headline)
  if (typeLooksLikeBook && title) {
    const description = asStringValue(obj.description)
    const coverRaw = extractImageValue(obj.image ?? obj.thumbnailUrl)
    out.push({
      title: cleanTitle(title),
      author: extractAuthorValue(obj.author ?? obj.creator),
      description: cleanDescription(description),
      coverUrl: resolveUrl(coverRaw, baseUrl),
      isbn: extractIsbnFromNode(obj),
      source: 'jsonld',
      weight: 95,
      bookEvidence: hasBookType,
    })
  }

  for (const [key, value] of Object.entries(obj)) {
    if (
      key === '@graph' ||
      key === 'author' ||
      key === 'creator' ||
      key === 'image' ||
      key === 'offers' ||
      key === 'aggregateRating' ||
      key === 'review'
    ) {
      continue
    }
    if (value && typeof value === 'object') {
      collectJsonLdCandidates(value, baseUrl, out, depth + 1)
    }
  }
}

function extractJsonLdNodes(html: string): unknown[] {
  const nodes: unknown[] = []
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html))) {
    const attrs = parseAttributes(`<script ${match[1]}>`)
    const type = (attrs.type || '').toLowerCase()
    if (!type.includes('application/ld+json')) continue
    let raw = match[2].trim()
    raw = raw.replace(/^<!--/, '').replace(/-->$/, '').trim()
    if (!raw) continue
    try {
      nodes.push(JSON.parse(raw))
    } catch {
      /* pomijamy uszkodzony JSON-LD */
    }
  }
  return nodes
}

function parsePageCandidates(html: string, pageUrl: string): Candidate[] {
  const candidates: Candidate[] = []
  const meta = extractMetaTags(html)
  const firstMeta = (key: string): string | undefined => meta[key]?.[0]

  for (const node of extractJsonLdNodes(html)) {
    collectJsonLdCandidates(node, pageUrl, candidates)
  }

  const authorValues = [
    ...(meta['book:author'] ?? []),
    ...(meta['books:author'] ?? []),
    ...(meta['article:author'] ?? []),
    ...(meta['product:author'] ?? []),
    ...(meta['author'] ?? []),
  ]
  const ogCoverRaw =
    firstMeta('og:image') ??
    firstMeta('og:image:secure_url') ??
    firstMeta('og:image:url') ??
    firstMeta('twitter:image') ??
    firstMeta('twitter:image:src')
  const ogTitleRaw = firstMeta('og:title') ?? firstMeta('twitter:title')
  const ogDescRaw =
    firstMeta('og:description') ??
    firstMeta('twitter:description') ??
    firstMeta('description')
  const ogIsbnRaw = [
    ...(meta['isbn'] ?? []),
    ...(meta['book:isbn'] ?? []),
    ...(meta['books:isbn'] ?? []),
  ].join(' ')
  const ogType = (firstMeta('og:type') ?? '').toLowerCase()
  const ogBookType = ogType.includes('book')
  const hasBookAuthorMeta =
    Boolean(meta['book:author']?.length) || Boolean(meta['books:author']?.length)

  const titleTag = extractTitleTag(html)
  const canonical = extractCanonical(html)

  const embeddedAuthorMatch =
    html.match(/"author"\s*:\s*\[\s*"([^"]{2,160})"/i) ??
    html.match(/"authors"\s*:\s*\[\s*"([^"]{2,160})"/i)
  const embeddedAuthor = embeddedAuthorMatch ? cleanAuthor(embeddedAuthorMatch[1]) : undefined

  const descAuthorMatch = ogDescRaw?.match(/\bautorstwa\s+([^,.;]{2,80})/i)
  const descAuthorEnMatch = ogDescRaw?.match(
    /\bby\s+([A-Z\p{L}][\p{L}.'-]+(?:\s+[A-Z\p{L}][\p{L}.'-]+){0,3})/u,
  )
  const descAuthor = cleanAuthor(descAuthorMatch?.[1] ?? descAuthorEnMatch?.[1])

  const googleTitleMatch = titleTag?.match(
    /^(.+?)\s+-\s+(.+?)\s+-\s+Google\s+(?:Książki|Books)\s*$/i,
  )
  const googleTitleAuthor = cleanAuthor(googleTitleMatch?.[2])

  if (
    ogTitleRaw ||
    authorValues.length > 0 ||
    ogDescRaw ||
    ogCoverRaw ||
    ogIsbnRaw ||
    ogBookType ||
    hasBookAuthorMeta
  ) {
    candidates.push({
      title: cleanTitle(ogTitleRaw),
      author:
        joinAuthors(authorValues) ??
        embeddedAuthor ??
        googleTitleAuthor ??
        descAuthor,
      description: cleanDescription(ogDescRaw),
      coverUrl: resolveUrl(ogCoverRaw, pageUrl),
      isbn: findIsbnInString(ogIsbnRaw),
      source: 'og',
      weight: 60,
      bookEvidence: ogBookType || hasBookAuthorMeta,
    })
  }

  if (embeddedAuthor || googleTitleAuthor || descAuthor) {
    candidates.push({
      title: googleTitleMatch ? cleanTitle(googleTitleMatch[1]) : undefined,
      author: googleTitleAuthor ?? embeddedAuthor ?? descAuthor,
      source: 'embedded',
      weight: 55,
    })
  }

  candidates.push({
    title: cleanTitle(titleTag),
    description: cleanDescription(firstMeta('description')),
    isbn: canonical ? findIsbnInString(canonical) : undefined,
    source: 'title',
    weight: 15,
  })

  return candidates
}

// ---------- parsowanie markdown (r.jina.ai) ----------

function extractMarkdownDescription(text: string): string | undefined {
  const marker = /Powyższy opis pochodzi od wydawcy/i.exec(text)
  if (!marker) return undefined
  const before = text.slice(0, marker.index)
  const buyIdx = before.lastIndexOf('Kup książkę')
  if (buyIdx < 0) return undefined
  const lineEnd = before.indexOf('\n', buyIdx)
  const raw = before.slice(lineEnd >= 0 ? lineEnd + 1 : buyIdx).trim()
  if (!raw) return undefined
  const cleaned = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned || cleaned.length < 20) return undefined
  return cleanDescription(cleaned)
}

function parseMarkdownCandidates(text: string, pageUrl: string): Candidate[] {
  const out: Candidate[] = []
  const titleLine = text.match(/^Title:\s*(.+)$/m)?.[1]?.trim() ?? ''
  const heading = text.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? ''

  let titleRaw = heading || titleLine
  let author: string | undefined

  const authorFromAlt = text.match(/Okładka książki[^\n]*?autorstwa\s+([^\]\n]+)/i)?.[1]
  if (authorFromAlt) author = cleanAuthor(authorFromAlt)

  if (!author) {
    const authorLink =
      text.match(
        /\[(?:!\[[^\]]*\]\([^)]*\))?([^\]\n]{2,80})\]\(https?:\/\/[^)\s]*(?:\/autor(?:zy)?|\/authors?)\/[^)\s]+\)/i,
      )?.[1]
    if (authorLink) author = cleanAuthor(authorLink)
  }

  if (titleLine) {
    const parts = titleLine.split(/\s+\|\s+/)
    if (parts.length >= 2) {
      const last = parts[parts.length - 1].trim()
      const siteLike =
        /^(?:empik|lubimyczytać|lubimyczytac|goodreads|amazon|merlin|taniaksiazka|booklips|google|książka|ksiazka|księgarnia|ksiegarnia|wydawnictwo|inbook|czytam|woblink)/i.test(
          last,
        ) || /\b(?:książka w|kup książkę|opinie|oceny|ceny)\b/i.test(last)
      const looksLikePerson =
        last.length <= 80 &&
        !/\d/.test(last) &&
        !/[|]/.test(last) &&
        /^[\p{L}][\p{L}\s.'’-]*$/u.test(last)
      if (!siteLike && looksLikePerson) {
        if (!author) author = cleanAuthor(last)
        if (heading) titleRaw = heading
      }
    }
    if (!titleRaw) titleRaw = titleLine
  }

  let isLubimyczytac = false
  try {
    isLubimyczytac = /(^|\.)lubimyczytac\.pl$/i.test(new URL(pageUrl).hostname)
  } catch {
    isLubimyczytac = false
  }
  if (!author && isLubimyczytac && titleLine.includes('|')) {
    const parts = titleLine.split(/\s+\|\s+/)
    if (parts.length >= 2) author = cleanAuthor(parts[parts.length - 1])
  }

  const images: Array<{ alt: string; src: string; width: number }> = []
  const imageRe = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g
  let imageMatch: RegExpExecArray | null
  while ((imageMatch = imageRe.exec(text))) {
    const alt = imageMatch[1] || ''
    const src = imageMatch[2] || ''
    const dims = src.match(/-(\d+)x(\d+)\.[a-z]{3,4}(?:$|\?)/i)
    images.push({ alt, src, width: dims ? Number(dims[1]) : 0 })
  }

  let coverUrl: string | undefined
  const bookCovers = images.filter((img) => /okładka książki/i.test(img.alt))
  if (bookCovers.length > 0) {
    bookCovers.sort((a, b) => b.width - a.width)
    coverUrl = resolveUrl(bookCovers[0].src, pageUrl)
  }
  if (!coverUrl) {
    const candidates = images
      .filter(
        (img) =>
          /cover|okładk/i.test(img.alt) || /\/(?:upload\/books|covers?)\//i.test(img.src),
      )
      .sort((a, b) => b.width - a.width)
    for (const img of candidates) {
      coverUrl = resolveUrl(img.src, pageUrl)
      if (coverUrl) break
    }
  }

  const isbn = findLabeledIsbn(text)
  const description = isLubimyczytac ? extractMarkdownDescription(text) : undefined
  const title = cleanTitle(titleRaw)
  if (title || author) {
    out.push({
      title,
      author,
      description,
      coverUrl,
      isbn,
      source: 'jina',
      weight: 94,
      bookEvidence: Boolean(author || isbn),
    })
  }
  return out
}

// ---------- API zewnętrzne (OpenLibrary / Google Books, CORS) ----------

function candidateFromGoogleVolume(
  volume: any,
  fallbackIsbn?: string,
): Candidate | undefined {
  if (!volume || typeof volume !== 'object') return undefined
  const info = volume.volumeInfo ?? volume
  const titleRaw = asStringValue(info.title)
  if (!titleRaw) return undefined
  const authors = Array.isArray(info.authors)
    ? joinAuthors(info.authors.map((a: unknown) => (typeof a === 'string' ? a : undefined)))
    : undefined
  const images = info.imageLinks ?? {}
  const coverRaw =
    images.extraLarge ||
    images.large ||
    images.medium ||
    images.small ||
    images.thumbnail ||
    images.smallThumbnail
  let isbn: string | undefined
  if (Array.isArray(info.industryIdentifiers)) {
    for (const ident of info.industryIdentifiers) {
      if (!ident || typeof ident !== 'object') continue
      if (String(ident.type || '').includes('ISBN')) {
        const normalized = normalizeIsbn(String(ident.identifier ?? ''))
        if (normalized) {
          isbn = normalized
          if (String(ident.type).includes('13')) break
        }
      }
    }
  }
  return {
    title: cleanTitle(titleRaw),
    author: authors,
    description: cleanDescription(asStringValue(info.description)),
    coverUrl: resolveUrl(asStringValue(coverRaw), 'https://books.google.com/'),
    isbn: isbn ?? fallbackIsbn,
    source: 'googlebooks',
    weight: 92,
  }
}

async function lookupGoogleBooksById(id: string): Promise<Candidate[]> {
  const json = await fetchJson(
    `https://www.googleapis.com/books/v1/volumes/${encodeURIComponent(id)}`,
  )
  if (!json) return []
  const candidate = candidateFromGoogleVolume(json)
  return candidate ? [candidate] : []
}

async function lookupGoogleBooksByIsbn(isbn: string): Promise<Candidate[]> {
  const json = await fetchJson(
    `https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(isbn)}`,
  )
  const items = Array.isArray(json?.items) ? json.items : []
  const out: Candidate[] = []
  for (const item of items.slice(0, 3)) {
    const candidate = candidateFromGoogleVolume(item?.volumeInfo, isbn)
    if (candidate) out.push(candidate)
  }
  return out
}

async function lookupGoogleBooksByQuery(query: string): Promise<Candidate[]> {
  const json = await fetchJson(
    `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=3`,
  )
  const items = Array.isArray(json?.items) ? json.items : []
  const out: Candidate[] = []
  for (const item of items.slice(0, 3)) {
    const candidate = candidateFromGoogleVolume(item, undefined)
    if (candidate) out.push(candidate)
  }
  return out
}

function candidateFromOpenLibraryData(data: any): Candidate | undefined {
  if (!data || typeof data !== 'object') return undefined
  const titleRaw = asStringValue(data.title)
  if (!titleRaw && !data.by_statement) return undefined
  const authors = Array.isArray(data.authors)
    ? joinAuthors(
        data.authors.map((a: any) =>
          typeof a === 'string' ? a : asStringValue(a?.name),
        ),
      )
    : undefined
  const author = authors ?? cleanAuthor(asStringValue(data.by_statement))
  const coverRaw =
    data.cover?.large ||
    data.cover?.medium ||
    data.cover?.small ||
    (Array.isArray(data.covers) && typeof data.covers[0] === 'number' && data.covers[0] > 0
      ? `https://covers.openlibrary.org/b/id/${data.covers[0]}-L.jpg`
      : undefined)
  const isbnRaw =
    (Array.isArray(data.isbn_13) ? data.isbn_13[0] : data.isbn_13) ??
    (Array.isArray(data.isbn_10) ? data.isbn_10[0] : data.isbn_10)
  return {
    title: cleanTitle(titleRaw ?? asStringValue(data.by_statement)),
    author,
    description: cleanDescription(asStringValue(data.description)),
    coverUrl: resolveUrl(asStringValue(coverRaw), 'https://openlibrary.org/'),
    isbn: isbnRaw ? normalizeIsbn(String(isbnRaw)) : undefined,
    source: 'openlibrary',
    weight: 90,
  }
}

async function openLibraryAuthorName(key: string): Promise<string | undefined> {
  if (!key) return undefined
  const path = key.startsWith('/') ? key : `/authors/${key}`
  const json = await fetchJson(`https://openlibrary.org${path}.json`)
  return cleanAuthor(asStringValue(json?.name))
}

async function lookupOpenLibraryWork(olid: string): Promise<Candidate[]> {
  const work = await fetchJson(`https://openlibrary.org/works/${encodeURIComponent(olid)}.json`)
  if (!work) return []
  const authorKeys: string[] = Array.isArray(work.authors)
    ? work.authors
        .map((a: any) => asStringValue(a?.author?.key) ?? asStringValue(a?.key))
        .filter((k: unknown): k is string => Boolean(k))
    : []
  const authorNames = await Promise.all(
    authorKeys.slice(0, 3).map((key) => openLibraryAuthorName(key)),
  )
  const coverId = Array.isArray(work.covers)
    ? work.covers.find((c: unknown) => typeof c === 'number' && c > 0)
    : undefined
  const candidate: Candidate = {
    title: cleanTitle(asStringValue(work.title)),
    author: joinAuthors(authorNames),
    description: cleanDescription(asStringValue(work.description)),
    coverUrl:
      typeof coverId === 'number'
        ? `https://covers.openlibrary.org/b/id/${coverId}-L.jpg`
        : undefined,
    source: 'openlibrary',
    weight: 90,
  }
  return candidate.title || candidate.author ? [candidate] : []
}

async function lookupOpenLibraryBook(olid: string): Promise<Candidate[]> {
  const out: Candidate[] = []
  const apiUrl = `https://openlibrary.org/api/books?bibkeys=OLID:${encodeURIComponent(olid)}&format=json&jscmd=data`
  const json = await fetchJson(apiUrl)
  const data = json?.[`OLID:${olid}`]
  if (data) {
    const candidate = candidateFromOpenLibraryData(data)
    if (candidate) out.push(candidate)
  }
  const edition = await fetchJson(
    `https://openlibrary.org/books/${encodeURIComponent(olid)}.json`,
  )
  if (edition) {
    const candidate = candidateFromOpenLibraryData(edition)
    if (candidate) out.push(candidate)
    if (Array.isArray(edition.works)) {
      for (const work of edition.works.slice(0, 1)) {
        const key = asStringValue(work?.key)
        const workMatch = key?.match(/\/works\/(OL\d+[A-Z]+)/i) ?? key?.match(/(OL\d+[A-Z]+)/i)
        if (workMatch) {
          const workCandidates = await lookupOpenLibraryWork(workMatch[1].toUpperCase())
          out.push(...workCandidates)
        }
      }
    }
  }
  return out
}

async function lookupOpenLibraryByIsbn(isbn: string): Promise<Candidate[]> {
  const out: Candidate[] = []
  const apiUrl = `https://openlibrary.org/api/books?bibkeys=ISBN:${encodeURIComponent(isbn)}&format=json&jscmd=data`
  const searchUrl = `https://openlibrary.org/search.json?q=isbn:${encodeURIComponent(isbn)}&limit=1&fields=key,title,author_name,cover_i`
  const [json, search] = await Promise.all([fetchJson(apiUrl), fetchJson(searchUrl)])
  const data = json?.[`ISBN:${isbn}`]
  if (data) {
    const candidate = candidateFromOpenLibraryData(data)
    if (candidate) out.push(candidate)
  }
  const doc = Array.isArray(search?.docs) ? search.docs[0] : undefined
  const hasRich = () =>
    out.some((c) => Boolean(c.author)) && out.some((c) => Boolean(c.coverUrl || c.description))
  if (doc) {
    const title = cleanTitle(asStringValue(doc.title))
    const author = Array.isArray(doc.author_name)
      ? joinAuthors(doc.author_name.map((a: unknown) => String(a)))
      : undefined
    const coverUrl =
      typeof doc.cover_i === 'number' && doc.cover_i > 0
        ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`
        : undefined
    if (!hasRich() && (title || author)) {
      out.push({ title, author, coverUrl, source: 'openlibrary', weight: 90 })
    }
    const workKey = asStringValue(doc.key)
    const workMatch = workKey?.match(/(OL\d+[A-Z]+)/i)
    if (workMatch) {
      const work = await fetchJson(
        `https://openlibrary.org/works/${workMatch[1].toUpperCase()}.json`,
      )
      if (work) {
        const description = cleanDescription(asStringValue(work.description))
        const coverId = Array.isArray(work.covers)
          ? work.covers.find((c: unknown) => typeof c === 'number' && c > 0)
          : undefined
        const workCover =
          typeof coverId === 'number'
            ? `https://covers.openlibrary.org/b/id/${coverId}-L.jpg`
            : undefined
        if (description || workCover) {
          out.push({
            title,
            author,
            description,
            coverUrl: workCover ?? coverUrl,
            source: 'openlibrary',
            weight: 89,
          })
        }
      }
    }
  }
  return out
}

async function lookupOpenLibraryByQuery(query: string): Promise<Candidate[]> {
  const json = await fetchJson(
    `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=5&fields=key,title,author_name,cover_i`,
  )
  const docs: any[] = Array.isArray(json?.docs) ? json.docs : []
  if (docs.length === 0) return []
  const doc =
    docs.find(
      (item) =>
        !/^(?:summary|study guide|analysis|quicklet|cliffsnotes|sparknotes)\b/i.test(
          String(item?.title ?? ''),
        ),
    ) ?? docs[0]

  const title = cleanTitle(asStringValue(doc.title))
  const author = Array.isArray(doc.author_name)
    ? joinAuthors(doc.author_name.map((a: unknown) => String(a ?? '')))
    : undefined
  const coverUrl =
    typeof doc.cover_i === 'number' && doc.cover_i > 0
      ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`
      : undefined
  const out: Candidate[] = []
  if (title || author) {
    out.push({ title, author, coverUrl, source: 'openlibrary', weight: 90 })
  }

  const workKey = asStringValue(doc.key)
  const workMatch = workKey?.match(/(OL\d+[A-Z]+)/i)
  if (workMatch) {
    const work = await fetchJson(
      `https://openlibrary.org/works/${workMatch[1].toUpperCase()}.json`,
    )
    if (work) {
      const description = cleanDescription(asStringValue(work.description))
      const coverId = Array.isArray(work.covers)
        ? work.covers.find((c: unknown) => typeof c === 'number' && c > 0)
        : undefined
      const workCover =
        typeof coverId === 'number'
          ? `https://covers.openlibrary.org/b/id/${coverId}-L.jpg`
          : undefined
      if (description || workCover) {
        out.push({
          title,
          author,
          description,
          coverUrl: workCover ?? coverUrl,
          source: 'openlibrary',
          weight: 89,
        })
      }
    }
  }
  return out
}

async function lookupByIsbn(rawIsbn: string): Promise<Candidate[]> {
  const isbn = normalizeIsbn(rawIsbn)
  if (!isbn) return []
  const [google, openLibrary] = await Promise.all([
    lookupGoogleBooksByIsbn(isbn),
    lookupOpenLibraryByIsbn(isbn),
  ])
  return [...google, ...openLibrary]
}

// ---------- URL-e specjalne (OpenLibrary, Google Books, ISBN w URL) ----------

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

async function lookupSpecialUrl(url: URL): Promise<Candidate[]> {
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const pathname = url.pathname
  const decodedUrl = safeDecodeURIComponent(url.toString())

  if (host === 'openlibrary.org' || host.endsWith('.openlibrary.org')) {
    const isbnPath = pathname.match(/\/isbn\/([^/?#]+)/i)
    if (isbnPath) {
      const text = safeDecodeURIComponent(isbnPath[1])
      const isbn = normalizeIsbn(text) ?? findIsbnInString(text)
      if (isbn) {
        const candidates = await lookupByIsbn(isbn)
        if (candidates.length > 0) return candidates
      }
    }
    const bookMatch = pathname.match(/\/books\/(OL\d+[A-Z]+)/i)
    if (bookMatch) {
      const candidates = await lookupOpenLibraryBook(bookMatch[1].toUpperCase())
      if (candidates.length > 0) return candidates
    }
    const workMatch = pathname.match(/\/works\/(OL\d+[A-Z]+)/i)
    if (workMatch) {
      const candidates = await lookupOpenLibraryWork(workMatch[1].toUpperCase())
      if (candidates.length > 0) return candidates
    }
  }

  if (
    /(^|\.)books\.google\./i.test(host) ||
    host === 'books.google.com' ||
    host === 'books.google.pl' ||
    (/(^|\.)google\.[a-z.]+$/i.test(host) && pathname.includes('/books'))
  ) {
    let id =
      url.searchParams.get('id') ??
      url.searchParams.get('volumeid') ??
      pathname.match(/\/books\/(?:about\/)?([A-Za-z0-9_-]{8,})\/?/)?.[1] ??
      null
    if (id === 'edition') id = null
    if (!id && /\/books\/edition\//i.test(pathname)) {
      const tail = pathname.split('/').filter(Boolean)
      const candidateId = tail[tail.length - 1]
      if (candidateId && /^[A-Za-z0-9_-]{8,}$/.test(candidateId) && candidateId !== '_') {
        id = candidateId
      }
    }
    if (id) {
      const candidates = await lookupGoogleBooksById(id)
      if (candidates.length > 0) return candidates
    }
  }

  if (host === 'www.googleapis.com' && pathname.startsWith('/books/v1/volumes/')) {
    const id = pathname.slice('/books/v1/volumes/'.length).split('/')[0]
    if (id) {
      const candidates = await lookupGoogleBooksById(safeDecodeURIComponent(id))
      if (candidates.length > 0) return candidates
    }
  }

  const isbnInUrl = findIsbnInString(decodedUrl)
  if (isbnInUrl) {
    const candidates = await lookupByIsbn(isbnInUrl)
    if (candidates.length > 0) return candidates
  }
  return []
}

// ---------- fallback: slug z URL -> OpenLibrary / Google Books ----------

function extractSlugQuery(url: URL): string | undefined {
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const segments = url.pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => safeDecodeURIComponent(segment))
  let raw: string | undefined

  if (/(^|\.)lubimyczytac\.pl$/.test(host)) {
    const idx = segments.findIndex((segment) => segment.toLowerCase() === 'ksiazka')
    if (idx >= 0) {
      raw = segments
        .slice(idx + 1)
        .find((segment) => !/^\d+$/.test(segment) && /[a-ząćęłńóśźż]/i.test(segment))
    }
  } else if (/(^|\.)empik\.com$/.test(host)) {
    raw = segments.find(
      (segment) =>
        /,\s*ksiazka-p$/i.test(segment) ||
        /-p\d{5,}(?:,|$)/i.test(segment) ||
        /,ksiazka-p$/i.test(segment),
    )
  } else if (host === 'openlibrary.org' || host.endsWith('.openlibrary.org')) {
    return undefined
  }

  if (!raw) {
    const generic = new Set([
      'ksiazka',
      'ksiazki',
      'book',
      'books',
      'product',
      'products',
      'sklep',
      'store',
      'katalog',
      'lista',
      'autor',
      'authors',
      'author',
      'isbn',
      'szukaj',
      'search',
      'details',
      'detail',
      'p',
    ])
    const ranked = segments
      .map((segment) => segment.replace(/\.(?:html?|php|aspx?)$/i, ''))
      .filter((segment) => {
        const lower = segment.toLowerCase()
        if (lower.length < 4 || generic.has(lower) || /^\d+$/.test(lower)) return false
        return /[a-ząćęłńóśźż]/i.test(lower)
      })
      .sort((a, b) => b.length - a.length)
    raw = ranked[0]
  }
  if (!raw) return undefined

  let text = raw
    .replace(/\.(?:html?|php|aspx?)$/i, '')
    .replace(/,\s*ksiazka-p$/i, '')
    .replace(/,\s*p\d{5,}.*$/i, '')
    .replace(/,\d{5,}.*$/, '')
    .replace(/-p\d{5,}.*$/i, '')
    .replace(/[-_+.,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length < 3) return undefined
  if (text.length > 140) text = text.slice(0, 140).trim()
  return text
}

async function lookupBySlugQuery(query: string): Promise<Candidate[]> {
  const [openLibrary, google] = await Promise.all([
    lookupOpenLibraryByQuery(query),
    lookupGoogleBooksByQuery(query),
  ])
  return [...openLibrary, ...google]
}

async function lookupFallbackFromUrl(url: URL): Promise<Candidate[]> {
  const out: Candidate[] = []
  const isbn = findIsbnInString(safeDecodeURIComponent(url.toString()))
  const slugQuery = extractSlugQuery(url)
  const tasks: Array<Promise<Candidate[]>> = []
  if (isbn) tasks.push(lookupByIsbn(isbn))
  if (slugQuery) tasks.push(lookupBySlugQuery(slugQuery))
  if (tasks.length === 0) return out
  const results = await Promise.all(tasks)
  for (const list of results) out.push(...list)
  return out
}

// ---------- scalanie wyniku ----------

type MergeField = 'title' | 'author' | 'description' | 'coverUrl' | 'isbn'

function pickBest(
  candidates: Candidate[],
  field: MergeField,
): { value?: string; source?: string } {
  let best: { value: string; source: string; weight: number } | undefined
  for (const candidate of candidates) {
    const value = candidate[field]
    if (typeof value !== 'string' || !value.trim()) continue
    if (!best || candidate.weight > best.weight) {
      best = { value: value.trim(), source: candidate.source, weight: candidate.weight }
    }
  }
  return best ? { value: best.value, source: best.source } : {}
}

function buildResult(candidates: Candidate[]): LookupResult {
  const titlePick = pickBest(candidates, 'title')
  const authorPick = pickBest(candidates, 'author')
  const descriptionPick = pickBest(candidates, 'description')
  const isbnPick = pickBest(candidates, 'isbn')

  const title = cleanTitle(titlePick.value) ?? ''
  const author = cleanAuthor(authorPick.value) ?? ''
  const isbnCandidate = isbnPick.value
    ? normalizeIsbn(isbnPick.value) ?? isbnPick.value
    : undefined
  const hasBookSignal =
    Boolean(author) ||
    Boolean(isbnCandidate) ||
    candidates.some((c) => c.bookEvidence) ||
    candidates.some(
      (c) =>
        c.source === 'openlibrary' ||
        c.source === 'googlebooks' ||
        c.source === 'isbn',
    )
  if ((!title && !author) || !hasBookSignal) {
    throw new BookLookupError(422, LOOKUP_PARSE_ERROR_MESSAGE)
  }

  const usedSources = new Set<string>()
  for (const pick of [titlePick, authorPick, descriptionPick, isbnPick]) {
    if (pick.source) usedSources.add(pick.source)
  }

  let coverUrl: string | undefined
  let coverSource: string | undefined
  for (const candidate of [...candidates].sort((a, b) => b.weight - a.weight)) {
    if (!candidate.coverUrl) continue
    try {
      parsePublicUrl(candidate.coverUrl)
    } catch {
      continue
    }
    if (/^https:\/\//i.test(candidate.coverUrl)) {
      coverUrl = candidate.coverUrl
      coverSource = candidate.source
      break
    }
  }
  if (coverSource) usedSources.add('cover')

  const description = cleanDescription(descriptionPick.value)
  const isbn = isbnCandidate

  const result: LookupResult = {
    title,
    author,
    ...(coverUrl ? { coverUrl } : {}),
    ...(description ? { description } : {}),
    ...(isbn ? { isbn } : {}),
  }
  if (usedSources.size > 0) result.source = Array.from(usedSources).join('+')
  return result
}

// ---------- główna funkcja ----------

/**
 * Lookup książki po linku w całości po stronie przeglądarki (cloud / telefon, bez backendu).
 * Najpierw sprawdza URL-e specjalne (OpenLibrary, Google Books, ISBN), potem pobiera stronę
 * przez publiczne proxy z fallbackiem na slug z URL -> OpenLibrary / Google Books.
 */
export async function lookupBookUrlClient(rawUrl: string): Promise<LookupResult> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new BookLookupError(400, INVALID_URL_MESSAGE)
  }
  const url = parsePublicUrl(rawUrl.trim())
  const target = new URL(url.toString())
  target.hash = ''
  const cacheKey = target.toString()
  const cached = readCache(cacheKey)
  if (cached) return cached

  const candidates: Candidate[] = []
  let handled = false

  try {
    const special = await lookupSpecialUrl(url)
    if (special.length > 0) {
      candidates.push(...special)
      handled = true
    }
  } catch (err) {
    if (err instanceof BookLookupError && err.status === 400) throw err
    // API pomocnicze nie mogą wysadzić całego lookupu.
  }

  if (handled) {
    const pageIsbn =
      candidates.map((c) => c.isbn).find((value) => Boolean(value)) ??
      findIsbnInString(safeDecodeURIComponent(url.toString()))
    if (pageIsbn) {
      const normalized = normalizeIsbn(pageIsbn)
      if (normalized) candidates.push({ isbn: normalized, source: 'isbn', weight: 65 })
    }
  } else {
    const page = await fetchPageSource(target.toString())
    if (page?.kind === 'html') {
      const pageCandidates = parsePageCandidates(page.html, page.baseUrl)
      candidates.push(...pageCandidates)

      const isGoogleHost = /(^|\.)google\./i.test(url.hostname)
      const urlIsbn = findIsbnInString(safeDecodeURIComponent(url.toString()))
      const structuredIsbn = pageCandidates.map((c) => c.isbn).find((value) => Boolean(value))
      const labeledIsbn = isGoogleHost ? undefined : findLabeledIsbn(page.html)
      const rawTextIsbn = isGoogleHost ? undefined : findIsbnInString(page.html)
      const pageIsbn = urlIsbn || structuredIsbn || labeledIsbn || rawTextIsbn
      if (pageIsbn) {
        const normalized = normalizeIsbn(pageIsbn)
        if (normalized) {
          candidates.push({ isbn: normalized, source: 'isbn', weight: 65 })
          const pageHasAuthor = pageCandidates.some((c) => Boolean(c.author))
          const pageHasExtras = pageCandidates.some((c) => Boolean(c.coverUrl || c.description))
          if (!pageHasAuthor || !pageHasExtras) {
            const apiCandidates = await lookupByIsbn(normalized)
            candidates.push(...apiCandidates)
          }
        }
      }
    } else if (page?.kind === 'markdown') {
      const mdCandidates = parseMarkdownCandidates(page.text, url.toString())
      candidates.push(...mdCandidates)
    }

    let parsed = false
    try {
      if (candidates.length > 0) buildResult(candidates)
      parsed = candidates.length > 0
    } catch {
      parsed = false
    }
    if (!parsed) {
      try {
        const fallback = await lookupFallbackFromUrl(url)
        candidates.push(...fallback)
      } catch {
        /* fallback nie może wysadzić czytelnego błędu */
      }
    }
  }

  let result: LookupResult
  try {
    result = buildResult(candidates)
  } catch {
    throw new BookLookupError(422, LOOKUP_PARSE_ERROR_MESSAGE)
  }
  writeCache(cacheKey, result)
  return result
}
