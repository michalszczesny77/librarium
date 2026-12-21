import dns from 'node:dns/promises'
import net from 'node:net'
import type { LookupResult } from '../shared/types.js'
import { detectImageMime } from './covers.js'

export const INVALID_URL_MESSAGE = 'Enter a valid book page URL.'
export const LOOKUP_PARSE_ERROR_MESSAGE =
  'Could not read data from this link. Fill in the fields manually.'
export const LOOKUP_FETCH_ERROR_MESSAGE =
  'Could not fetch the page. Check the link and try again.'

export class LookupError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'

const MAX_HTML_BYTES = 2 * 1024 * 1024
const MAX_COVER_BYTES = 6 * 1024 * 1024
const PAGE_TIMEOUT_MS = 10_000
const COVER_TIMEOUT_MS = 8_000
const API_TIMEOUT_MS = 8_000
const MAX_REDIRECTS = 3

// ---------- bezpieczeństwo URL (podstawowe SSRF) ----------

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
  if (h.startsWith('::ffff:')) {
    const tail = h.slice('::ffff:'.length)
    if (net.isIPv4(tail)) return isPrivateIpv4(tail)
    return true
  }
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
    host.endsWith('.internal')
  ) {
    return true
  }
  if (net.isIPv4(host)) return isPrivateIpv4(host)
  if (net.isIPv6(host)) return isPrivateIpv6(host)
  return isPrivateIpv4(host) || isPrivateIpv6(host)
}

function parsePublicUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new LookupError(400, INVALID_URL_MESSAGE)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new LookupError(400, INVALID_URL_MESSAGE)
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host || isPrivateHostLiteral(host)) {
    throw new LookupError(400, INVALID_URL_MESSAGE)
  }
  return url
}

async function assertPublicUrl(raw: string): Promise<URL> {
  const url = parsePublicUrl(raw)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!net.isIP(host)) {
    try {
      const addrs = await dns.lookup(host, { all: true, verbatim: true })
      if (addrs.some((a) => isPrivateHostLiteral(a.address))) {
        throw new LookupError(400, INVALID_URL_MESSAGE)
      }
    } catch (err: any) {
      if (err instanceof LookupError) throw err
      // DNS failure zostawiamy fetch-owi (zwróci 422 jako błąd sieci).
    }
  }
  return url
}

// ---------- pobieranie z limitami ----------

interface FetchOptions {
  maxBytes: number
  timeoutMs?: number
  maxRedirects?: number
  headers?: Record<string, string>
  truncate?: boolean
}

interface FetchResult {
  status: number
  headers: Headers
  body: Buffer
  finalUrl: URL
}

async function safeFetch(inputUrl: string, opts: FetchOptions): Promise<FetchResult> {
  let current = await assertPublicUrl(inputUrl)
  const timeoutMs = opts.timeoutMs ?? PAGE_TIMEOUT_MS
  const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS
  let redirects = 0

  while (true) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let res: Response
    try {
      res = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Language': 'pl-PL,pl;q=0.9,en;q=0.8',
          ...(opts.headers ?? {}),
        },
      })
    } catch {
      clearTimeout(timer)
      throw new LookupError(422, LOOKUP_FETCH_ERROR_MESSAGE)
    }

    try {
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get('location')
        try {
          await res.body?.cancel()
        } catch {
          /* ignore */
        }
        if (!location) throw new LookupError(422, LOOKUP_FETCH_ERROR_MESSAGE)
        redirects += 1
        if (redirects > maxRedirects) {
          throw new LookupError(422, LOOKUP_FETCH_ERROR_MESSAGE)
        }
        const nextUrl = new URL(location, current).toString()
        current = await assertPublicUrl(nextUrl)
        continue
      }

      if (res.status < 200 || res.status >= 300) {
        try {
          await res.body?.cancel()
        } catch {
          /* ignore */
        }
        throw new LookupError(422, LOOKUP_FETCH_ERROR_MESSAGE)
      }

      const chunks: Buffer[] = []
      let total = 0
      let truncated = false
      const reader = res.body?.getReader()
      if (reader) {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.length === 0) continue
          const remaining = opts.maxBytes - total
          if (value.length > remaining) {
            if (remaining > 0) {
              chunks.push(Buffer.from(value.subarray(0, remaining)))
              total += remaining
            }
            truncated = true
            try {
              await reader.cancel()
            } catch {
              /* ignore */
            }
            break
          }
          chunks.push(Buffer.from(value))
          total += value.length
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length > opts.maxBytes) {
          if (!opts.truncate) {
            throw new LookupError(422, LOOKUP_FETCH_ERROR_MESSAGE)
          }
          chunks.push(buf.subarray(0, opts.maxBytes))
          total = opts.maxBytes
        } else {
          chunks.push(buf)
          total = buf.length
        }
      }

      if (truncated && !opts.truncate) {
        throw new LookupError(422, LOOKUP_FETCH_ERROR_MESSAGE)
      }

      return {
        status: res.status,
        headers: res.headers,
        body: Buffer.concat(chunks, total),
        finalUrl: current,
      }
    } catch (err: any) {
      if (err instanceof LookupError) throw err
      if (err?.name === 'AbortError') {
        throw new LookupError(422, LOOKUP_FETCH_ERROR_MESSAGE)
      }
      throw new LookupError(422, LOOKUP_FETCH_ERROR_MESSAGE)
    } finally {
      clearTimeout(timer)
    }
  }
}

async function fetchJson(url: string, timeoutMs = API_TIMEOUT_MS): Promise<any | null> {
  try {
    const res = await safeFetch(url, {
      maxBytes: 4 * 1024 * 1024,
      timeoutMs,
      headers: { Accept: 'application/json,text/plain,*/*;q=0.8' },
    })
    return JSON.parse(res.body.toString('utf-8'))
  } catch {
    return null
  }
}

// ---------- dekodowanie HTML / encji ----------

function normalizeCharset(charset: string): string {
  const cs = charset.trim().toLowerCase()
  if (!cs) return 'utf-8'
  if (cs === 'utf8' || cs === 'utf-8') return 'utf-8'
  if (cs === 'iso-8859-2' || cs === 'latin2' || cs === 'iso8859-2') return 'iso-8859-2'
  if (cs === 'windows-1250' || cs === 'cp1250') return 'windows-1250'
  if (cs === 'iso-8859-1' || cs === 'latin1') return 'windows-1252'
  return cs
}

function decodeHtmlBuffer(buffer: Buffer, contentType: string): string {
  let charset = ''
  const headerMatch = contentType.match(/charset\s*=\s*["']?([^;"'\s]+)/i)
  if (headerMatch) charset = headerMatch[1]
  if (!charset) {
    const head = buffer.subarray(0, 4096).toString('latin1')
    const metaCharset = head.match(
      /<meta[^>]+charset\s*=\s*["']?\s*([A-Za-z0-9._-]+)/i,
    )
    if (metaCharset) charset = metaCharset[1]
  }
  const label = normalizeCharset(charset)
  try {
    return new TextDecoder(label).decode(buffer)
  } catch {
    return buffer.toString('utf-8')
  }
}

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
    if (
      url.protocol === 'http:' &&
      /(^|\.)google\.com$|(^|\.)googleusercontent\.com$/i.test(url.hostname)
    ) {
      url.protocol = 'https:'
    }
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
  /** Sygnał, że źródło jednoznacznie wygląda na książkę (JSON-LD Book/Product, og:type book, book:author). */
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
  const hasBookType = types.some((t) =>
    BOOK_TYPE_HINTS.some((hint) => t.includes(hint)),
  )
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
  const embeddedAuthor = embeddedAuthorMatch
    ? cleanAuthor(embeddedAuthorMatch[1])
    : undefined

  const descAuthorMatch = ogDescRaw?.match(/\bautorstwa\s+([^,.;]{2,80})/i)
  const descAuthorEnMatch = ogDescRaw?.match(
    /\bby\s+([A-Z\p{L}][\p{L}.'-]+(?:\s+[A-Z\p{L}][\p{L}.'-]+){0,3})/u,
  )
  const descAuthor = cleanAuthor(
    descAuthorMatch?.[1] ?? descAuthorEnMatch?.[1],
  )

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

// ---------- API zewnętrzne (OpenLibrary / Google Books) ----------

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

async function lookupOpenLibraryByIsbn(isbn: string): Promise<Candidate[]> {
  const out: Candidate[] = []
  const apiUrl = `https://openlibrary.org/api/books?bibkeys=ISBN:${encodeURIComponent(isbn)}&format=json&jscmd=data`
  const json = await fetchJson(apiUrl)
  const key = `ISBN:${isbn}`
  const data = json?.[key]
  let olid: string | undefined
  if (data) {
    const candidate = candidateFromOpenLibraryData(data)
    if (candidate) out.push(candidate)
    const keyPath = asStringValue(data.key)
    const keyMatch = keyPath?.match(/\/books\/(OL\d+[A-Z]+)/i)
    if (keyMatch) olid = keyMatch[1].toUpperCase()
    const urlMatch = asStringValue(data.url)?.match(/\/books\/(OL\d+[A-Z]+)/i)
    if (!olid && urlMatch) olid = urlMatch[1].toUpperCase()
  }
  if (olid) {
    const editionCandidates = await lookupOpenLibraryBook(olid)
    out.push(...editionCandidates)
  }
  const hasRich = () =>
    out.some((c) => Boolean(c.author)) &&
    out.some((c) => Boolean(c.coverUrl || c.description))
  if (!hasRich()) {
    const search = await fetchJson(
      `https://openlibrary.org/search.json?q=isbn:${encodeURIComponent(isbn)}&limit=1&fields=key,title,author_name,cover_i`,
    )
    const doc = Array.isArray(search?.docs) ? search.docs[0] : undefined
    if (doc) {
      const author = Array.isArray(doc.author_name)
        ? joinAuthors(doc.author_name.map((a: unknown) => String(a)))
        : undefined
      const coverUrl =
        typeof doc.cover_i === 'number' && doc.cover_i > 0
          ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`
          : undefined
      const candidate: Candidate = {
        title: cleanTitle(asStringValue(doc.title)),
        author,
        coverUrl,
        source: 'openlibrary',
        weight: 90,
      }
      if (candidate.title || candidate.author) out.push(candidate)
      const workKey = asStringValue(doc.key)
      if (workKey) {
        const workMatch = workKey.match(/(OL\d+[A-Z]+)/i)
        if (workMatch) {
          const workCandidates = await lookupOpenLibraryWork(
            workMatch[1].toUpperCase(),
          )
          out.push(...workCandidates)
        }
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
          const workCandidates = await lookupOpenLibraryWork(
            workMatch[1].toUpperCase(),
          )
          out.push(...workCandidates)
        }
      }
    }
  }
  return out
}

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
    const id =
      url.searchParams.get('id') ??
      url.searchParams.get('volumeid') ??
      pathname.match(/\/books\/(?:about\/)?([A-Za-z0-9_-]{8,})\/?/)?.[1]
    if (id) {
      const candidates = await lookupGoogleBooksById(id)
      if (candidates.length > 0) return candidates
    }
  }

  if (
    host === 'www.googleapis.com' &&
    pathname.startsWith('/books/v1/volumes/')
  ) {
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

// ---------- scalanie i okładka ----------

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

async function downloadCover(url: string): Promise<string | null> {
  try {
    const res = await safeFetch(url, {
      maxBytes: MAX_COVER_BYTES,
      timeoutMs: COVER_TIMEOUT_MS,
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8',
      },
    })
    const mime = detectImageMime(res.body)
    if (!mime) return null
    return `data:${mime};base64,${res.body.toString('base64')}`
  } catch {
    return null
  }
}

async function buildResult(
  candidates: Candidate[],
  urlForError: URL,
): Promise<LookupResult> {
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
    throw new LookupError(422, LOOKUP_PARSE_ERROR_MESSAGE)
  }

  const usedSources = new Set<string>()
  for (const pick of [titlePick, authorPick, descriptionPick, isbnPick]) {
    if (pick.source) usedSources.add(pick.source)
  }

  // Okładka: próbuj kandydatów od najbogatszego źródła, zwróć pierwszą działającą.
  const coverUrls: string[] = []
  for (const candidate of [...candidates].sort((a, b) => b.weight - a.weight)) {
    if (!candidate.coverUrl || coverUrls.includes(candidate.coverUrl)) continue
    try {
      parsePublicUrl(candidate.coverUrl)
      coverUrls.push(candidate.coverUrl)
    } catch {
      // Pomiń okładki z prywatnych/nieprawidłowych adresów.
    }
  }

  let coverUrl: string | undefined
  let coverDataUrl: string | undefined
  for (const url of coverUrls) {
    const dataUrl = await downloadCover(url)
    if (dataUrl) {
      coverUrl = url
      coverDataUrl = dataUrl
      usedSources.add('cover')
      break
    }
    if (!coverUrl) coverUrl = url
  }
  if (coverUrl) {
    // zachowaj oryginalny URL nawet gdy pobranie się nie udało
    if (!coverDataUrl) coverUrl = coverUrls[0] ?? coverUrl
  }

  const description = cleanDescription(descriptionPick.value)
  const isbn = isbnCandidate

  const result: LookupResult = {
    title,
    author,
    ...(coverUrl ? { coverUrl } : {}),
    ...(coverDataUrl ? { coverDataUrl } : {}),
    ...(description ? { description } : {}),
    ...(isbn ? { isbn } : {}),
    source: usedSources.size > 0 ? Array.from(usedSources).join('+') : undefined,
  }
  if (!result.source) delete result.source
  // urlForError wykorzystywany tylko do spójnego sygnatury błędu; nie logujemy go.
  void urlForError
  return result
}

// ---------- główna funkcja ----------

export async function lookupFromUrl(rawUrl: string): Promise<LookupResult> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new LookupError(400, INVALID_URL_MESSAGE)
  }
  const url = await assertPublicUrl(rawUrl.trim())
  const candidates: Candidate[] = []

  let handled = false
  try {
    const special = await lookupSpecialUrl(url)
    if (special.length > 0) {
      candidates.push(...special)
      handled = true
    }
  } catch (err: any) {
    if (err instanceof LookupError && err.status === 400) throw err
    // API pomocnicze nie mogą wysadzić całego lookupu.
  }

  let pageBase = url.toString()
  if (!handled) {
    let pageHtml = ''
    let contentType = ''
    try {
      const res = await safeFetch(url.toString(), {
        maxBytes: MAX_HTML_BYTES,
        timeoutMs: PAGE_TIMEOUT_MS,
        truncate: true,
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      })
      pageBase = res.finalUrl.toString()
      contentType = res.headers.get('content-type') || ''
      if (
        contentType &&
        !/html|xml|text\/plain/i.test(contentType)
      ) {
        throw new LookupError(422, LOOKUP_PARSE_ERROR_MESSAGE)
      }
      pageHtml = decodeHtmlBuffer(res.body, contentType)
    } catch (err: any) {
      if (err instanceof LookupError) throw err
      throw new LookupError(422, LOOKUP_FETCH_ERROR_MESSAGE)
    }

    const pageCandidates = parsePageCandidates(pageHtml, pageBase)
    candidates.push(...pageCandidates)

    const isGoogleHost = /(^|\.)google\./i.test(url.hostname)
    const urlIsbn = findIsbnInString(safeDecodeURIComponent(url.toString()))
    const structuredIsbn = pageCandidates
      .map((c) => c.isbn)
      .find((value) => Boolean(value))
    const labeledIsbn = isGoogleHost ? undefined : findLabeledIsbn(pageHtml)
    const rawTextIsbn = isGoogleHost ? undefined : findIsbnInString(pageHtml)
    const pageIsbn = urlIsbn || structuredIsbn || labeledIsbn || rawTextIsbn
    if (pageIsbn) {
      candidates.push({ isbn: pageIsbn, source: 'isbn', weight: 65 })
      const apiCandidates = await lookupByIsbn(pageIsbn)
      candidates.push(...apiCandidates)
    }
  } else {
    const pageIsbn =
      candidates.map((c) => c.isbn).find((value) => Boolean(value)) ??
      findIsbnInString(safeDecodeURIComponent(url.toString()))
    if (pageIsbn) {
      candidates.push({ isbn: pageIsbn, source: 'isbn', weight: 65 })
    }
  }

  return buildResult(candidates, url)
}
