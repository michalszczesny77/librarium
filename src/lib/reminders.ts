/**
 * Lokalne powiadomienia Librarium (Capacitor Local Notifications):
 * - przypomnienie o wygaśnięciu podpisu Apple ID (2001, dzień przed wygaśnięciem, 10:00),
 * na podstawie firstLaunchAt + 6 dni.
 *
 * Ustawienia trzymamy w localStorage (biblioteka-reminders-v1).
 * Na web (brak natywnego pluginu) funkcje są bezpieczne i nic nie planują.
 */
import { Capacitor } from '@capacitor/core'
import type { LocalNotificationSchema, LocalNotificationsPlugin } from '@capacitor/local-notifications'

export type ReminderPermission = 'granted' | 'denied' | 'prompt' | 'unavailable'

export interface ReminderSettings {
  expiryEnabled: boolean
  firstLaunchAt?: string
  scheduledSignature?: string
}

export interface ExpiryInfo {
  firstLaunchAt: string | null
  expiryAt: string | null
  reminderAt: string | null
  expired: boolean
}

export interface ExpirySyncResult {
  native: boolean
  permission: ReminderPermission
  scheduled: boolean
  already?: boolean
  error?: boolean
}

export interface ReminderSyncResult {
  native: boolean
  permission: ReminderPermission
  scheduled: number[]
  error?: boolean
}

export type NotificationAction =
  | { type: 'expiry'; actionId: string }
  | { type: 'unknown'; actionId: string }

export const REMINDERS_STORAGE_KEY = 'biblioteka-reminders-v1'
export const REMINDERS_CHANGED_EVENT = 'biblioteka:reminders-changed'

export const EXPIRY_NOTIFICATION_ID = 2001

/** Identyfikatory dawnych przypomnień o czytaniu (sprzątane przy starcie). */
const LEGACY_READING_IDS = [1001, 1002]

export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = {
  expiryEnabled: true,
}

const EXPIRY_DAYS = 7
const EXPIRY_REMINDER_DAYS_BEFORE = 1
const EXPIRY_REMINDER_HOUR = 10

// Proxy pluginu Capacitor ma pułapkę na `then`, wiec nie zwracamy go wprost
// z Promise (asymilacja thenable wywolalaby fikcyjna metode "then()").
interface PluginEntry {
  plugin: LocalNotificationsPlugin
}
let pluginPromise: Promise<PluginEntry | null> | null = null
let queue: Promise<void> = Promise.resolve()

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

// ---------- Ustawienia ----------

function isValidISO(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !Number.isNaN(Date.parse(value))
}

function readStoredSettings(): Partial<ReminderSettings> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(REMINDERS_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Partial<ReminderSettings>
  } catch {
    return {}
  }
}

function writeStoredSettings(settings: ReminderSettings, changedKeys: string[] = []): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    /* ignorujemy błąd zapisu */
  }
  try {
    window.dispatchEvent(
      new CustomEvent(REMINDERS_CHANGED_EVENT, {
        detail: { settings: { ...settings }, changed: [...changedKeys] },
      }),
    )
  } catch {
    /* bez CustomEvent zostaje sam zapis */
  }
}

export function getReminderSettings(): ReminderSettings {
  const stored = readStoredSettings()
  const settings: ReminderSettings = {
    expiryEnabled:
      typeof stored.expiryEnabled === 'boolean'
        ? stored.expiryEnabled
        : DEFAULT_REMINDER_SETTINGS.expiryEnabled,
  }
  if (isValidISO(stored.firstLaunchAt)) settings.firstLaunchAt = stored.firstLaunchAt
  if (typeof stored.scheduledSignature === 'string') {
    settings.scheduledSignature = stored.scheduledSignature
  }
  return settings
}

export function updateReminderSettings(patch: Partial<ReminderSettings>): ReminderSettings {
  const current = getReminderSettings()
  const next: ReminderSettings = { ...current }
  if (typeof patch.expiryEnabled === 'boolean') next.expiryEnabled = patch.expiryEnabled
  if (patch.firstLaunchAt !== undefined) next.firstLaunchAt = patch.firstLaunchAt
  if (patch.scheduledSignature !== undefined) next.scheduledSignature = patch.scheduledSignature
  if (!isValidISO(next.firstLaunchAt)) delete next.firstLaunchAt
  writeStoredSettings(next, Object.keys(patch))
  return next
}

// ---------- Synchronizacja z chmurą (eksporty dodatkowe) ----------

/** Zapisane lokalnie ustawienia albo null, gdy uzytkownik jeszcze ich nie zmienial. */
export function getStoredReminderSettings(): ReminderSettings | null {
  const stored = readStoredSettings()
  if (Object.keys(stored).length === 0) return null
  return getReminderSettings()
}

/** Ustawienia przypomnien do zapisu w chmurze (bez stanu urzadzenia: scheduledSignature, firstLaunchAt). */
export function getCloudReminderSettings(): Partial<ReminderSettings> | null {
  const stored = readStoredSettings()
  if (Object.keys(stored).length === 0) return null
  const settings = getReminderSettings()
  return { expiryEnabled: settings.expiryEnabled }
}

/**
 * Wciela ustawienia z chmury do localStorage (zachowujac lokalne firstLaunchAt i scheduledSignature).
 * Zwraca true, gdy cos sie zmienilo.
 */
export function importReminderSettings(remote: unknown): boolean {
  if (!remote || typeof remote !== 'object' || Array.isArray(remote)) return false
  const raw = remote as Record<string, unknown>
  if (typeof raw.expiryEnabled !== 'boolean') return false
  const current = getReminderSettings()
  if (raw.expiryEnabled === current.expiryEnabled) return false
  updateReminderSettings({ expiryEnabled: raw.expiryEnabled })
  return true
}

/** Zapisuje firstLaunchAt przy pierwszym uruchomieniu (jeśli jeszcze go nie ma). */
export function ensureFirstLaunchAt(): ReminderSettings {
  const current = getReminderSettings()
  if (current.firstLaunchAt) return current
  return updateReminderSettings({ firstLaunchAt: new Date().toISOString() })
}

function addLocalDays(base: Date, days: number): Date {
  const next = new Date(base.getTime())
  next.setDate(next.getDate() + days)
  return next
}

/**
 * Daty podpisu: pierwsze uruchomienie + 7 dni (wygaśnięcie),
 * przypomnienie: + 6 dni o 10:00 czasu lokalnego (dzień przed wygaśnięciem).
 */
export function getExpiryInfo(settings: ReminderSettings = getReminderSettings()): ExpiryInfo {
  const first = isValidISO(settings.firstLaunchAt) ? new Date(settings.firstLaunchAt) : null
  if (!first) {
    return { firstLaunchAt: null, expiryAt: null, reminderAt: null, expired: false }
  }
  const expiry = addLocalDays(first, EXPIRY_DAYS)
  const reminder = addLocalDays(first, EXPIRY_DAYS - EXPIRY_REMINDER_DAYS_BEFORE)
  reminder.setHours(EXPIRY_REMINDER_HOUR, 0, 0, 0)
  return {
    firstLaunchAt: first.toISOString(),
    expiryAt: expiry.toISOString(),
    reminderAt: reminder.toISOString(),
    expired: Date.now() > expiry.getTime(),
  }
}

// ---------- Plugin / uprawnienia ----------

export function isNativeNotificationsAvailable(): boolean {
  try {
    if (Capacitor.isNativePlatform?.()) return true
  } catch {
    /* sprawdzamy fallback na window.Capacitor */
  }
  if (typeof window !== 'undefined') {
    const cap = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
    try {
      return Boolean(cap?.isNativePlatform?.())
    } catch {
      return false
    }
  }
  return false
}

function getPlugin(): Promise<PluginEntry | null> {
  if (!pluginPromise) {
    pluginPromise = (async () => {
      try {
        const mod = await import('@capacitor/local-notifications')
        const plugin = mod.LocalNotifications
        return plugin ? { plugin } : null
      } catch {
        return null
      }
    })()
  }
  return pluginPromise
}

function normalizePermission(value: unknown): ReminderPermission {
  if (value === 'granted') return 'granted'
  if (value === 'denied') return 'denied'
  if (value === 'prompt' || value === 'prompt-with-rationale') return 'prompt'
  return 'unavailable'
}

async function getPermissionWith(plugin: LocalNotificationsPlugin): Promise<ReminderPermission> {
  try {
    const status = await plugin.checkPermissions()
    return normalizePermission(status?.display)
  } catch {
    return 'unavailable'
  }
}

async function requestPermissionWith(plugin: LocalNotificationsPlugin): Promise<ReminderPermission> {
  try {
    const status = await plugin.requestPermissions()
    return normalizePermission(status?.display)
  } catch {
    return 'denied'
  }
}

/** Sprawdza uprawnienie do powiadomień (na web: 'unavailable'). */
export async function getNotificationPermission(): Promise<ReminderPermission> {
  if (!isNativeNotificationsAvailable()) return 'unavailable'
  const entry = await getPlugin()
  if (!entry) return 'unavailable'
  return getPermissionWith(entry.plugin)
}

/** Pokazuje systemowy prompt o powiadomienia (na web: 'unavailable'). */
export async function requestNotificationPermission(): Promise<ReminderPermission> {
  if (!isNativeNotificationsAvailable()) return 'unavailable'
  const entry = await getPlugin()
  if (!entry) return 'unavailable'
  return requestPermissionWith(entry.plugin)
}

async function getPendingIds(plugin: LocalNotificationsPlugin): Promise<Set<number> | null> {
  try {
    const pending = await plugin.getPending()
    const list = pending?.notifications ?? []
    return new Set(list.map((notification) => notification.id))
  } catch {
    return null
  }
}

// ---------- Planowanie: podpis apki ----------

async function syncExpiryInternal(): Promise<ExpirySyncResult> {
  const settings = getReminderSettings()
  if (!isNativeNotificationsAvailable()) {
    return { native: false, permission: 'unavailable', scheduled: false }
  }
  const entry = await getPlugin()
  if (!entry) {
    return { native: true, permission: 'unavailable', scheduled: false, error: true }
  }
  const plugin = entry.plugin
  const permission = await getPermissionWith(plugin)
  if (permission !== 'granted') {
    if (!settings.expiryEnabled) {
      try {
        await plugin.cancel({ notifications: [{ id: EXPIRY_NOTIFICATION_ID }] })
      } catch {
        /* ignorujemy */
      }
    }
    return { native: true, permission, scheduled: false }
  }

  try {
    const pendingIds = await getPendingIds(plugin)
    const hasPending = pendingIds?.has(EXPIRY_NOTIFICATION_ID) ?? false
    if (!settings.expiryEnabled) {
      if (hasPending) {
        await plugin.cancel({ notifications: [{ id: EXPIRY_NOTIFICATION_ID }] })
      }
      return { native: true, permission, scheduled: false }
    }
    if (hasPending) {
      return { native: true, permission, scheduled: false, already: true }
    }
    const info = getExpiryInfo(settings)
    if (!info.reminderAt) return { native: true, permission, scheduled: false }
    const target = new Date(info.reminderAt)
    if (Number.isNaN(target.getTime()) || target.getTime() <= Date.now()) {
      return { native: true, permission, scheduled: false }
    }
    const notification: LocalNotificationSchema = {
      id: EXPIRY_NOTIFICATION_ID,
      title: 'App signature expires tomorrow',
      body: 'Open Xcode on your Mac and run the app again on your iPhone to renew the signature.',
      extra: { kind: 'expiry' },
      schedule: { at: target, allowWhileIdle: true },
    }
    await plugin.schedule({ notifications: [notification] })
    return { native: true, permission, scheduled: true }
  } catch (err) {
    console.warn('[reminders] Could not schedule the signature reminder:', err)
    return { native: true, permission, scheduled: false, error: true }
  }
}

/** Planuje jednorazowe przypomnienie o wygaśnięciu podpisu (jeśli brak pending 2001). */
export function syncExpiryReminder(): Promise<ExpirySyncResult> {
  return serialize(() => syncExpiryInternal())
}

/** Synchronizuje powiadomienia po zmianie ustawień w RemindersSheet. */
export function syncAllReminders(): Promise<ReminderSyncResult> {
  return serialize(async () => {
    const expiry = await syncExpiryInternal()
    return {
      native: expiry.native,
      permission: expiry.permission,
      scheduled: expiry.scheduled ? [EXPIRY_NOTIFICATION_ID] : [],
      error: Boolean(expiry.error),
    }
  })
}

/**
 * Start apki / powrót do aktywnej apki: zapis firstLaunchAt i automatyczne
 * zaplanowanie przypomnienia o podpisie (tylko gdy natywny plugin jest dostępny).
 */
export async function initReminders(): Promise<void> {
  ensureFirstLaunchAt()
  if (!isNativeNotificationsAvailable()) return
  await serialize(async () => {
    try {
      const entry = await getPlugin()
      if (!entry) return
      const plugin = entry.plugin
      // Sprzątamy ewentualne stare powiadomienia o czytaniu z poprzednich wersji apki.
      try {
        await plugin.cancel({
          notifications: LEGACY_READING_IDS.map((id) => ({ id })),
        })
      } catch {
        /* brak starych powiadomień nie blokuje startu */
      }
      const settings = getReminderSettings()
      let permission = await getPermissionWith(plugin)
      if (permission === 'prompt' && settings.expiryEnabled) {
        permission = await requestPermissionWith(plugin)
      }
      if (permission !== 'granted') return
      await syncExpiryInternal()
    } catch (err) {
      console.warn('[reminders] Could not initialize notifications:', err)
    }
  })
}

// ---------- Zdarzenia z powiadomień ----------

/**
 * Nasłuchuje tapnięć w lokalne powiadomienia (np. przypomnienie o podpisie).
 * Zwraca funkcję odsubskrybowania (na web: no-op).
 */
export async function registerNotificationActionListener(
  cb: (action: NotificationAction) => void,
): Promise<() => void> {
  if (!isNativeNotificationsAvailable()) return () => {}
  const entry = await getPlugin()
  if (!entry) return () => {}
  try {
    const handle = await entry.plugin.addListener('localNotificationActionPerformed', (event) => {
      const actionId = typeof event.actionId === 'string' ? event.actionId : 'tap'
      if (actionId === 'dismiss') return
      const extra = (event.notification as { extra?: unknown } | undefined)?.extra
      if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
        const data = extra as { kind?: unknown }
        if (data.kind === 'expiry') {
          cb({ type: 'expiry', actionId })
          return
        }
      }
      cb({ type: 'unknown', actionId })
    })
    return () => {
      void handle.remove().catch(() => undefined)
    }
  } catch {
    return () => {}
  }
}
