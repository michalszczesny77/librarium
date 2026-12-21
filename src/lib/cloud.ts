// Adapter cloud (Supabase Auth + Postgres librarium_state + Storage bucket "librarium").
import type { Session } from '@supabase/supabase-js'
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import type { Book, LibraryResponse, NoteAttachment } from '../../shared/types.js'
import { resolveShelves } from '../../shared/types.js'
import { ApiError } from './errors.js'
import { cloudConfigured, isNativePlatform, nativeAuthRedirectUrl, supabase } from './supabase.js'
import {
  AUTH_REQUIRED_MESSAGE,
  MAX_COVER_BYTES,
  MAX_PDF_BYTES,
  OFFLINE_COPY_STORAGE_KEY,
  addAttachmentToState,
  cloneCloudState,
  createBookInState,
  createShelfInState,
  decodeCoverDataUrl,
  decodeNoteAttachmentDataUrl,
  deleteBookInState,
  deleteNoteAttachmentFromState,
  deleteShelfInState,
  detectImageExt,
  isPdfBytes,
  mimeFromExt,
  normalizeAttachmentName,
  normalizeCloudState,
  normalizeProfileDisplayName,
  patchBookInState,
  purgeArchivedBookInState,
  putNotesInState,
  randomUuid,
  reorderQueueInState,
  reorderShelfInState,
  restoreBookInState,
  updateShelfInState,
  sanitizeBookId,
  sanitizeCloudProfile,
  sanitizeCloudReminderSettings,
  type CloudAttachment,
  type CloudBook,
  type CloudBookPatch,
  type CloudCreateBookInput,
  type CloudCreateShelfInput,
  type CloudUpdateShelfInput,
  type CloudNote,
  type CloudProfile,
  type CloudSettings,
  type CloudState,
  type QueueState,
} from './cloudRules.js'
import {
  REMINDERS_CHANGED_EVENT,
  getCloudReminderSettings,
  getReminderSettings,
  importReminderSettings,
} from './reminders.js'

export type {
  CloudAttachment,
  CloudBook,
  CloudCreateShelfInput,
  CloudNote,
  CloudProfile,
  CloudSchemaVersion,
  CloudSession,
  CloudSettings,
  CloudState,
  ReadingReminderSettings,
  SessionSource,
} from './cloudRules.js'

// ---------- typy publiczne ----------

export type CloudUser = {
  id: string
  email: string | null
  name: string | null
}

export type CloudAuthState =
  | { status: 'unconfigured' }
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'signed-in'; user: CloudUser }

export type CloudSyncStatus =
  | 'idle'
  | 'loading'
  | 'synced'
  | 'saving'
  | 'offline'
  | 'error'

/** Widok profilu (signed URL avatara tylko w pamięci, nigdy w stanie/cache). */
export interface CloudProfileView {
  displayName: string
  email: string | null
  avatarUrl?: string
  avatarPath?: string
}

export interface CloudApi {
  // --- auth ---
  getAuthState(): CloudAuthState
  subscribeAuth(cb: (state: CloudAuthState) => void): () => void
  signInWithGoogle(): Promise<void>
  signOut(): Promise<void>
  getAuthError(): string | null
  clearAuthError(): void

  // --- sync status ---
  getSyncStatus(): CloudSyncStatus
  getSyncError(): string | null
  subscribeSyncStatus(cb: (status: CloudSyncStatus) => void): () => void
  flushNow(): Promise<void>

  // --- te same operacje co api z src/api.ts ---
  getLibrary(): Promise<LibraryResponse>
  createBook(input: CloudCreateBookInput): Promise<LibraryResponse>
  patchBook(id: string, patch: CloudBookPatch): Promise<LibraryResponse>
  deleteBook(id: string): Promise<LibraryResponse>
  restoreBook(id: string): Promise<LibraryResponse>
  purgeArchivedBook(id: string): Promise<LibraryResponse>
  uploadBookCover(id: string, dataUrl: string): Promise<LibraryResponse>
  deleteBookCover(id: string): Promise<LibraryResponse>
  reorder(orderedIds: string[], state: QueueState): Promise<LibraryResponse>
  createShelf(input: CloudCreateShelfInput): Promise<LibraryResponse>
  updateShelf(id: string, input: CloudUpdateShelfInput): Promise<LibraryResponse>
  deleteShelf(id: string): Promise<LibraryResponse>
  reorderShelf(shelf: string, orderedIds: string[]): Promise<LibraryResponse>
  getNotes(id: string): Promise<{ markdown: string; attachments: NoteAttachment[] }>
  putNotes(id: string, markdown: string): Promise<{ ok: boolean; markdown: string }>
  uploadNoteAttachment(
    id: string,
    dataUrl: string,
    name?: string,
  ): Promise<{ attachment: NoteAttachment; attachments: NoteAttachment[] }>
  deleteNoteAttachment(
    id: string,
    attachmentId: string,
  ): Promise<{ attachments: NoteAttachment[] }>

  // --- profil (pseudonim + zdjęcie) ---
  getProfile(): Promise<CloudProfileView>
  updateProfile(input: { displayName?: unknown }): Promise<CloudProfileView>
  uploadProfileAvatar(dataUrl: string): Promise<CloudProfileView>
  deleteProfileAvatar(): Promise<CloudProfileView>
  subscribeProfile(cb: (profile: CloudProfileView) => void): () => void
}

// ---------- stale ----------

const BUCKET = 'librarium'
const CACHE_KEY = 'biblioteka.cloud.cache.v1'
const PENDING_KEY = 'biblioteka.cloud.pending.v1'

const READ_TIMEOUT_MS = 8000
const SAVE_TIMEOUT_MS = 20000
const UPLOAD_TIMEOUT_MS = 60000
const SAVE_DEBOUNCE_MS = 500
const RETRY_DELAYS_MS = [5000, 15000, 30000, 60000]

const SIGNED_URL_TTL_SECONDS = 3600
const SIGNED_URL_REFRESH_MARGIN_MS = 5 * 60 * 1000

const CLOUD_PREFIX = 'cloud://'

// ---------- stan modulu ----------

let authState: CloudAuthState = cloudConfigured
  ? { status: 'loading' }
  : { status: 'unconfigured' }
const authListeners = new Set<(state: CloudAuthState) => void>()
let lastAuthError: string | null = null

let syncStatus: CloudSyncStatus = 'idle'
let lastSyncError: string | null = null
const syncListeners = new Set<(status: CloudSyncStatus) => void>()

const profileListeners = new Set<(profile: CloudProfileView) => void>()
const EMPTY_PROFILE: CloudProfileView = { displayName: '', email: null }

let currentUser: CloudUser | null = null
let state: CloudState | null = null
let loadedUserId: string | null = null
let lastSyncedState: CloudState | null = null
let loadPromise: Promise<CloudState> | null = null
let loadPromiseUserId: string | null = null
let changeVersion = 0

let saveTimer: ReturnType<typeof setTimeout> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retryAttempt = 0
let activeFlush: Promise<void> | null = null
let activeFlushUserId: string | null = null

let suppressLocalEvents = false
let globalListenersInstalled = false
let coverManifestCache: Record<string, string> | null = null

const signedUrlCache = new Map<string, { url: string; expiresAt: number }>()

let resolveAuthSettled: (() => void) | null = null
const authSettledPromise = new Promise<void>((resolve) => {
  resolveAuthSettled = resolve
})

function markAuthSettled(): void {
  if (resolveAuthSettled) {
    const resolve = resolveAuthSettled
    resolveAuthSettled = null
    resolve()
  }
}

// ---------- narzedzia: timeout / bledy ----------

class CloudTimeoutError extends Error {
  constructor() {
    super('Cloud request timed out.')
    this.name = 'TimeoutError'
  }
}

function timeoutPromise<T>(promise: PromiseLike<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new CloudTimeoutError()), ms)
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

function errorText(err: unknown): string {
  if (!err) return ''
  if (typeof err === 'string') return err
  if (err instanceof Error) return `${err.name}: ${err.message}`
  const record = err as Record<string, unknown>
  const parts: string[] = []
  for (const key of ['message', 'error_description', 'error', 'code', 'name']) {
    const value = record[key]
    if (typeof value === 'string' && value) parts.push(value)
  }
  return parts.join(' ')
}

function errorNumber(err: unknown, key: 'status' | 'statusCode'): number | undefined {
  if (!err || typeof err !== 'object') return undefined
  const raw = (err as Record<string, unknown>)[key]
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && /^\d+$/.test(raw)) return Number(raw)
  return undefined
}

function isNetworkFailure(err: unknown): boolean {
  if (!err) return false
  if (err instanceof CloudTimeoutError) return true
  const name = (err as { name?: unknown })?.name
  if (name === 'TimeoutError' || name === 'AbortError') return true
  const text = errorText(err)
  return /(failed to fetch|fetch failed|networkerror|load failed|network request failed|internet connection appears to be offline|timed out|timeout|offline|err_internet_disconnected|econnrefused|enotfound|econnreset)/i.test(
    text,
  )
}

function isPermanentCloudError(err: unknown): boolean {
  if (!err) return false
  const status = errorNumber(err, 'status') ?? errorNumber(err, 'statusCode')
  if (status === 401 || status === 403 || status === 413) return true
  const code = typeof (err as { code?: unknown })?.code === 'string'
    ? (err as { code: string }).code
    : ''
  if (['42501', 'PGRST301', 'PGRST302', 'PGRST303', '43101', '54000'].includes(code)) return true
  const text = errorText(err)
  return /(row-level security|permission denied|jwt expired|invalid jwt|payload too large|request entity too large|not authorized|unauthorized|forbidden)/i.test(
    text,
  )
}

/** Dokleja HTTP status z odpowiedzi Supabase do obiektu bledu (do klasyfikacji trwaly/offline). */
function withStatus(error: unknown, status: unknown): unknown {
  if (error && typeof error === 'object' && typeof status === 'number' && status > 0) {
    const record = error as Record<string, unknown>
    if (typeof record.status !== 'number') record.status = status
  }
  return error
}

function authErrorToMessage(err: unknown): string {
  const text = errorText(err)
  if (/refresh token|jwt|unauthorized|401/i.test(text)) {
    return 'Your session has expired. Sign in with Google again.'
  }
  return 'Could not check your sign-in session. Try again.'
}

function loadErrorToApiError(err: unknown): ApiError {
  if (isNetworkFailure(err)) {
    return new ApiError('No connection to the cloud and no offline copy available.', 503, 'OFFLINE')
  }
  const status = errorNumber(err, 'status') ?? errorNumber(err, 'statusCode')
  const text = errorText(err)
  if (status === 401 || /jwt|not authorized|unauthorized/i.test(text)) {
    return new ApiError('Your session has expired. Sign in with Google again.', 401, 'AUTH_REQUIRED')
  }
  if (status === 403 || /row-level security|permission denied|forbidden/i.test(text)) {
    return new ApiError('You do not have permission to access the cloud library.', 403, 'CLOUD_FORBIDDEN')
  }
  return new ApiError('Could not load the library from the cloud. Try again.', 502, 'CLOUD_ERROR')
}

function saveErrorToApiError(err: unknown): ApiError {
  if (isNetworkFailure(err)) {
    return new ApiError(
      'No connection to the cloud. Changes will be sent when you are back online.',
      503,
      'OFFLINE',
    )
  }
  const status = errorNumber(err, 'status') ?? errorNumber(err, 'statusCode')
  const text = errorText(err)
  if (status === 401 || /jwt|not authorized|unauthorized/i.test(text)) {
    return new ApiError('Your session has expired. Sign in with Google again.', 401, 'AUTH_REQUIRED')
  }
  if (status === 403 || /row-level security|permission denied|forbidden/i.test(text)) {
    return new ApiError('You do not have permission to save the cloud library.', 403, 'CLOUD_FORBIDDEN')
  }
  if (status === 413 || /too large|payload/i.test(text)) {
    return new ApiError('The library is too large to save to the cloud.', 413, 'PAYLOAD_TOO_LARGE')
  }
  return new ApiError('Could not save the library to the cloud. Try again.', 502, 'CLOUD_ERROR')
}

function storageErrorToApiError(err: unknown, fallback: string): ApiError {
  if (isNetworkFailure(err)) {
    return new ApiError(
      'No connection to the cloud. Check your internet connection and try again.',
      503,
      'OFFLINE',
    )
  }
  const status = errorNumber(err, 'statusCode') ?? errorNumber(err, 'status')
  const text = errorText(err)
  if (status === 401 || /jwt|not authorized|unauthorized/i.test(text)) {
    return new ApiError('Your session has expired. Sign in with Google again.', 401, 'AUTH_REQUIRED')
  }
  if (status === 403 || /row-level security|permission denied|forbidden/i.test(text)) {
    return new ApiError('You do not have permission to access cloud files.', 403, 'CLOUD_FORBIDDEN')
  }
  if (status === 413 || /too large|payload/i.test(text)) {
    return new ApiError('The file is too large.', 413, 'PAYLOAD_TOO_LARGE')
  }
  if (status === 404) return new ApiError('File not found in the cloud.', 404)
  return new ApiError(fallback, 502, 'CLOUD_ERROR')
}

// ---------- localStorage: cache i pending ----------

interface CacheRecord {
  userId: string
  cachedAt: string
  state: CloudState
}

interface PendingRecord {
  userId: string
  state: CloudState
  updatedAt: string
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
  } catch {
    /* prywatny tryb / brak dostepu */
  }
  return null
}

function readJsonStorage<T>(key: string): T | null {
  const storage = getStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(key)
    if (!raw) return null
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function writeJsonStorage(key: string, value: unknown): void {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.setItem(key, JSON.stringify(value))
  } catch {
    /* brak miejsca / tryb prywatny */
  }
}

function removeStorageKey(key: string): void {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.removeItem(key)
  } catch {
    /* ignorujemy */
  }
}

function writeCache(userId: string, nextState: CloudState): void {
  const record: CacheRecord = {
    userId,
    cachedAt: new Date().toISOString(),
    state: nextState,
  }
  writeJsonStorage(CACHE_KEY, record)
}

function readCacheForUser(userId: string): CloudState | null {
  const record = readJsonStorage<Partial<CacheRecord>>(CACHE_KEY)
  if (!record || record.userId !== userId) return null
  return normalizeCloudState(record.state)
}

function writePending(userId: string, nextState: CloudState): void {
  const record: PendingRecord = {
    userId,
    state: nextState,
    updatedAt: new Date().toISOString(),
  }
  writeJsonStorage(PENDING_KEY, record)
}

function readPendingForUser(userId: string): CloudState | null {
  const record = readJsonStorage<Partial<PendingRecord>>(PENDING_KEY)
  if (!record || record.userId !== userId) return null
  return normalizeCloudState(record.state)
}

function clearPendingForUser(userId: string): void {
  const record = readJsonStorage<Partial<PendingRecord>>(PENDING_KEY)
  if (!record || record.userId === userId) removeStorageKey(PENDING_KEY)
}

function hasPendingForUser(userId: string): boolean {
  const record = readJsonStorage<Partial<PendingRecord>>(PENDING_KEY)
  return Boolean(record && record.userId === userId)
}

function clearLocalCloudData(): void {
  removeStorageKey(CACHE_KEY)
  removeStorageKey(PENDING_KEY)
}

// ---------- status / auth listeners ----------

function setSyncStatus(next: CloudSyncStatus): void {
  if (syncStatus === next) return
  syncStatus = next
  for (const listener of Array.from(syncListeners)) {
    try {
      listener(next)
    } catch {
      /* pojedynczy subskrybent nie blokuje */
    }
  }
}

function emitAuth(): void {
  const snapshot = authState
  for (const listener of Array.from(authListeners)) {
    try {
      listener(snapshot)
    } catch {
      /* ignorujemy */
    }
  }
}

function emitProfile(profile: CloudProfileView): void {
  for (const listener of Array.from(profileListeners)) {
    try {
      listener(profile)
    } catch {
      /* pojedynczy subskrybent nie blokuje */
    }
  }
}

function resetRuntimeState(): void {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  retryAttempt = 0
  state = null
  loadedUserId = null
  lastSyncedState = null
  loadPromise = null
  loadPromiseUserId = null
  changeVersion += 1
  signedUrlCache.clear()
  lastSyncError = null
  setSyncStatus('idle')
}

function sessionToUser(session: Session | null): CloudUser | null {
  if (!session || !session.user) return null
  const user = session.user
  const metadata = (user.user_metadata ?? {}) as Record<string, unknown>
  const fullName =
    typeof metadata.full_name === 'string' && metadata.full_name.trim()
      ? metadata.full_name.trim()
      : typeof metadata.name === 'string' && metadata.name.trim()
        ? metadata.name.trim()
        : null
  return {
    id: user.id,
    email: typeof user.email === 'string' && user.email ? user.email : null,
    name: fullName,
  }
}

function applySession(session: Session | null): void {
  const user = sessionToUser(session)
  if (user) {
    lastAuthError = null
    // Po zalogowaniu flaga podgladu kopii offline jest juz nieaktualna.
    removeStorageKey(OFFLINE_COPY_STORAGE_KEY)
    const sameUser = currentUser?.id === user.id
    if (!sameUser) {
      if (currentUser) clearLocalCloudData()
      resetRuntimeState()
      currentUser = user
    } else {
      currentUser = user
    }
    const previous = authState
    const changed =
      previous.status !== 'signed-in' ||
      previous.user.id !== user.id ||
      previous.user.email !== user.email ||
      previous.user.name !== user.name
    if (changed) {
      authState = { status: 'signed-in', user }
      emitAuth()
    }
    return
  }
  if (currentUser) {
    resetRuntimeState()
    currentUser = null
  }
  clearLocalCloudData()
  emitProfile(EMPTY_PROFILE)
  if (authState.status !== 'signed-out') {
    authState = { status: 'signed-out' }
    emitAuth()
  }
}

async function requireUserId(): Promise<string> {
  if (!cloudConfigured || !supabase) {
    throw new ApiError('Cloud library is not configured.', 503, 'CLOUD_NOT_CONFIGURED')
  }
  if (authState.status === 'loading') {
    await Promise.race([
      authSettledPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 8000)),
    ])
  }
  if (authState.status !== 'signed-in') {
    throw new ApiError(AUTH_REQUIRED_MESSAGE, 401, 'AUTH_REQUIRED')
  }
  return authState.user.id
}

function getUserIdOrThrow(): string {
  if (!currentUser) throw new ApiError(AUTH_REQUIRED_MESSAGE, 401, 'AUTH_REQUIRED')
  return currentUser.id
}

function assertStillUser(userId: string): void {
  if (currentUser?.id !== userId) {
    throw new ApiError(AUTH_REQUIRED_MESSAGE, 401, 'AUTH_REQUIRED')
  }
}

// ---------- auth: web redirect / natywny deep link ----------

function friendlyOAuthError(error: string | null | undefined): string {
  if (error && /access_denied/i.test(error)) {
    return 'Google sign-in was cancelled.'
  }
  return 'Could not sign in with Google. Try again.'
}

interface WebRedirectInfo {
  error: string | null
  hasAuthParams: boolean
}

function readWebAuthRedirect(): WebRedirectInfo {
  if (isNativePlatform || typeof window === 'undefined') {
    return { error: null, hasAuthParams: false }
  }
  try {
    const url = new URL(window.location.href)
    const hashParams = url.hash.startsWith('#') ? new URLSearchParams(url.hash.slice(1)) : null
    const code = url.searchParams.get('code') ?? hashParams?.get('code') ?? null
    const error =
      url.searchParams.get('error') ??
      hashParams?.get('error') ??
      url.searchParams.get('error_code') ??
      hashParams?.get('error_code') ??
      null
    const hasAuthParams = Boolean(
      code ||
        error ||
        url.searchParams.has('state') ||
        url.searchParams.has('error_description') ||
        hashParams?.has('access_token'),
    )
    return { error, hasAuthParams }
  } catch {
    return { error: null, hasAuthParams: false }
  }
}

function cleanupWebAuthUrl(hasAuthParams: boolean): void {
  if (!hasAuthParams || isNativePlatform || typeof window === 'undefined') return
  try {
    const url = new URL(window.location.href)
    const authKeys = [
      'code',
      'state',
      'error',
      'error_code',
      'error_description',
      'error_reason',
      'access_token',
      'refresh_token',
      'expires_in',
      'token_type',
      'provider_token',
    ]
    for (const key of authKeys) url.searchParams.delete(key)
    let nextHash = ''
    if (url.hash && url.hash.length > 1) {
      const hashParams = new URLSearchParams(url.hash.slice(1))
      for (const key of authKeys) hashParams.delete(key)
      if (Array.from(hashParams.keys()).length > 0) nextHash = `#${hashParams.toString()}`
    }
    const search = url.searchParams.toString()
    const nextUrl = `${url.pathname}${search ? `?${search}` : ''}${nextHash}`
    window.history.replaceState(window.history.state, '', nextUrl || '/')
  } catch {
    /* ignorujemy blad historii */
  }
}

interface NativeCallback {
  code?: string
  error?: string
}

function parseNativeCallback(rawUrl: string): NativeCallback | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'app.librarium.mobile:') return null
    const hashParams = url.hash.startsWith('#') ? new URLSearchParams(url.hash.slice(1)) : null
    const code = url.searchParams.get('code') ?? hashParams?.get('code') ?? undefined
    const error = url.searchParams.get('error') ?? hashParams?.get('error') ?? undefined
    if (!code && !error) return null
    return { ...(code ? { code } : {}), ...(error ? { error } : {}) }
  } catch {
    return null
  }
}

interface NativeAuthWaiter {
  resolve: () => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
  finishedTimer?: ReturnType<typeof setTimeout>
}

let nativeAuthWaiter: NativeAuthWaiter | null = null

function settleNativeWaiter(errorMessage?: string): void {
  const waiter = nativeAuthWaiter
  if (!waiter) return
  nativeAuthWaiter = null
  clearTimeout(waiter.timer)
  if (waiter.finishedTimer) clearTimeout(waiter.finishedTimer)
  if (errorMessage) waiter.reject(new Error(errorMessage))
  else waiter.resolve()
}

async function closeBrowserSafely(): Promise<void> {
  try {
    await Browser.close()
  } catch {
    /* przegladarka mogla byc juz zamknieta */
  }
}

async function handleNativeAuthUrl(rawUrl: string): Promise<void> {
  const parsed = parseNativeCallback(rawUrl)
  if (!parsed) return
  if (parsed.error) {
    const message = friendlyOAuthError(parsed.error)
    lastAuthError = message
    settleNativeWaiter(message)
    await closeBrowserSafely()
    return
  }
  if (!parsed.code || !supabase) return
  try {
    const { data, error } = await supabase.auth.exchangeCodeForSession(parsed.code)
    if (error) throw error
    lastAuthError = null
    if (data?.session) applySession(data.session)
    settleNativeWaiter()
  } catch {
    const message = 'Could not finish Google sign-in. Try again.'
    lastAuthError = message
    settleNativeWaiter(message)
  } finally {
    await closeBrowserSafely()
  }
}

let nativeListenersPromise: Promise<void> | null = null

function ensureNativeListeners(): Promise<void> {
  if (!isNativePlatform) return Promise.resolve()
  if (!nativeListenersPromise) {
    nativeListenersPromise = (async () => {
      try {
        await App.addListener('appUrlOpen', (event) => {
          if (event && typeof event.url === 'string' && event.url) {
            void handleNativeAuthUrl(event.url)
          }
        })
        await Browser.addListener('browserFinished', () => {
          if (!nativeAuthWaiter || nativeAuthWaiter.finishedTimer) return
          nativeAuthWaiter.finishedTimer = setTimeout(() => {
            if (nativeAuthWaiter) settleNativeWaiter('Sign-in was interrupted.')
          }, 1500)
        })
        const launch = await App.getLaunchUrl().catch(() => null)
        if (launch && typeof launch.url === 'string' && parseNativeCallback(launch.url)) {
          void handleNativeAuthUrl(launch.url)
        }
      } catch {
        /* brak pluginow: logowanie natywne zglosi blad przy otwarciu przegladarki */
      }
    })()
  }
  return nativeListenersPromise
}

async function initAuth(): Promise<void> {
  if (!cloudConfigured || !supabase) return
  if (isNativePlatform) void ensureNativeListeners()
  const redirectInfo = readWebAuthRedirect()
  if (redirectInfo.error) lastAuthError = friendlyOAuthError(redirectInfo.error)
  supabase.auth.onAuthStateChange((_event, session) => {
    // defer, zeby nie wywolywac innych metod Supabase wewnatrz callbacku
    queueMicrotask(() => applySession(session))
  })
  try {
    const { data, error } = await supabase.auth.getSession()
    if (error) {
      if (!lastAuthError) lastAuthError = authErrorToMessage(error)
      applySession(null)
    } else {
      applySession(data.session)
    }
  } catch (err) {
    if (!lastAuthError) lastAuthError = authErrorToMessage(err)
    applySession(null)
  }
  cleanupWebAuthUrl(redirectInfo.hasAuthParams)
  markAuthSettled()
}

async function signInWithGoogle(): Promise<void> {
  if (!cloudConfigured || !supabase) {
    throw new ApiError('Cloud sign-in is not configured.', 400, 'CLOUD_NOT_CONFIGURED')
  }
  lastAuthError = null
  if (isNativePlatform) {
    await ensureNativeListeners()
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: nativeAuthRedirectUrl,
        skipBrowserRedirect: true,
      },
    })
    if (error || !data?.url) {
      const message = 'Could not start Google sign-in. Try again.'
      lastAuthError = message
      throw new Error(message)
    }
    if (nativeAuthWaiter) settleNativeWaiter('Sign-in was interrupted.')
    let resolveWait!: () => void
    let rejectWait!: (err: Error) => void
    const wait = new Promise<void>((resolve, reject) => {
      resolveWait = resolve
      rejectWait = reject
    })
    void wait.catch(() => undefined)
    nativeAuthWaiter = {
      resolve: resolveWait,
      reject: rejectWait,
      timer: setTimeout(
        () => settleNativeWaiter('Sign-in is taking too long. Try again.'),
        10 * 60 * 1000,
      ),
    }
    try {
      await Browser.open({ url: data.url })
    } catch {
      settleNativeWaiter('Could not open the Google sign-in window.')
    }
    await wait
    return
  }

  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin },
  })
  if (error) {
    const message = 'Could not start Google sign-in. Try again.'
    lastAuthError = message
    throw new Error(message)
  }
}

async function signOut(): Promise<void> {
  if (!cloudConfigured || !supabase) return
  try {
    // Przed wylogowaniem probujemy dopchnac zapis, ale bez dlugiego blokowania UI.
    await Promise.race([
      flushNow(),
      new Promise<void>((resolve) => setTimeout(resolve, 4000)),
    ])
  } catch {
    /* blad zapisu nie blokuje wylogowania */
  }
  removeStorageKey(OFFLINE_COPY_STORAGE_KEY)
  clearLocalCloudData()
  resetRuntimeState()
  currentUser = null
  lastAuthError = null
  try {
    const { error } = await supabase.auth.signOut()
    if (error) {
      try {
        await supabase.auth.signOut({ scope: 'local' })
      } catch {
        /* ignorujemy */
      }
    }
  } catch {
    try {
      await supabase.auth.signOut({ scope: 'local' })
    } catch {
      /* ignorujemy */
    }
  }
  emitProfile(EMPTY_PROFILE)
  if (authState.status !== 'signed-out') {
    authState = { status: 'signed-out' }
    emitAuth()
  }
}

// ---------- signed URL (tylko pamiec, nigdy w state/cache) ----------

function isCloudCover(coverUrl: string | undefined): boolean {
  return typeof coverUrl === 'string' && coverUrl.startsWith(CLOUD_PREFIX)
}

function cloudCoverPath(coverUrl: string): string {
  return coverUrl.startsWith(CLOUD_PREFIX) ? coverUrl.slice(CLOUD_PREFIX.length) : coverUrl
}

async function resolveSignedUrls(paths: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  if (!supabase) return result
  const now = Date.now()
  const missing: string[] = []
  const unique = Array.from(new Set(paths.filter((p) => typeof p === 'string' && p.length > 0)))
  for (const path of unique) {
    const cached = signedUrlCache.get(path)
    if (cached && cached.expiresAt - now > SIGNED_URL_REFRESH_MARGIN_MS) {
      result.set(path, cached.url)
    } else {
      signedUrlCache.delete(path)
      missing.push(path)
    }
  }
  if (missing.length === 0) return result

  const storeEntry = (path: string, url: string, expiresAt: number): void => {
    signedUrlCache.set(path, { url, expiresAt })
    result.set(path, url)
  }

  try {
    const expiresAt = Date.now() + SIGNED_URL_TTL_SECONDS * 1000
    const { data, error } = await timeoutPromise(
      supabase.storage.from(BUCKET).createSignedUrls(missing, SIGNED_URL_TTL_SECONDS),
      READ_TIMEOUT_MS,
    )
    if (!error && Array.isArray(data)) {
      for (const item of data) {
        if (item && typeof item.path === 'string' && item.signedUrl && !item.error) {
          storeEntry(item.path, item.signedUrl, expiresAt)
        }
      }
    }
    if (error && isNetworkFailure(error)) return result
  } catch (err) {
    // Brak sieci / timeout: nie probujemy pojedynczo kazdego pliku (unikamy dlugiego oczekiwania).
    if (isNetworkFailure(err)) return result
  }

  const stillMissing = missing.filter((path) => !result.has(path))
  if (stillMissing.length > 0) {
    for (const path of stillMissing.slice(0, 20)) {
      try {
        const expiresAt = Date.now() + SIGNED_URL_TTL_SECONDS * 1000
        const { data, error } = await timeoutPromise(
          supabase.storage.from(BUCKET).createSignedUrl(path, SIGNED_URL_TTL_SECONDS),
          READ_TIMEOUT_MS,
        )
        if (error) {
          if (isNetworkFailure(error)) break
          continue
        }
        if (data?.signedUrl) storeEntry(path, data.signedUrl, expiresAt)
      } catch {
        /* pojedynczy plik bez URL: UI pokaze brak okładki / pusty url */
        break
      }
    }
  }
  return result
}

async function resolveBookViews(books: CloudBook[]): Promise<CloudBook[]> {
  const paths: string[] = []
  for (const book of books) {
    if (typeof book.coverUrl === 'string' && isCloudCover(book.coverUrl)) {
      paths.push(cloudCoverPath(book.coverUrl))
    }
  }
  const urls = await resolveSignedUrls(paths)
  return books.map((book) => {
    if (typeof book.coverUrl === 'string' && isCloudCover(book.coverUrl)) {
      const path = cloudCoverPath(book.coverUrl)
      const url = urls.get(path)
      if (url) return { ...book, coverUrl: url }
      const copy = { ...book }
      delete copy.coverUrl
      return copy
    }
    return { ...book }
  })
}

async function resolveAttachmentsView(attachments: CloudAttachment[]): Promise<NoteAttachment[]> {
  const urls = await resolveSignedUrls(attachments.map((attachment) => attachment.path))
  return attachments.map((attachment) => ({
    id: attachment.id,
    url: urls.get(attachment.path) ?? '',
    kind: attachment.kind,
    name: attachment.name,
    createdAt: attachment.createdAt,
  }))
}

async function buildLibraryResponse(current: CloudState): Promise<LibraryResponse> {
  const books = await resolveBookViews(current.books)
  const archiveEntries = current.archive ?? []
  let archive = undefined
  if (archiveEntries.length > 0) {
    const resolvedArchivedBooks = await resolveBookViews(archiveEntries.map((entry) => entry.book))
    archive = archiveEntries.map((entry, index) => ({
      book: resolvedArchivedBooks[index] ?? entry.book,
      archivedAt: entry.archivedAt,
    }))
  }
  return {
    books,
    shelves: resolveShelves(current.shelves),
    ...(current.shelfOrder && Object.keys(current.shelfOrder).length > 0
      ? { shelfOrder: current.shelfOrder }
      : {}),
    ...(archive ? { archive } : {}),
  }
}

// ---------- Storage: upload / remove / sprzatanie ----------

function bytesToBlob(bytes: Uint8Array, mime: string): Blob {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Blob([copy.buffer], { type: mime })
}

async function uploadObject(
  path: string,
  bytes: Uint8Array,
  mime: string,
  timeoutMs: number = UPLOAD_TIMEOUT_MS,
): Promise<void> {
  if (!supabase) throw new Error('Supabase client is not available.')
  const blob = bytesToBlob(bytes, mime)
  const { error } = await timeoutPromise(
    supabase.storage.from(BUCKET).upload(path, blob, { contentType: mime, upsert: false }),
    timeoutMs,
  )
  if (error) throw error
}

function isOwnStoragePath(userId: string, path: string): boolean {
  return (
    typeof path === 'string' &&
    path.startsWith(`${userId}/`) &&
    !path.includes('..') &&
    !path.includes('\\')
  )
}

function dropSignedUrlCachePrefixes(prefixes: string[]): void {
  for (const key of Array.from(signedUrlCache.keys())) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) signedUrlCache.delete(key)
  }
}

async function removeOwnObjectsBestEffort(userId: string, paths: string[]): Promise<void> {
  const clean = paths.filter((path) => isOwnStoragePath(userId, path))
  if (clean.length === 0) return
  dropSignedUrlCachePrefixes(clean)
  if (!supabase) return
  try {
    await timeoutPromise(supabase.storage.from(BUCKET).remove(clean), READ_TIMEOUT_MS)
  } catch {
    /* best effort: osierocony plik nie blokuje operacji */
  }
}

async function removeFolderBestEffort(userId: string, folder: string): Promise<void> {
  if (!supabase) return
  if (!isOwnStoragePath(userId, `${folder}/x`) && folder !== `${userId}/`) return
  if (!folder.startsWith(`${userId}/`) || folder.includes('..')) return
  dropSignedUrlCachePrefixes([`${folder}/`])
  try {
    const listed = await timeoutPromise(
      supabase.storage.from(BUCKET).list(folder, { limit: 100 }),
      READ_TIMEOUT_MS,
    )
    if (listed.error || !Array.isArray(listed.data) || listed.data.length === 0) return
    const paths = listed.data
      .map((item) => item?.name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0)
      .map((name) => `${folder}/${name}`)
      .filter((path) => isOwnStoragePath(userId, path))
    if (paths.length === 0) return
    await timeoutPromise(supabase.storage.from(BUCKET).remove(paths), READ_TIMEOUT_MS)
  } catch {
    /* best effort */
  }
}

// ---------- seed z lokalnego backendu / snapshotu / localStorage ----------

function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = setTimeout(() => {
    try {
      controller?.abort()
    } catch {
      /* ignorujemy */
    }
  }, timeoutMs)
  return fetch(input, { ...init, ...(controller ? { signal: controller.signal } : {}) }).finally(() => {
    clearTimeout(timer)
  })
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs: number): Promise<T | null> {
  try {
    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, timeoutMs)
    if (!res.ok) return null
    const text = await res.text()
    const parsed: unknown = JSON.parse(text)
    return (parsed ?? null) as T | null
  } catch {
    return null
  }
}

function localRemindersForSeed(): CloudSettings['readingReminders'] | undefined {
  try {
    return sanitizeCloudReminderSettings(getCloudReminderSettings())
  } catch {
    return undefined
  }
}

function finalizeSeedState(
  books: CloudBook[],
  notes: Record<string, CloudNote>,
): CloudState {
  const reminders = localRemindersForSeed()
  const settings: CloudSettings = reminders ? { readingReminders: reminders } : {}
  return {
    schemaVersion: 3,
    updatedAt: new Date().toISOString(),
    books,
    notes,
    // Sesje czytania wycofane z apki: klucz zostaje pusty dla zgodnosci zapisu.
    sessions: [],
    settings,
  }
}

async function seedAttachmentFromSource(
  userId: string,
  bookId: string,
  sourceUrl: string,
  meta: { name?: unknown; createdAt?: unknown; kind?: unknown },
): Promise<CloudAttachment | null> {
  try {
    if (!sourceUrl || sourceUrl.startsWith('//')) return null
    const allowed =
      sourceUrl.startsWith('/api/note-attachments/') || sourceUrl.startsWith('/note-attachments/')
    if (!allowed || sourceUrl.includes('..')) return null
    const res = await fetchWithTimeout(sourceUrl, {}, 15000)
    if (!res.ok) return null
    const blob = await res.blob()
    if (!blob || blob.size <= 0 || blob.size > MAX_PDF_BYTES) return null
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const pdf = isPdfBytes(bytes)
    const imageExt = pdf ? null : detectImageExt(bytes)
    if (!pdf && !imageExt) return null
    if (!pdf && bytes.length > MAX_COVER_BYTES) return null
    if (pdf && bytes.length > MAX_PDF_BYTES) return null
    const ext = pdf ? 'pdf' : (imageExt as 'jpg' | 'png' | 'webp' | 'gif')
    const kind: 'image' | 'pdf' = pdf ? 'pdf' : 'image'
    const id = `att_${randomUuid()}`
    const path = `${userId}/note-attachments/${sanitizeBookId(bookId)}/${id}.${ext}`
    await uploadObject(path, bytes, mimeFromExt(ext))
    return {
      id,
      name: normalizeAttachmentName(meta.name, ext),
      kind,
      path,
      createdAt:
        typeof meta.createdAt === 'string' && meta.createdAt
          ? meta.createdAt
          : new Date().toISOString(),
    }
  } catch {
    return null
  }
}

async function seedCoverFromLocalApi(
  userId: string,
  bookId: string,
  coverUrl: string,
): Promise<string | null> {
  try {
    if (!coverUrl.startsWith('/api/covers/') || coverUrl.includes('..')) return null
    const res = await fetchWithTimeout(coverUrl, {}, 15000)
    if (!res.ok) return null
    const blob = await res.blob()
    if (!blob || blob.size <= 0 || blob.size > MAX_COVER_BYTES) return null
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const ext = detectImageExt(bytes)
    if (!ext) return null
    const path = `${userId}/covers/${sanitizeBookId(bookId)}/cov_${randomUuid()}.${ext}`
    await uploadObject(path, bytes, mimeFromExt(ext))
    return path
  } catch {
    return null
  }
}

async function buildSeedFromBackend(userId: string): Promise<CloudState | null> {
  const library = await fetchJsonWithTimeout<{ books?: unknown }>('/api/library', 3000)
  if (!library || !Array.isArray(library.books)) return null
  const books: CloudBook[] = (library.books as CloudBook[]).map((book) => ({ ...book }))
  const notes: Record<string, CloudNote> = {}

  await Promise.all(
    books.map(async (book) => {
      const noteData = await fetchJsonWithTimeout<{
        markdown?: unknown
        attachments?: unknown
      }>(`/api/books/${encodeURIComponent(book.id)}/notes`, 5000)
      const text = typeof noteData?.markdown === 'string' ? noteData.markdown : ''
      const attachments: CloudAttachment[] = []
      if (Array.isArray(noteData?.attachments)) {
        for (const raw of noteData.attachments) {
          if (!raw || typeof raw !== 'object') continue
          const item = raw as Record<string, unknown>
          const url = typeof item.url === 'string' ? item.url : ''
          const uploaded = await seedAttachmentFromSource(userId, book.id, url, {
            name: item.name,
            createdAt: item.createdAt,
            kind: item.kind,
          })
          if (uploaded) attachments.push(uploaded)
        }
      }
      if (text !== '' || attachments.length > 0) {
        notes[book.id] = { text, attachments }
      }
    }),
  )

  for (const book of books) {
    if (typeof book.coverUrl === 'string' && book.coverUrl.startsWith('/api/covers/')) {
      const path = await seedCoverFromLocalApi(userId, book.id, book.coverUrl)
      if (path) book.coverUrl = `${CLOUD_PREFIX}${path}`
    }
  }

  return finalizeSeedState(books, notes)
}

async function buildSeedFromSnapshot(userId: string): Promise<CloudState | null> {
  const snapshot = await fetchJsonWithTimeout<{
    books?: unknown
    notes?: unknown
  }>('/mobile-snapshot.json', 6000)
  if (!snapshot || !Array.isArray(snapshot.books)) return null
  const books: CloudBook[] = (snapshot.books as CloudBook[]).map((book) => ({ ...book }))
  const rawNotes =
    snapshot.notes && typeof snapshot.notes === 'object' && !Array.isArray(snapshot.notes)
      ? (snapshot.notes as Record<string, unknown>)
      : {}
  const notes: Record<string, CloudNote> = {}

  for (const book of books) {
    const rawNote = rawNotes[book.id]
    const note = rawNote && typeof rawNote === 'object' ? (rawNote as Record<string, unknown>) : null
    const text = typeof note?.markdown === 'string' ? note.markdown : ''
    const attachments: CloudAttachment[] = []
    if (Array.isArray(note?.attachments)) {
      for (const raw of note.attachments as unknown[]) {
        if (!raw || typeof raw !== 'object') continue
        const item = raw as Record<string, unknown>
        const url = typeof item.url === 'string' ? item.url : ''
        if (!url || url.startsWith('//') || url.includes('..')) continue
        const sourceUrl = url.startsWith('/') ? url : `/${url}`
        const uploaded = await seedAttachmentFromSource(userId, book.id, sourceUrl, {
          name: item.name,
          createdAt: item.createdAt,
          kind: item.kind,
        })
        if (uploaded) attachments.push(uploaded)
      }
    }
    if (text !== '' || attachments.length > 0) {
      notes[book.id] = { text, attachments }
    }
  }

  for (const book of books) {
    if (typeof book.coverUrl === 'string' && book.coverUrl.startsWith('/api/covers/')) {
      const path = await seedCoverFromLocalApi(userId, book.id, book.coverUrl)
      if (path) book.coverUrl = `${CLOUD_PREFIX}${path}`
    }
  }

  return finalizeSeedState(books, notes)
}

async function buildSeedState(userId: string): Promise<CloudState> {
  const backend = await buildSeedFromBackend(userId).catch(() => null)
  if (backend) return backend
  const snapshot = await buildSeedFromSnapshot(userId).catch(() => null)
  if (snapshot) return snapshot
  return finalizeSeedState([], {})
}

// ---------- lokalne sesje / przypomnienia <-> CloudState ----------

function reconcileLocalPrefs(current: CloudState): { state: CloudState; changed: boolean } {
  let next = current
  let changed = false

  const cloudReminders = current.settings.readingReminders
  if (cloudReminders && typeof cloudReminders === 'object' && !Array.isArray(cloudReminders)) {
    suppressLocalEvents = true
    try {
      importReminderSettings(cloudReminders)
    } catch {
      /* ignorujemy */
    } finally {
      suppressLocalEvents = false
    }
  } else {
    let localReminders: CloudSettings['readingReminders']
    try {
      localReminders = sanitizeCloudReminderSettings(getCloudReminderSettings())
    } catch {
      localReminders = undefined
    }
    if (localReminders) {
      next = { ...next, settings: { ...next.settings, readingReminders: localReminders } }
      changed = true
    }
  }

  if (changed) next = { ...next, updatedAt: new Date().toISOString() }
  return { state: changed ? next : current, changed }
}

// ---------- zapis: debounce, pending, retry ----------

function scheduleSave(delayMs: number = SAVE_DEBOUNCE_MS): void {
  if (saveTimer) clearTimeout(saveTimer)
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  saveTimer = setTimeout(() => {
    saveTimer = null
    void flushNow()
  }, delayMs)
}

function scheduleRetry(): void {
  if (retryTimer) clearTimeout(retryTimer)
  const delay = RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)]
  retryAttempt += 1
  retryTimer = setTimeout(() => {
    retryTimer = null
    if (currentUser && state) void flushNow()
  }, delay)
}

function commitState(next: CloudState): void {
  state = next
  changeVersion += 1
  const userId = currentUser?.id
  if (userId) {
    writeCache(userId, next)
    writePending(userId, next)
  }
  setSyncStatus('saving')
  scheduleSave()
}

async function upsertSnapshot(userId: string, snapshot: CloudState): Promise<void> {
  if (!supabase) throw new Error('Supabase client is not available.')
  const { error, status } = await timeoutPromise(
    supabase
      .from('librarium_state')
      .upsert({ user_id: userId, state: snapshot }, { onConflict: 'user_id' }),
    SAVE_TIMEOUT_MS,
  )
  if (error) throw withStatus(error, status)
}

async function doFlush(): Promise<void> {
  for (;;) {
    const userId = currentUser?.id
    const snapshot = state
    if (!cloudConfigured || !supabase || !userId || !snapshot) return
    const versionAtStart = changeVersion

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      writePending(userId, snapshot)
      if (currentUser?.id !== userId) return
      lastSyncError = null
      setSyncStatus('offline')
      scheduleRetry()
      return
    }

    setSyncStatus('saving')
    try {
      await upsertSnapshot(userId, snapshot)
    } catch (err) {
      if (currentUser?.id !== userId) return
      if (isPermanentCloudError(err)) {
        writePending(userId, snapshot)
        lastSyncError = saveErrorToApiError(err).message
        setSyncStatus('error')
        return
      }
      writePending(userId, snapshot)
      lastSyncError = null
      setSyncStatus('offline')
      scheduleRetry()
      return
    }

    if (currentUser?.id !== userId) return
    lastSyncError = null
    retryAttempt = 0
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }

    if (state === snapshot && changeVersion === versionAtStart) {
      if (saveTimer) {
        clearTimeout(saveTimer)
        saveTimer = null
      }
      lastSyncedState = snapshot
      clearPendingForUser(userId)
      setSyncStatus('synced')
      return
    }

    // W trakcie zapisu pojawily sie nowsze zmiany: zapisz aktualny pelny snapshot.
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (state) writePending(userId, state)
  }
}

function flushNow(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  if (!cloudConfigured || !supabase) return Promise.resolve()
  if (activeFlush) {
    if (activeFlushUserId === currentUser?.id) return activeFlush
    const previous = activeFlush
    return previous.then(() => flushNow())
  }
  activeFlushUserId = currentUser?.id ?? null
  activeFlush = doFlush().finally(() => {
    activeFlush = null
    activeFlushUserId = null
  })
  return activeFlush
}

// ---------- load / seed ----------

type AdoptMode = 'synced' | 'pending' | 'offline-cache'

function adoptLoadedState(userId: string, base: CloudState, mode: AdoptMode): CloudState {
  const reconciled = reconcileLocalPrefs(base)
  const next = reconciled.state
  if (currentUser?.id !== userId) {
    throw new ApiError(AUTH_REQUIRED_MESSAGE, 401, 'AUTH_REQUIRED')
  }
  state = next
  loadedUserId = userId
  changeVersion += 1
  writeCache(userId, next)

  if (mode === 'synced') {
    if (reconciled.changed) {
      lastSyncedState = base
      writePending(userId, next)
      lastSyncError = null
      setSyncStatus('saving')
      scheduleSave()
    } else {
      lastSyncedState = next
      clearPendingForUser(userId)
      lastSyncError = null
      setSyncStatus('synced')
    }
  } else if (mode === 'pending') {
    lastSyncedState = null
    writePending(userId, next)
    lastSyncError = null
    setSyncStatus('saving')
    void flushNow()
  } else {
    if (reconciled.changed) {
      lastSyncedState = null
      writePending(userId, next)
      lastSyncError = null
      setSyncStatus('offline')
      scheduleRetry()
    } else {
      lastSyncedState = next
      lastSyncError = null
      setSyncStatus('offline')
    }
  }
  return next
}

function adoptOfflineSeed(userId: string, seed: CloudState): CloudState {
  const reconciled = reconcileLocalPrefs(seed)
  const next = reconciled.state
  if (currentUser?.id !== userId) {
    throw new ApiError(AUTH_REQUIRED_MESSAGE, 401, 'AUTH_REQUIRED')
  }
  state = next
  loadedUserId = userId
  changeVersion += 1
  writeCache(userId, next)
  writePending(userId, next)
  lastSyncedState = null
  lastSyncError = null
  setSyncStatus('offline')
  scheduleRetry()
  return next
}

async function persistSeedAndAdopt(
  userId: string,
  seed: CloudState,
  rowExists: boolean,
): Promise<CloudState> {
  if (!supabase) throw new ApiError('Cloud library is not configured.', 503, 'CLOUD_NOT_CONFIGURED')

  const handleError = (err: unknown): CloudState => {
    assertStillUser(userId)
    if (isNetworkFailure(err)) return adoptOfflineSeed(userId, seed)
    const apiErr = saveErrorToApiError(err)
    lastSyncError = apiErr.message
    setSyncStatus('error')
    throw apiErr
  }

  if (rowExists) {
    try {
      const { error, status } = await timeoutPromise(
        supabase.from('librarium_state').update({ state: seed }).eq('user_id', userId),
        SAVE_TIMEOUT_MS,
      )
      if (error) throw withStatus(error, status)
    } catch (err) {
      return handleError(err)
    }
    return adoptLoadedState(userId, seed, 'synced')
  }

  try {
    const { error, status } = await timeoutPromise(
      supabase.from('librarium_state').insert({ user_id: userId, state: seed }),
      SAVE_TIMEOUT_MS,
    )
    if (!error) return adoptLoadedState(userId, seed, 'synced')
    if (error.code !== '23505') throw withStatus(error, status)
  } catch (err) {
    if (!(err && typeof err === 'object' && (err as { code?: unknown }).code === '23505')) {
      return handleError(err)
    }
  }

  // 23505: inne urzadzenie zdazylo wstawic wiersz. Ponowny select.
  let existingRow: { state?: unknown } | null = null
  try {
    const reselect = await timeoutPromise(
      supabase
        .from('librarium_state')
        .select('state, updated_at')
        .eq('user_id', userId)
        .maybeSingle()
        .retry(false),
      READ_TIMEOUT_MS,
    )
    if (reselect.error) throw withStatus(reselect.error, reselect.status)
    existingRow = (reselect.data as { state?: unknown } | null) ?? null
  } catch (err) {
    return handleError(err)
  }
  assertStillUser(userId)
  const cloud = existingRow ? normalizeCloudState(existingRow.state) : null
  if (cloud) return adoptLoadedState(userId, cloud, 'synced')

  try {
    if (existingRow) {
      const { error, status } = await timeoutPromise(
        supabase.from('librarium_state').update({ state: seed }).eq('user_id', userId),
        SAVE_TIMEOUT_MS,
      )
      if (error) throw withStatus(error, status)
    } else {
      const { error, status } = await timeoutPromise(
        supabase
          .from('librarium_state')
          .upsert({ user_id: userId, state: seed }, { onConflict: 'user_id' }),
        SAVE_TIMEOUT_MS,
      )
      if (error) throw withStatus(error, status)
    }
  } catch (err) {
    return handleError(err)
  }
  return adoptLoadedState(userId, seed, 'synced')
}

async function doLoadOrSeed(userId: string): Promise<CloudState> {
  if (!supabase) throw new ApiError('Cloud library is not configured.', 503, 'CLOUD_NOT_CONFIGURED')
  if (loadedUserId === userId && state) return state

  // 1. Niewyslane zmiany z poprzedniej sesji offline (last-write-wins).
  const pendingState = readPendingForUser(userId)
  if (pendingState) {
    return adoptLoadedState(userId, pendingState, 'pending')
  }

  // 2. Odczyt wiersza z chmury (timeout ~8 s).
  let row: { state?: unknown } | null = null
  let selectError: unknown = null
  try {
    const res = await timeoutPromise(
      supabase
        .from('librarium_state')
        .select('state, updated_at')
        .eq('user_id', userId)
        .maybeSingle()
        .retry(false),
      READ_TIMEOUT_MS,
    )
    if (res.error) selectError = withStatus(res.error, res.status)
    else row = (res.data as { state?: unknown } | null) ?? null
  } catch (err) {
    selectError = err
  }
  assertStillUser(userId)

  if (selectError) {
    if (isNetworkFailure(selectError)) {
      const cached = readCacheForUser(userId)
      if (cached) return adoptLoadedState(userId, cached, 'offline-cache')
      lastSyncError = 'No connection to the cloud and no offline copy available.'
      setSyncStatus('offline')
      throw new ApiError('No connection to the cloud and no offline copy available.', 503, 'OFFLINE')
    }
    const apiErr = loadErrorToApiError(selectError)
    lastSyncError = apiErr.message
    setSyncStatus('error')
    throw apiErr
  }

  // 3. Istniejacy poprawny stan: chmura wygrywa, nigdy nie nadpisujemy seedem.
  const cloud = row ? normalizeCloudState(row.state) : null
  if (cloud) {
    return adoptLoadedState(userId, cloud, 'synced')
  }

  // 4. Brak wiersza albo pusty/niepoprawny state: seed z lokalnych zrodel.
  const seed = await buildSeedState(userId)
  assertStillUser(userId)
  return persistSeedAndAdopt(userId, seed, row !== null)
}

async function loadOrSeedState(): Promise<CloudState> {
  const userId = await requireUserId()
  if (state && loadedUserId === userId) return state
  if (loadPromise && loadPromiseUserId === userId) return loadPromise
  setSyncStatus('loading')
  lastSyncError = null
  const promise = doLoadOrSeed(userId)
  loadPromise = promise
  loadPromiseUserId = userId
  try {
    return await promise
  } finally {
    if (loadPromise === promise) {
      loadPromise = null
      loadPromiseUserId = null
    }
  }
}

// ---------- pozostale helpery ----------

async function loadCoverManifest(): Promise<Record<string, string> | null> {
  if (coverManifestCache) return coverManifestCache
  try {
    const res = await fetchWithTimeout(
      '/covers/manifest.json',
      { headers: { Accept: 'application/json' } },
      4000,
    )
    if (!res.ok) return null
    const parsed = (await res.json()) as { covers?: Record<string, { url?: unknown }> }
    const map: Record<string, string> = {}
    if (parsed && parsed.covers && typeof parsed.covers === 'object') {
      for (const [bookId, entry] of Object.entries(parsed.covers)) {
        if (entry && typeof entry.url === 'string' && entry.url.startsWith('/covers/')) {
          map[bookId] = entry.url
        }
      }
    }
    coverManifestCache = map
    return map
  } catch {
    return null
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

// ---------- zdarzenia: przypomnienia, online, visibility ----------

const CLOUD_REMINDER_KEYS = new Set(['expiryEnabled'])

function handleRemindersChanged(event: Event): void {
  if (suppressLocalEvents) return
  if (!cloudConfigured || !currentUser || !state) return
  const detail = (event as CustomEvent<{ settings?: unknown; changed?: unknown } | undefined>).detail
  if (detail && typeof detail === 'object' && Array.isArray(detail.changed)) {
    // Zmiany tylko pol urzadzenia (firstLaunchAt, scheduledSignature) nie ida do chmury.
    const relevant = detail.changed.some(
      (key) => typeof key === 'string' && CLOUD_REMINDER_KEYS.has(key),
    )
    if (!relevant) return
  }
  const raw =
    detail && typeof detail === 'object' && 'settings' in detail
      ? detail.settings
      : getReminderSettings()
  const sanitized = sanitizeCloudReminderSettings(raw)
  if (!sanitized) return
  const existing = sanitizeCloudReminderSettings(state.settings.readingReminders)
  if (existing && existing.expiryEnabled === sanitized.expiryEnabled) return
  const merged = { ...(existing ?? {}), ...sanitized }
  const next: CloudState = {
    ...state,
    settings: { ...state.settings, readingReminders: merged },
    updatedAt: nowIso(),
  }
  commitState(next)
}

function handleOnline(): void {
  if (!cloudConfigured || !currentUser || !state) return
  const userId = currentUser.id
  if (state !== lastSyncedState || hasPendingForUser(userId)) {
    void flushNow()
  }
}

function handleVisibilityChange(): void {
  if (typeof document === 'undefined') return
  if (!cloudConfigured || !currentUser || !state) return
  const userId = currentUser.id
  const hasPending = state !== lastSyncedState || hasPendingForUser(userId)
  if (!hasPending) return
  if (document.visibilityState === 'visible' || document.visibilityState === 'hidden') {
    void flushNow()
  }
}

function installGlobalListeners(): void {
  if (globalListenersInstalled || typeof window === 'undefined') return
  globalListenersInstalled = true
  window.addEventListener('online', handleOnline)
  window.addEventListener(REMINDERS_CHANGED_EVENT, handleRemindersChanged)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }
}

// ---------- CloudApi ----------

async function getLibrary(): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  return buildLibraryResponse(current)
}

async function createBook(input: CloudCreateBookInput): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  const now = nowIso()
  const result = createBookInState(current, input, { now })
  commitState(result.state)
  return buildLibraryResponse(result.state)
}

async function patchBook(id: string, patch: CloudBookPatch): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  const now = nowIso()
  const result = patchBookInState(current, id, patch, now)
  commitState(result.state)
  return buildLibraryResponse(result.state)
}

async function deleteBook(id: string): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  const now = nowIso()
  // Miękkie usunięcie: książka i jej notatki/okładka zostają do przywrócenia z archiwum.
  const result = deleteBookInState(current, id, now)
  commitState(result.state)
  return buildLibraryResponse(result.state)
}

async function restoreBook(id: string): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  const now = nowIso()
  const result = restoreBookInState(current, id, now)
  commitState(result.state)
  return buildLibraryResponse(result.state)
}

async function purgeArchivedBook(id: string): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  const userId = getUserIdOrThrow()
  const now = nowIso()
  const result = purgeArchivedBookInState(current, id, now)
  commitState(result.state)
  const safeId = sanitizeBookId(id)
  void Promise.all([
    removeFolderBestEffort(userId, `${userId}/note-attachments/${safeId}`),
    removeFolderBestEffort(userId, `${userId}/covers/${safeId}`),
  ])
  return buildLibraryResponse(result.state)
}

async function reorder(orderedIds: string[], queueState: QueueState): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  const now = nowIso()
  const result = reorderQueueInState(current, orderedIds, queueState, now)
  if (!result.changed) return buildLibraryResponse(current)
  commitState(result.state)
  return buildLibraryResponse(result.state)
}

async function createShelf(input: CloudCreateShelfInput): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  const now = nowIso()
  const result = createShelfInState(current, input, now)
  commitState(result.state)
  return buildLibraryResponse(result.state)
}

async function updateShelf(id: string, input: CloudUpdateShelfInput): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  const now = nowIso()
  const result = updateShelfInState(current, id, input, now)
  commitState(result.state)
  return buildLibraryResponse(result.state)
}

async function deleteShelf(id: string): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  const now = nowIso()
  const result = deleteShelfInState(current, id, now)
  commitState(result.state)
  return buildLibraryResponse(result.state)
}

async function reorderShelf(shelf: string, orderedIds: string[]): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  const now = nowIso()
  const result = reorderShelfInState(current, shelf, orderedIds, now)
  if (!result.changed) return buildLibraryResponse(current)
  commitState(result.state)
  return buildLibraryResponse(result.state)
}

async function uploadBookCover(id: string, dataUrl: string): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  if (!current.books.some((book) => book.id === id)) {
    throw new ApiError('Book not found.', 404)
  }
  const decoded = decodeCoverDataUrl(dataUrl)
  const userId = getUserIdOrThrow()
  const fileId = `cov_${randomUuid()}`
  const path = `${userId}/covers/${sanitizeBookId(id)}/${fileId}.${decoded.ext}`
  try {
    await uploadObject(path, decoded.bytes, decoded.mime)
  } catch (err) {
    throw storageErrorToApiError(err, 'Could not upload the cover. Try again.')
  }
  const next = cloneCloudState(current)
  const book = next.books.find((item) => item.id === id)!
  const previous = book.coverUrl
  const now = nowIso()
  book.coverUrl = `${CLOUD_PREFIX}${path}`
  book.updatedAt = now
  next.updatedAt = now
  commitState(next)
  if (typeof previous === 'string' && isCloudCover(previous)) {
    void removeOwnObjectsBestEffort(userId, [cloudCoverPath(previous)])
  }
  return buildLibraryResponse(next)
}

async function deleteBookCover(id: string): Promise<LibraryResponse> {
  const current = await loadOrSeedState()
  const book = current.books.find((item) => item.id === id)
  if (!book) throw new ApiError('Book not found.', 404)
  const userId = getUserIdOrThrow()
  const previous = book.coverUrl
  let builtinUrl: string | undefined
  if (typeof previous === 'string' && isCloudCover(previous)) {
    void removeOwnObjectsBestEffort(userId, [cloudCoverPath(previous)])
    const manifest = await loadCoverManifest()
    builtinUrl = manifest?.[id]
  } else if (typeof previous === 'string' && previous.startsWith('/covers/')) {
    builtinUrl = previous
  } else {
    const manifest = await loadCoverManifest()
    builtinUrl = manifest?.[id]
  }
  const next = cloneCloudState(current)
  const target = next.books.find((item) => item.id === id)!
  const now = nowIso()
  if (builtinUrl) target.coverUrl = builtinUrl
  else delete target.coverUrl
  target.updatedAt = now
  next.updatedAt = now
  commitState(next)
  return buildLibraryResponse(next)
}

async function getNotes(id: string): Promise<{ markdown: string; attachments: NoteAttachment[] }> {
  const current = await loadOrSeedState()
  if (!current.books.some((book) => book.id === id)) {
    throw new ApiError('Book not found.', 404)
  }
  const note = current.notes[id]
  return {
    markdown: note?.text ?? '',
    attachments: await resolveAttachmentsView(note?.attachments ?? []),
  }
}

async function putNotes(id: string, markdown: string): Promise<{ ok: boolean; markdown: string }> {
  const current = await loadOrSeedState()
  const result = putNotesInState(current, id, markdown, nowIso())
  commitState(result.state)
  return { ok: true, markdown }
}

async function uploadNoteAttachment(
  id: string,
  dataUrl: string,
  name?: string,
): Promise<{ attachment: NoteAttachment; attachments: NoteAttachment[] }> {
  const current = await loadOrSeedState()
  if (!current.books.some((book) => book.id === id)) {
    throw new ApiError('Book not found.', 404)
  }
  const decoded = decodeNoteAttachmentDataUrl(dataUrl)
  const userId = getUserIdOrThrow()
  const attachmentId = `att_${randomUuid()}`
  const path = `${userId}/note-attachments/${sanitizeBookId(id)}/${attachmentId}.${decoded.ext}`
  try {
    await uploadObject(path, decoded.bytes, decoded.mime)
  } catch (err) {
    throw storageErrorToApiError(err, 'Could not upload the attachment. Try again.')
  }
  const createdAt = nowIso()
  const record: CloudAttachment = {
    id: attachmentId,
    name: normalizeAttachmentName(name, decoded.ext),
    kind: decoded.kind,
    path,
    createdAt,
  }
  const next = addAttachmentToState(current, id, record, createdAt)
  commitState(next)
  const urls = await resolveSignedUrls([path])
  const attachment: NoteAttachment = {
    id: record.id,
    url: urls.get(path) ?? '',
    kind: record.kind,
    name: record.name,
    createdAt: record.createdAt,
  }
  const attachments = await resolveAttachmentsView(next.notes[id]?.attachments ?? [])
  return { attachment, attachments }
}

async function deleteNoteAttachment(
  id: string,
  attachmentId: string,
): Promise<{ attachments: NoteAttachment[] }> {
  const current = await loadOrSeedState()
  const userId = getUserIdOrThrow()
  const result = deleteNoteAttachmentFromState(current, id, attachmentId, nowIso())
  commitState(result.state)
  void removeOwnObjectsBestEffort(userId, [result.removed.path])
  const attachments = await resolveAttachmentsView(result.state.notes[id]?.attachments ?? [])
  return { attachments }
}

// ---------- profil: pseudonim + zdjecie (settings.profile) ----------

function isOwnProfileAvatarPath(userId: string, path: unknown): path is string {
  return (
    typeof path === 'string' &&
    isOwnStoragePath(userId, path) &&
    path.startsWith(`${userId}/profile/`) &&
    !path.includes('..')
  )
}

async function resolveProfileView(current: CloudState): Promise<CloudProfileView> {
  const profile = sanitizeCloudProfile(current.settings.profile)
  const avatarPath = profile?.avatarPath
  let avatarUrl: string | undefined
  if (avatarPath) {
    const urls = await resolveSignedUrls([avatarPath])
    avatarUrl = urls.get(avatarPath)
  }
  const view: CloudProfileView = {
    displayName: profile?.displayName ?? '',
    email: currentUser?.email ?? null,
  }
  if (avatarUrl) view.avatarUrl = avatarUrl
  if (avatarPath) view.avatarPath = avatarPath
  return view
}

async function getProfile(): Promise<CloudProfileView> {
  const current = await loadOrSeedState()
  return resolveProfileView(current)
}

async function updateProfile(input: { displayName?: unknown }): Promise<CloudProfileView> {
  const current = await loadOrSeedState()
  const displayName = normalizeProfileDisplayName(input?.displayName)
  const existing = sanitizeCloudProfile(current.settings.profile)
  if ((existing?.displayName ?? '') === displayName) {
    return resolveProfileView(current)
  }
  const next = cloneCloudState(current)
  const profile: CloudProfile = { ...(existing ?? {}) }
  if (displayName) profile.displayName = displayName
  else delete profile.displayName
  const sanitized = sanitizeCloudProfile(profile)
  const settings: CloudSettings = { ...next.settings }
  if (sanitized) settings.profile = sanitized
  else delete settings.profile
  next.settings = settings
  next.updatedAt = nowIso()
  commitState(next)
  const view = await resolveProfileView(next)
  emitProfile(view)
  return view
}

async function uploadProfileAvatar(dataUrl: string): Promise<CloudProfileView> {
  const current = await loadOrSeedState()
  // Walidacja: format obrazu (magic bytes) i limit 8 MB.
  const decoded = decodeCoverDataUrl(dataUrl)
  const userId = getUserIdOrThrow()
  const path = `${userId}/profile/avatar-${Date.now()}.${decoded.ext}`
  try {
    await uploadObject(path, decoded.bytes, decoded.mime)
  } catch (err) {
    throw storageErrorToApiError(err, 'Could not upload the photo. Try again.')
  }
  const next = cloneCloudState(current)
  const existing = sanitizeCloudProfile(next.settings.profile)
  const previous = existing?.avatarPath
  const profile: CloudProfile = { ...(existing ?? {}) }
  profile.avatarPath = path
  profile.avatarUpdatedAt = nowIso()
  next.settings = { ...next.settings, profile }
  next.updatedAt = nowIso()
  commitState(next)
  if (previous && previous !== path && isOwnProfileAvatarPath(userId, previous)) {
    void removeOwnObjectsBestEffort(userId, [previous])
  }
  signedUrlCache.delete(path)
  const view = await resolveProfileView(next)
  emitProfile(view)
  return view
}

async function deleteProfileAvatar(): Promise<CloudProfileView> {
  const current = await loadOrSeedState()
  const userId = getUserIdOrThrow()
  const existing = sanitizeCloudProfile(current.settings.profile)
  const previous = existing?.avatarPath
  if (!existing || !previous) return resolveProfileView(current)
  const next = cloneCloudState(current)
  const profile: CloudProfile = { ...existing }
  delete profile.avatarPath
  delete profile.avatarUpdatedAt
  const sanitized = sanitizeCloudProfile(profile)
  const settings: CloudSettings = { ...next.settings }
  if (sanitized) settings.profile = sanitized
  else delete settings.profile
  next.settings = settings
  next.updatedAt = nowIso()
  commitState(next)
  if (isOwnProfileAvatarPath(userId, previous)) {
    void removeOwnObjectsBestEffort(userId, [previous])
  }
  const view = await resolveProfileView(next)
  emitProfile(view)
  return view
}

function subscribeProfile(cb: (profile: CloudProfileView) => void): () => void {
  profileListeners.add(cb)
  return () => {
    profileListeners.delete(cb)
  }
}

export const cloudApi: CloudApi = {
  getAuthState: () => authState,
  subscribeAuth: (cb) => {
    authListeners.add(cb)
    return () => {
      authListeners.delete(cb)
    }
  },
  signInWithGoogle,
  signOut,
  getAuthError: () => lastAuthError,
  clearAuthError: () => {
    lastAuthError = null
  },

  getSyncStatus: () => syncStatus,
  getSyncError: () => lastSyncError,
  subscribeSyncStatus: (cb) => {
    syncListeners.add(cb)
    return () => {
      syncListeners.delete(cb)
    }
  },
  flushNow,

  getLibrary,
  createBook,
  patchBook,
  deleteBook,
  restoreBook,
  purgeArchivedBook,
  uploadBookCover,
  deleteBookCover,
  reorder,
  createShelf,
  updateShelf,
  deleteShelf,
  reorderShelf,
  getNotes,
  putNotes,
  uploadNoteAttachment,
  deleteNoteAttachment,
  getProfile,
  updateProfile,
  uploadProfileAvatar,
  deleteProfileAvatar,
  subscribeProfile,
}

// ---------- start modulu ----------

if (cloudConfigured && supabase) {
  installGlobalListeners()
  void initAuth()
} else {
  authState = { status: 'unconfigured' }
  syncStatus = 'idle'
  markAuthSettled()
}

// eksport pomocniczy dla testow/logiki (nieuzywany w UI)
export function cloudStorageKeys(): { cache: string; pending: string } {
  return { cache: CACHE_KEY, pending: PENDING_KEY }
}
