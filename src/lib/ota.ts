import { Capacitor } from '@capacitor/core'

const OTA_REPO = 'michalszczesny77/librarium'
const OTA_RELEASES_URL = `https://api.github.com/repos/${OTA_REPO}/releases?per_page=10`
const OTA_ASSET_NAME = 'librarium-mobile-bundle.zip'
const OTA_TAG_PREFIX = 'ota-'

/** Build identifier baked into the JS bundle. CI sets it to 1.0.<run_number>. */
export const APP_BUILD_VERSION =
  (import.meta.env.VITE_BUILD_VERSION as string | undefined)?.trim() || '0.1.0'

export interface OtaManifest {
  version: string
  url: string
  checksum?: string
  releaseUrl?: string
}

interface GitHubReleaseAsset {
  name?: unknown
  browser_download_url?: unknown
  digest?: unknown
}

interface GitHubRelease {
  tag_name?: unknown
  html_url?: unknown
  draft?: unknown
  assets?: unknown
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

export function parseOtaReleases(payload: unknown): OtaManifest | null {
  if (!Array.isArray(payload)) return null
  for (const raw of payload) {
    if (!raw || typeof raw !== 'object') continue
    const release = raw as GitHubRelease
    if (release.draft === true) continue
    if (typeof release.tag_name !== 'string' || !release.tag_name.startsWith(OTA_TAG_PREFIX)) {
      continue
    }
    const version = release.tag_name.slice(OTA_TAG_PREFIX.length)
    if (!/^[0-9A-Za-z._-]+$/.test(version)) continue
    const assets = Array.isArray(release.assets) ? (release.assets as GitHubReleaseAsset[]) : []
    const asset = assets.find(
      (candidate) => candidate && candidate.name === OTA_ASSET_NAME,
    )
    if (!asset || typeof asset.browser_download_url !== 'string') continue
    const digest =
      typeof asset.digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(asset.digest)
        ? asset.digest.slice('sha256:'.length).toLowerCase()
        : undefined
    return {
      version,
      url: asset.browser_download_url,
      ...(digest ? { checksum: digest } : {}),
      ...(typeof release.html_url === 'string' ? { releaseUrl: release.html_url } : {}),
    }
  }
  return null
}

export async function fetchOtaManifest(signal?: AbortSignal): Promise<OtaManifest | null> {
  const response = await fetch(OTA_RELEASES_URL, {
    method: 'GET',
    cache: 'no-store',
    headers: {
      Accept: 'application/vnd.github+json',
    },
    ...(signal ? { signal } : {}),
  })
  if (!response.ok) {
    throw new Error(`Update check failed with HTTP ${response.status}.`)
  }
  const payload: unknown = await response.json()
  return parseOtaReleases(payload)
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
