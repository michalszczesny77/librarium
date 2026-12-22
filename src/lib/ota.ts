import { Capacitor } from '@capacitor/core'

const OTA_REPO = 'michalszczesny77/librarium'
const OTA_MANIFEST_URL = `https://raw.githubusercontent.com/${OTA_REPO}/ota-manifest/latest.json`

/** Build identifier baked into the JS bundle. CI sets it to 1.0.<run_number>. */
export const APP_BUILD_VERSION =
  (import.meta.env.VITE_BUILD_VERSION as string | undefined)?.trim() || '0.1.0'

export interface OtaManifest {
  version: string
  url: string
  checksum?: string
}

export function isOtaSupported(): boolean {
  return Capacitor.isNativePlatform()
}

function parseVersion(value: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function shouldOfferUpdate(
  manifest: OtaManifest,
  currentVersion: string = APP_BUILD_VERSION,
): boolean {
  if (manifest.version === currentVersion) return false
  const next = parseVersion(manifest.version)
  const current = parseVersion(currentVersion)
  if (!next || !current) return true
  for (let index = 0; index < 3; index += 1) {
    if (next[index] !== current[index]) return next[index] > current[index]
  }
  return false
}

export function parseOtaManifest(payload: unknown): OtaManifest | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const raw = payload as Record<string, unknown>
  if (typeof raw.version !== 'string' || !/^[0-9A-Za-z._-]+$/.test(raw.version)) return null
  if (typeof raw.url !== 'string' || !raw.url.startsWith('https://')) return null
  const checksum =
    typeof raw.checksum === 'string' && /^[0-9a-f]{64}$/i.test(raw.checksum)
      ? raw.checksum.toLowerCase()
      : undefined
  if (!checksum) return null
  return { version: raw.version, url: raw.url, checksum }
}

export async function fetchOtaManifest(signal?: AbortSignal): Promise<OtaManifest | null> {
  const url = `${OTA_MANIFEST_URL}?t=${Date.now()}`
  const response = await fetch(url, {
    method: 'GET',
    cache: 'no-store',
    ...(signal ? { signal } : {}),
  })
  if (!response.ok) {
    throw new Error(`Update check failed with HTTP ${response.status}.`)
  }
  const payload: unknown = await response.json()
  return parseOtaManifest(payload)
}

/** Confirms the current bundle loaded successfully so the updater doesn't roll it back. */
export async function announceAppReady(): Promise<void> {
  if (!isOtaSupported()) return
  try {
    const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
    await CapacitorUpdater.notifyAppReady()
  } catch (err) {
    console.warn('[ota] notifyAppReady failed:', err)
  }
}

/**
 * Downloads a bundle and switches to it. On success the plugin reloads the
 * WebView and the promise never resolves because the JS context is replaced.
 */
export async function downloadAndApplyUpdate(manifest: OtaManifest): Promise<void> {
  if (!isOtaSupported()) throw new Error('Updates are only available in the native app.')
  const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
  const bundle = await CapacitorUpdater.download({
    url: manifest.url,
    version: manifest.version,
    ...(manifest.checksum ? { checksum: manifest.checksum } : {}),
  })
  await CapacitorUpdater.set({ id: bundle.id })
}
