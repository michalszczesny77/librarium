import { useCallback, useEffect, useRef, useState } from 'react'
import { App } from '@capacitor/app'
import { ArrowDownToLine, Loader2 } from 'lucide-react'
import {
  announceAppReady,
  downloadAndApplyUpdate,
  fetchOtaManifest,
  isOtaSupported,
  shouldOfferUpdate,
  type OtaManifest,
} from '../lib/ota.js'

type Phase = 'idle' | 'available' | 'downloading' | 'error'

interface PromptState {
  phase: Phase
  manifest: OtaManifest | null
  error: string | null
}

const IDLE: PromptState = { phase: 'idle', manifest: null, error: null }

export function UpdatePrompt(): JSX.Element | null {
  const [state, setState] = useState<PromptState>(IDLE)
  const busyRef = useRef(false)
  const dismissedVersionRef = useRef<string | null>(null)

  const checkForUpdate = useCallback(async () => {
    if (!isOtaSupported() || busyRef.current) return
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
      const timer = controller ? setTimeout(() => controller.abort(), 10000) : null
      let manifest: OtaManifest | null = null
      try {
        manifest = await fetchOtaManifest(controller?.signal)
      } finally {
        if (timer) clearTimeout(timer)
      }
      if (!manifest || !manifest.checksum || !shouldOfferUpdate(manifest)) return
      if (dismissedVersionRef.current === manifest.version) return
      if (busyRef.current) return
      setState((previous) => {
        if (previous.phase === 'downloading') return previous
        if (previous.phase === 'available' && previous.manifest?.version === manifest.version) {
          return previous
        }
        return { phase: 'available', manifest, error: null }
      })
    } catch (err) {
      console.warn('[ota] Update check failed:', err)
    }
  }, [])

  useEffect(() => {
    if (!isOtaSupported()) return
    let cancelled = false
    let removeListener: (() => void) | null = null

    void (async () => {
      await announceAppReady()
      if (!cancelled) await checkForUpdate()
    })()

    void (async () => {
      try {
        const handle = await App.addListener('appStateChange', ({ isActive }) => {
          if (isActive) void checkForUpdate()
        })
        if (cancelled) {
          void handle.remove()
        } else {
          removeListener = () => {
            void handle.remove()
          }
        }
      } catch (err) {
        console.warn('[ota] Could not listen for app state changes:', err)
      }
    })()

    return () => {
      cancelled = true
      removeListener?.()
    }
  }, [checkForUpdate])

  const startUpdate = useCallback(async (manifest: OtaManifest) => {
    busyRef.current = true
    setState({ phase: 'downloading', manifest, error: null })
    try {
      await downloadAndApplyUpdate(manifest)
    } catch (err) {
      busyRef.current = false
      const message =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : 'Could not download the update. Check your connection and try again.'
      setState({ phase: 'error', manifest, error: message })
    }
  }, [])

  const handleLater = useCallback(() => {
    if (state.manifest) dismissedVersionRef.current = state.manifest.version
    setState(IDLE)
  }, [state.manifest])

  if (!isOtaSupported() || state.phase === 'idle' || !state.manifest) return null

  const manifest = state.manifest
  const busy = state.phase === 'downloading'
  const failed = state.phase === 'error'

  return (
    <div
      className="fixed inset-0 z-[200] flex items-end justify-center bg-[var(--scrim)] px-4 pt-[calc(env(safe-area-inset-top,0px)+16px)] pb-[calc(env(safe-area-inset-bottom,0px)+16px)] backdrop-blur-[2px] sm:items-center sm:pb-4"
      data-testid="ota-update-overlay"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ota-update-title"
        aria-describedby="ota-update-description"
        className="w-full max-w-[380px] rounded-[22px] bg-[var(--surface)] p-5 text-[var(--ink)] shadow-[0_18px_48px_rgba(20,20,18,0.28)] ring-1 ring-[var(--line)]"
      >
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--accent-tint)] text-[var(--accent)]"
          >
            {busy ? (
              <Loader2
                size={20}
                strokeWidth={2}
                className="animate-spin motion-reduce:animate-none"
              />
            ) : (
              <ArrowDownToLine size={20} strokeWidth={2} />
            )}
          </span>
          <div className="min-w-0">
            <h2
              id="ota-update-title"
              className="m-0 text-[17px] leading-[22px] font-semibold tracking-[-0.01em]"
            >
              Update available
            </h2>
            <p
              id="ota-update-description"
              className="mt-1 mb-0 text-[14px] leading-[20px] text-[var(--ink-2)]"
            >
              {busy
                ? 'Downloading the new version. The app will reopen when it is ready.'
                : failed
                  ? 'The update could not be installed. Check your connection and try again.'
                  : `Version ${manifest.version} is ready. The app will reload after updating.`}
            </p>
          </div>
        </div>

        {failed && state.error ? (
          <p
            role="alert"
            data-testid="ota-update-error"
            className="mt-3 mb-0 rounded-[12px] bg-[var(--danger-tint)] px-3.5 py-2.5 text-[13px] leading-[18px] break-words text-[var(--danger)]"
          >
            {state.error}
          </p>
        ) : null}

        <div className="mt-5 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => {
              void startUpdate(manifest)
            }}
            disabled={busy}
            aria-busy={busy || undefined}
            autoFocus
            data-testid="ota-update-now"
            className="btn-primary min-h-[48px] w-full justify-center rounded-[14px] px-4 text-[16px] leading-[22px] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none"
          >
            {busy ? (
              <>
                <Loader2
                  size={17}
                  strokeWidth={2}
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
                <span>Updating…</span>
              </>
            ) : (
              <span>{failed ? 'Try again' : 'Update now'}</span>
            )}
          </button>
          {!busy ? (
            <button
              type="button"
              onClick={handleLater}
              data-testid="ota-update-later"
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[12px] px-4 text-[15px] leading-[20px] font-medium text-[var(--ink-2)] transition-colors duration-150 hover:bg-[var(--bg-fill)] hover:text-[var(--ink)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-70 motion-reduce:transition-none"
            >
              Later
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
