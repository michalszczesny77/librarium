// Manifest lokalnych okładek (/covers/manifest.json) ładowany raz na całą aplikację.
import { useSyncExternalStore } from 'react'

export interface CoverManifestEntry {
  url?: string
  file?: string
  title?: string
  author?: string
}

export interface CoversManifest {
  generatedAt?: string
  covers: Record<string, CoverManifestEntry>
}

/** undefined = jeszcze nie wiadomo (ładowanie), null = manifest się nie załadował. */
type Snapshot = CoversManifest | null | undefined

let snapshot: Snapshot = undefined
let inflight: Promise<CoversManifest | null> | null = null
const listeners = new Set<() => void>()

function emit(): void {
  listeners.forEach((listener) => listener())
}

export function loadCoversManifest(): Promise<CoversManifest | null> {
  if (snapshot !== undefined) return Promise.resolve(snapshot)
  if (inflight) return inflight

  inflight = fetch('/covers/manifest.json', { cache: 'force-cache' })
    .then(async (res) => {
      if (!res.ok) throw new Error('manifest')
      const data = (await res.json()) as unknown
      const covers =
        data && typeof data === 'object' && 'covers' in data
          ? (data as CoversManifest).covers
          : null
      snapshot =
        covers && typeof covers === 'object'
          ? { ...(data as CoversManifest), covers }
          : { covers: {} }
      return snapshot
    })
    .catch(() => {
      snapshot = null
      return null
    })
    .finally(() => {
      inflight = null
      emit()
    })

  return inflight
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (snapshot === undefined && !inflight) void loadCoversManifest()
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): Snapshot {
  return snapshot
}

export function useCoversManifest(): Snapshot {
  return useSyncExternalStore(subscribe, getSnapshot, () => undefined)
}

if (typeof window !== 'undefined') {
  // Startujemy pobieranie od razu, żeby okładki były gotowe przy pierwszym renderze.
  void loadCoversManifest()
}

export interface CoverBook {
  id: string
  title: string
  author: string
  coverUrl?: string
}

function isRemoteOrData(url: string): boolean {
  return /^(https?:)?\/\//i.test(url) || /^data:/i.test(url) || url.startsWith('blob:')
}

/**
 * Kolejność źródeł okładki:
 * 1. wgrana własna okładka (/api/covers/...),
 * 2. manifest /covers/manifest.json (gdy załadowany),
 * 3. book.coverUrl,
 * 4. gdy manifest się nie załadował - /covers/<id>.jpg (tylko dla książki z coverUrl),
 * 5. brak okładki → null (fallback typograficzny, zero requestów).
 * Wartość undefined = manifest w ładowaniu, poczekaj.
 */
export function resolveCoverSrc(book: CoverBook, manifest: Snapshot): string | null | undefined {
  const own = (book.coverUrl ?? '').trim()
  if (own.startsWith('/api/covers/')) return own
  // Wlasna okładka z chmury (signed URL), zewnetrzny URL lub data URL ma pierwszenstwo przed manifestem.
  if (own && isRemoteOrData(own)) return own

  if (manifest === undefined) return undefined

  if (manifest !== null) {
    const entry = manifest.covers?.[book.id]
    const manifestUrl =
      entry?.url ?? (entry?.file ? `/covers/${encodeURIComponent(entry.file)}` : null)
    if (manifestUrl) return manifestUrl
    if (own) return own
    return null
  }

  // Manifest się nie załadował.
  if (!own) return null
  if (isRemoteOrData(own) && !own.startsWith('/covers/')) return own
  return `/covers/${encodeURIComponent(book.id)}.jpg`
}

export function coverInitials(title: string): string {
  const words = title
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return '?'
  const skip = new Set(['i', 'w', 'z', 'na', 'do', 'o', 'we', 'ze', 'the', 'a', 'an', 'of', 'and', 'to'])
  const meaningful = words.filter((word) => !skip.has(word.toLowerCase()))
  const pool = meaningful.length > 0 ? meaningful : words
  return pool
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('')
    .toLocaleUpperCase('pl')
}
