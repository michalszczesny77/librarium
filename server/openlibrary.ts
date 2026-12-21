import type { LookupResult } from '../shared/types.js'

const TIMEOUT_MS = 5000

async function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'library-digital-twin/0.1 (personal use)' },
    })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Wyszukiwanie książki po tytule przez Open Library API.
 * Zwraca dopasowaną okładkę, autora, liczbę stron i opis.
 */
export async function lookupBook(title: string): Promise<LookupResult | null> {
  const query = encodeURIComponent(title.trim())
  const url = `https://openlibrary.org/search.json?q=${query}&fields=title,author_name,cover_i,first_publish_year,number_of_pages_median&limit=1`
  try {
    const res = await fetchWithTimeout(url)
    if (!res.ok) return null
    const data = (await res.json()) as {
      docs?: Array<{
        title: string
        author_name?: string[]
        cover_i?: number
        number_of_pages_median?: number
        first_publish_year?: number
      }>
    }
    const doc = data.docs?.[0]
    if (!doc) return null
    return {
      title: doc.title ?? title,
      author: doc.author_name?.[0] ?? 'Unknown author',
      coverUrl: doc.cover_i
        ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`
        : undefined,
      pageCount: doc.number_of_pages_median ?? 0,
      description: undefined,
      tags: [],
    }
  } catch {
    return null
  }
}
