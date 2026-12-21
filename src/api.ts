import type {
  ArchivedBook,
  Book,
  BookState,
  Category,
  LibraryResponse,
  LookupResult,
  NoteAttachment,
  ShelfMeta,
  MarkdownExportResponse,
} from '../shared/types.js'
import { cloudConfigured } from './lib/supabase.js'
import {
  cloudApi,
  type CloudAuthState,
  type CloudProfileView,
  type CloudSyncStatus,
} from './lib/cloud.js'
import {
  OFFLINE_COPY_STORAGE_KEY,
  decodeCoverDataUrl,
  normalizeProfileDisplayName,
} from './lib/cloudRules.js'
import { ApiError, apiErrorMessage } from './lib/errors.js'
import { BookLookupError, lookupBookUrlClient } from './lib/bookLookupClient.js'

export { ApiError, apiErrorMessage }
export type { CloudAuthState, CloudProfileView, CloudSyncStatus }
export type ProfileState = CloudProfileView

const LOCAL_PROFILE_STORAGE_KEY = 'librarium-profile-v1'

interface LocalProfileRecord {
  displayName?: string
  avatarDataUrl?: string
}

const localProfileListeners = new Set<(profile: ProfileState) => void>()

function readLocalProfileRecord(): LocalProfileRecord {
  try {
    if (typeof window === 'undefined') return {}
    const raw = window.localStorage.getItem(LOCAL_PROFILE_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const source = parsed as Record<string, unknown>
    const record: LocalProfileRecord = {}
    const displayName = normalizeProfileDisplayName(source.displayName)
    if (displayName) record.displayName = displayName
    if (
      typeof source.avatarDataUrl === 'string' &&
      /^data:image\/(?:jpeg|png|webp|gif);base64,/i.test(source.avatarDataUrl)
    ) {
      record.avatarDataUrl = source.avatarDataUrl
    }
    return record
  } catch {
    return {}
  }
}

function writeLocalProfileRecord(record: LocalProfileRecord): void {
  if (typeof window === 'undefined') return
  try {
    if (Object.keys(record).length === 0) {
      window.localStorage.removeItem(LOCAL_PROFILE_STORAGE_KEY)
    } else {
      window.localStorage.setItem(LOCAL_PROFILE_STORAGE_KEY, JSON.stringify(record))
    }
  } catch {
    throw new ApiError('Could not save the profile on this device.', 507, 'LOCAL_STORAGE')
  }
}

function localProfileView(): ProfileState {
  const record = readLocalProfileRecord()
  const view: ProfileState = {
    displayName: record.displayName ?? '',
    email: null,
  }
  if (record.avatarDataUrl) view.avatarUrl = record.avatarDataUrl
  return view
}

function emitLocalProfile(): ProfileState {
  const view = localProfileView()
  for (const listener of Array.from(localProfileListeners)) {
    try {
      listener(view)
    } catch {
      /* pojedynczy subskrybent nie blokuje */
    }
  }
  return view
}

function clearLocalProfileRecord(): void {
  try {
    if (typeof window === 'undefined') return
    window.localStorage.removeItem(LOCAL_PROFILE_STORAGE_KEY)
  } catch {
    /* ignorujemy */
  }
  emitLocalProfile()
}

export type QueueState = 'queue_desk' | 'queue_night'
export type { NoteAttachment }

export const SNAPSHOT_OFFLINE_MESSAGE =
  'This is the offline copy on your phone. Make changes in the desktop version.'

const CLOUD_LOCAL_ONLY_MESSAGE = 'This feature requires the local server on your computer.'

const SNAPSHOT_URL = '/mobile-snapshot.json'

interface SnapshotNote {
  markdown: string
  attachments: NoteAttachment[]
}

interface MobileSnapshot {
  generatedAt?: string
  books: Book[]
  shelves: ShelfMeta[]
  shelfOrder?: Record<string, string[]>
  archive?: ArchivedBook[]
  notes: Record<string, SnapshotNote>
}

export interface SnapshotInfo {
  generatedAt: string | null
  books: number
  notes: number
}

type SnapshotResource = { kind: 'library' } | { kind: 'notes'; id: string }

let snapshotMode = false
let snapshotData: MobileSnapshot | null = null
let snapshotLoad: Promise<MobileSnapshot | null> | null = null

function normalizeNote(note: unknown): SnapshotNote {
  if (!note || typeof note !== 'object' || Array.isArray(note)) {
    return { markdown: '', attachments: [] }
  }
  const raw = note as { markdown?: unknown; attachments?: unknown }
  return {
    markdown: typeof raw.markdown === 'string' ? raw.markdown : '',
    attachments: Array.isArray(raw.attachments) ? (raw.attachments as NoteAttachment[]) : [],
  }
}

function loadSnapshot(): Promise<MobileSnapshot | null> {
  if (snapshotData) return Promise.resolve(snapshotData)
  if (!snapshotLoad) {
    snapshotLoad = (async () => {
      try {
        const res = await fetch(SNAPSHOT_URL, {
          headers: { Accept: 'application/json' },
        })
        if (!res.ok) return null
        const text = await res.text()
        const parsed = JSON.parse(text) as Partial<MobileSnapshot> | null
        if (!parsed || !Array.isArray(parsed.books) || !Array.isArray(parsed.shelves)) {
          return null
        }
        const notes: Record<string, SnapshotNote> = {}
        if (parsed.notes && typeof parsed.notes === 'object' && !Array.isArray(parsed.notes)) {
          for (const [id, note] of Object.entries(parsed.notes)) {
            notes[id] = normalizeNote(note)
          }
        }
        snapshotData = {
          generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : undefined,
          books: parsed.books,
          shelves: parsed.shelves,
          ...(parsed.shelfOrder && typeof parsed.shelfOrder === 'object'
            ? { shelfOrder: parsed.shelfOrder }
            : {}),
          ...(Array.isArray(parsed.archive) ? { archive: parsed.archive } : {}),
          notes,
        }
        snapshotMode = true
        return snapshotData
      } catch {
        return null
      }
    })()
  }
  return snapshotLoad
}

function snapshotPayload<T>(resource: SnapshotResource): T | null {
  if (!snapshotData) return null
  if (resource.kind === 'library') {
    return {
      books: snapshotData.books,
      shelves: snapshotData.shelves,
      ...(snapshotData.shelfOrder ? { shelfOrder: snapshotData.shelfOrder } : {}),
      ...(snapshotData.archive ? { archive: snapshotData.archive } : {}),
    } as T
  }
  const note = normalizeNote(snapshotData.notes[resource.id])
  return { markdown: note.markdown, attachments: note.attachments } as T
}

async function trySnapshot<T>(resource: SnapshotResource): Promise<T | null> {
  const data = await loadSnapshot()
  if (!data) return null
  return snapshotPayload<T>(resource)
}

function readOfflineCopyFlag(): boolean {
  try {
    if (typeof window === 'undefined') return false
    return window.localStorage.getItem(OFFLINE_COPY_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function writeOfflineCopyFlag(active: boolean): void {
  try {
    if (typeof window === 'undefined') return
    if (active) window.localStorage.setItem(OFFLINE_COPY_STORAGE_KEY, '1')
    else window.localStorage.removeItem(OFFLINE_COPY_STORAGE_KEY)
  } catch {
    /* brak dostepu do localStorage */
  }
}

/**
 * Podglad wbudowanej kopii offline (tylko build cloud, gdy uzytkownik jest wylogowany).
 * Po zalogowaniu flaga jest ignorowana i czyszczona.
 */
export function isOfflineCopyRequested(): boolean {
  if (!cloudConfigured) return false
  if (cloudApi.getAuthState().status === 'signed-in') return false
  return readOfflineCopyFlag()
}

function isCloudActive(): boolean {
  return cloudConfigured && !isOfflineCopyRequested()
}

async function request<T>(
  url: string,
  init?: RequestInit,
  snapshotResource?: SnapshotResource,
  bypassSnapshot = false,
): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase()

  if (!bypassSnapshot && isOfflineCopyRequested()) {
    if (method !== 'GET') {
      throw new ApiError(SNAPSHOT_OFFLINE_MESSAGE, 403, 'SNAPSHOT_MODE')
    }
    if (snapshotResource) {
      // Kopia offline czyta wprost z /mobile-snapshot.json (bez sieci i backendu).
      const snapshot = await loadSnapshot()
      if (snapshot) {
        const data = snapshotPayload<T>(snapshotResource)
        if (data !== null) return data
      }
    }
  }

  if (!bypassSnapshot && snapshotMode) {
    if (method !== 'GET') {
      throw new ApiError(SNAPSHOT_OFFLINE_MESSAGE, 403, 'SNAPSHOT_MODE')
    }
    if (snapshotResource) {
      const data = snapshotPayload<T>(snapshotResource)
      if (data !== null) return data
    }
  }

  let originalError: unknown
  try {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...init,
    })
    if (!res.ok) {
      let message = `Error ${res.status}`
      let code: string | undefined
      try {
        const data = await res.json()
        if (data?.error) message = String(data.error)
        if (typeof data?.code === 'string') code = data.code
      } catch {
        /* ignore */
      }
      originalError = new ApiError(message, res.status, code)
    } else {
      const text = await res.text()
      try {
        return JSON.parse(text) as T
      } catch {
        originalError = new SyntaxError('Invalid server response')
      }
    }
  } catch (err) {
    originalError = err
  }

  if (!bypassSnapshot && snapshotResource) {
    const data = await trySnapshot<T>(snapshotResource)
    if (data !== null) return data
  }
  throw originalError
}

/**
 * W trybie cloud (i kopii offline) lookup i Markdown export nadal wymagaja lokalnego serwera Node.
 * Brak backendu (blad sieci, proxy 5xx bez JSON, HTML zamiast JSON) -> czytelny ApiError 503.
 * bypassSnapshot: w kopii offline funkcje te maja zachowac sie jak w local (nie 403 snapshot).
 */
async function localOnlyRequest<T>(url: string, init?: RequestInit): Promise<T> {
  try {
    return await request<T>(url, init, undefined, true)
  } catch (err) {
    if (err instanceof ApiError) {
      const looksLikeProxyFailure = /^Error \d+$/.test(err.message)
      if (looksLikeProxyFailure && (err.status >= 500 || err.status === 404 || err.status === 502)) {
        throw new ApiError(CLOUD_LOCAL_ONLY_MESSAGE, 503, 'LOCAL_SERVER_REQUIRED')
      }
      throw err
    }
    throw new ApiError(CLOUD_LOCAL_ONLY_MESSAGE, 503, 'LOCAL_SERVER_REQUIRED')
  }
}

const LOOKUP_URL_FALLBACK_MESSAGE =
  'Could not read data from this link. Try again or enter a different link.'

/**
 * Lookup linku w trybie cloud (telefon/przeglądarka): najpierw klient w przeglądarce
 * (proxy/OpenLibrary/Google Books, bez lokalnego serwera), a w dev na komputerze
 * dodatkowo można spróbować lokalnego backendu. Błąd z klienta ma pierwszeństwo,
 * żeby na telefonie nigdy nie pokazać komunikatu o lokalnym serwerze.
 */
async function lookupUrlInCloud(url: string): Promise<{ result: LookupResult }> {
  let clientError: unknown
  try {
    const result = await lookupBookUrlClient(url)
    return { result }
  } catch (err) {
    clientError = err
    if (err instanceof BookLookupError && err.status === 400) throw err
  }
  try {
    return await localOnlyRequest<{ result: LookupResult }>('/api/books/lookup', {
      method: 'POST',
      body: JSON.stringify({ url }),
    })
  } catch {
    if (clientError instanceof Error) throw clientError
    throw new Error(LOOKUP_URL_FALLBACK_MESSAGE)
  }
}

export interface CreateBookInput {
  title: string
  author: string
  category?: Category
  state?: BookState
  description?: string
  coverUrl?: string
}

export type BookPatch = Partial<{
  title: string
  author: string
  description: string
  category: Category
  state: BookState
  coverUrl: string
}>

export interface CreateShelfInput {
  label: string
  description?: string
}

export interface UpdateShelfInput {
  label?: string
  description?: string
}

export const api = {
  getLibrary: () =>
    isCloudActive()
      ? cloudApi.getLibrary()
      : request<LibraryResponse>('/api/library', undefined, { kind: 'library' }),

  createBook: (input: CreateBookInput) =>
    isCloudActive()
      ? cloudApi.createBook(input)
      : request<LibraryResponse>('/api/books', {
          method: 'POST',
          body: JSON.stringify(input),
        }),

  patchBook: (id: string, patch: BookPatch) =>
    isCloudActive()
      ? cloudApi.patchBook(id, patch)
      : request<LibraryResponse>(`/api/books/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }),

  deleteBook: (id: string) =>
    isCloudActive()
      ? cloudApi.deleteBook(id)
      : request<LibraryResponse>(`/api/books/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  restoreBook: (id: string) =>
    isCloudActive()
      ? cloudApi.restoreBook(id)
      : request<LibraryResponse>(`/api/books/${encodeURIComponent(id)}/restore`, {
          method: 'POST',
        }),

  purgeArchivedBook: (id: string) =>
    isCloudActive()
      ? cloudApi.purgeArchivedBook(id)
      : request<LibraryResponse>(`/api/archive/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        }),

  uploadBookCover: (id: string, dataUrl: string) =>
    isCloudActive()
      ? cloudApi.uploadBookCover(id, dataUrl)
      : request<LibraryResponse>(`/api/books/${encodeURIComponent(id)}/cover`, {
          method: 'POST',
          body: JSON.stringify({ dataUrl }),
        }),

  deleteBookCover: (id: string) =>
    isCloudActive()
      ? cloudApi.deleteBookCover(id)
      : request<LibraryResponse>(`/api/books/${encodeURIComponent(id)}/cover`, {
          method: 'DELETE',
        }),

  reorder: (orderedIds: string[], state: QueueState) =>
    isCloudActive()
      ? cloudApi.reorder(orderedIds, state)
      : request<LibraryResponse>('/api/books/reorder', {
          method: 'POST',
          body: JSON.stringify({ orderedIds, state }),
        }),

  createShelf: (input: CreateShelfInput) =>
    isCloudActive()
      ? cloudApi.createShelf(input)
      : request<LibraryResponse>('/api/shelves', {
          method: 'POST',
          body: JSON.stringify(input),
        }),

  updateShelf: (id: string, input: UpdateShelfInput) =>
    isCloudActive()
      ? cloudApi.updateShelf(id, input)
      : request<LibraryResponse>(`/api/shelves/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify(input),
        }),

  deleteShelf: (id: string) =>
    isCloudActive()
      ? cloudApi.deleteShelf(id)
      : request<LibraryResponse>(`/api/shelves/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        }),

  reorderShelf: (shelf: string, orderedIds: string[]) =>
    isCloudActive()
      ? cloudApi.reorderShelf(shelf, orderedIds)
      : request<LibraryResponse>('/api/books/reorder', {
          method: 'POST',
          body: JSON.stringify({ shelf, orderedIds }),
        }),

  lookup: (title: string) =>
    cloudConfigured
      ? localOnlyRequest<{ result: LookupResult | null }>('/api/books/lookup', {
          method: 'POST',
          body: JSON.stringify({ title }),
        })
      : request<{ result: LookupResult | null }>('/api/books/lookup', {
          method: 'POST',
          body: JSON.stringify({ title }),
        }),

  lookupUrl: (url: string) => {
    if (cloudConfigured && !isOfflineCopyRequested()) {
      return lookupUrlInCloud(url)
    }
    if (cloudConfigured) {
      return Promise.reject(new ApiError(SNAPSHOT_OFFLINE_MESSAGE, 403, 'SNAPSHOT_MODE'))
    }
    return request<{ result: LookupResult }>('/api/books/lookup', {
      method: 'POST',
      body: JSON.stringify({ url }),
    })
  },

  getNotes: (id: string) =>
    isCloudActive()
      ? cloudApi.getNotes(id)
      : request<{ markdown: string; attachments: NoteAttachment[] }>(
          `/api/books/${encodeURIComponent(id)}/notes`,
          undefined,
          { kind: 'notes', id },
        ),

  putNotes: (id: string, markdown: string) =>
    isCloudActive()
      ? cloudApi.putNotes(id, markdown)
      : request<{ ok: boolean; markdown: string }>(
          `/api/books/${encodeURIComponent(id)}/notes`,
          {
            method: 'PUT',
            body: JSON.stringify({ markdown }),
          },
        ),

  uploadNoteAttachment: (id: string, dataUrl: string, name?: string) =>
    isCloudActive()
      ? cloudApi.uploadNoteAttachment(id, dataUrl, name)
      : request<{ attachment: NoteAttachment; attachments: NoteAttachment[] }>(
          `/api/books/${encodeURIComponent(id)}/notes/attachments`,
          {
            method: 'POST',
            body: JSON.stringify({ dataUrl, name }),
          },
        ),

  deleteNoteAttachment: (id: string, attachmentId: string) =>
    isCloudActive()
      ? cloudApi.deleteNoteAttachment(id, attachmentId)
      : request<{ attachments: NoteAttachment[] }>(
          `/api/books/${encodeURIComponent(id)}/notes/attachments/${encodeURIComponent(attachmentId)}`,
          { method: 'DELETE' },
        ),

  exportMarkdown: () =>
    cloudConfigured
      ? localOnlyRequest<MarkdownExportResponse>('/api/export/markdown', {
          method: 'POST',
          body: JSON.stringify({}),
        })
      : request<MarkdownExportResponse>('/api/export/markdown', {
          method: 'POST',
          body: JSON.stringify({}),
        }),

  isSnapshotMode: () => {
    if (cloudConfigured && !isOfflineCopyRequested()) return false
    return snapshotMode
  },

  getSnapshotInfo: (): SnapshotInfo | null => {
    if (cloudConfigured && !isOfflineCopyRequested()) return null
    if (!snapshotData) return null
    return {
      generatedAt: snapshotData.generatedAt ?? null,
      books: snapshotData.books.length,
      notes: Object.keys(snapshotData.notes).length,
    }
  },

  // --- kopia offline (podglad wbudowanego snapshotu) ---
  isOfflineCopyRequested: (): boolean => isOfflineCopyRequested(),
  requestOfflineCopy: (): void => writeOfflineCopyFlag(true),
  clearOfflineCopyRequested: (): void => writeOfflineCopyFlag(false),

  // --- cloud auth / sync (UI) ---
  isCloudConfigured: (): boolean => cloudConfigured,
  isCloudMode: (): boolean =>
    isCloudActive() && cloudApi.getAuthState().status === 'signed-in',
  getCloudAuthState: (): CloudAuthState => cloudApi.getAuthState(),
  onCloudAuthChange: (cb: (state: CloudAuthState) => void): (() => void) =>
    cloudApi.subscribeAuth(cb),
  signInWithGoogle: (): Promise<void> => cloudApi.signInWithGoogle(),
  signOut: async (): Promise<void> => {
    writeOfflineCopyFlag(false)
    clearLocalProfileRecord()
    await cloudApi.signOut()
  },
  getCloudAuthError: (): string | null => cloudApi.getAuthError(),
  clearCloudAuthError: (): void => cloudApi.clearAuthError(),
  getCloudSyncStatus: (): CloudSyncStatus => cloudApi.getSyncStatus(),
  getCloudSyncError: (): string | null => cloudApi.getSyncError(),
  onCloudSyncStatus: (cb: (status: CloudSyncStatus) => void): (() => void) =>
    cloudApi.subscribeSyncStatus(cb),
  flushCloudNow: (): Promise<void> => cloudApi.flushNow(),

  // --- profil (pseudonim + zdjęcie): chmura albo localStorage ---
  getProfile: async (): Promise<ProfileState> => {
    if (isCloudActive()) return cloudApi.getProfile()
    return localProfileView()
  },
  updateProfile: async (input: { displayName: string }): Promise<ProfileState> => {
    const displayName = normalizeProfileDisplayName(input?.displayName)
    if (isCloudActive()) {
      return cloudApi.updateProfile({ displayName })
    }
    const record = readLocalProfileRecord()
    if (displayName) record.displayName = displayName
    else delete record.displayName
    writeLocalProfileRecord(record)
    return emitLocalProfile()
  },
  uploadProfileAvatar: async (dataUrl: string): Promise<ProfileState> => {
    if (isCloudActive()) return cloudApi.uploadProfileAvatar(dataUrl)
    // Ta sama walidacja co w chmurze: magic bytes obrazu i limit 8 MB.
    decodeCoverDataUrl(dataUrl)
    const record = readLocalProfileRecord()
    record.avatarDataUrl = dataUrl.trim()
    try {
      writeLocalProfileRecord(record)
    } catch (err) {
      throw new ApiError(
        'Could not save the photo on this device. Choose a smaller photo.',
        507,
        'LOCAL_STORAGE',
      )
    }
    return emitLocalProfile()
  },
  deleteProfileAvatar: async (): Promise<ProfileState> => {
    if (isCloudActive()) return cloudApi.deleteProfileAvatar()
    const record = readLocalProfileRecord()
    delete record.avatarDataUrl
    writeLocalProfileRecord(record)
    return emitLocalProfile()
  },
  onProfileChange: (cb: (profile: ProfileState) => void): (() => void) => {
    localProfileListeners.add(cb)
    const offCloud = cloudConfigured ? cloudApi.subscribeProfile(cb) : () => undefined
    return () => {
      localProfileListeners.delete(cb)
      offCloud()
    }
  },
}
