import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { api } from '../api.js'

function GoogleG({ size = 16 }: { size?: number }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      aria-hidden="true"
      focusable="false"
      className="block"
    >
      <path
        fill="#FFC107"
        d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z"
      />
      <path
        fill="#FF3D00"
        d="M6.306 14.691l6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238A11.91 11.91 0 0 1 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.611 20.083H42V20H24v8h11.303a12.04 12.04 0 0 1-4.087 5.571l.003-.002 6.19 5.238C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z"
      />
    </svg>
  )
}

let offlineSnapshotProbe: Promise<boolean> | null = null

/** Sprawdza, czy w tym buildzie jest wbudowana kopia offline (/mobile-snapshot.json). */
function hasOfflineSnapshot(): Promise<boolean> {
  if (!offlineSnapshotProbe) {
    offlineSnapshotProbe = (async () => {
      try {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
        const timer = setTimeout(() => {
          try {
            controller?.abort()
          } catch {
            /* ignorujemy */
          }
        }, 5000)
        try {
          // Bez naglowka Accept: application/json (niektore serwery dev zwracaja wtedy HTML 200
          // zamiast 404, wiec nie ma zbednego bledu w konsoli; zly JSON i tak odrzucamy).
          const res = await fetch('/mobile-snapshot.json', {
            method: 'GET',
            cache: 'force-cache',
            ...(controller ? { signal: controller.signal } : {}),
          })
          if (!res.ok) return false
          const data = (await res.json()) as { books?: unknown; shelves?: unknown } | null
          return Boolean(data && Array.isArray(data.books) && Array.isArray(data.shelves))
        } finally {
          clearTimeout(timer)
        }
      } catch {
        return false
      }
    })()
  }
  return offlineSnapshotProbe
}

export function CloudLoadingScreen(): JSX.Element {
  return (
    <div
      className="flex min-h-dvh w-full flex-col items-center justify-center gap-4 bg-[var(--bg)] px-6 text-center text-[var(--ink)]"
      role="status"
      aria-live="polite"
      data-testid="cloud-loading"
    >
      <img
        src="/icons/icon-192.png"
        alt=""
        width={56}
        height={56}
        draggable={false}
        className="h-14 w-14 rounded-[15px] shadow-[0_8px_24px_rgba(11,103,208,0.18)] ring-1 ring-black/5"
      />
      <div className="flex items-center gap-2 text-[14px] leading-[20px] text-[var(--ink-2)]">
        <Loader2
          size={16}
          strokeWidth={1.75}
          aria-hidden="true"
          className="animate-spin motion-reduce:animate-none"
        />
        <span>Loading…</span>
      </div>
    </div>
  )
}

export function LoginScreen(): JSX.Element {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(() => api.getCloudAuthError())
  const [offlineAvailable, setOfflineAvailable] = useState(false)

  useEffect(() => {
    const initial = api.getCloudAuthError()
    if (initial) {
      setError(initial)
      api.clearCloudAuthError()
    }
    let cancelled = false
    void hasOfflineSnapshot().then((available) => {
      if (!cancelled) setOfflineAvailable(available)
    })
    const onPageShow = () => {
      // Powrot z Google (bfcache) po anulowaniu: przycisk nie moze zostac w stanie "Logowanie…".
      setSubmitting(false)
      const message = api.getCloudAuthError()
      if (message) {
        setError(message)
        api.clearCloudAuthError()
      }
    }
    window.addEventListener('pageshow', onPageShow)
    return () => {
      cancelled = true
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [])

  function handleOfflineCopy() {
    api.requestOfflineCopy()
    window.location.reload()
  }

  async function handleSignIn() {
    if (submitting) return
    setError(null)
    api.clearCloudAuthError()
    setSubmitting(true)
    try {
      await api.signInWithGoogle()
      // Web: strona przechodzi do Google. Natywka: sukces konczy sie zmiana stanu auth.
    } catch (err) {
      const message =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : 'Could not sign in with Google. Try again.'
      setError(message)
      setSubmitting(false)
    }
  }

  return (
    <div
      className="relative flex min-h-dvh w-full flex-col overflow-x-hidden bg-[var(--bg)] text-[var(--ink)]"
      data-testid="login-screen"
    >
      <main className="mx-auto flex w-full max-w-[400px] flex-1 flex-col items-center justify-center px-6 pt-[calc(env(safe-area-inset-top,0px)+32px)] pb-8 text-center">
        <div className="relative">
          <div
            aria-hidden="true"
            className="absolute inset-x-4 -bottom-2 h-4 rounded-full bg-black/10 blur-xl"
          />
          <img
            src="/icons/icon-192.png"
            alt=""
            width={76}
            height={76}
            draggable={false}
            className="relative h-[76px] w-[76px] rounded-[19px] shadow-[0_10px_28px_rgba(11,103,208,0.22)] ring-1 ring-black/5"
          />
        </div>
        <h1 className="mt-6 font-serif text-[36px] leading-[40px] font-semibold tracking-[-0.02em] text-[var(--ink)]">
          Librarium
        </h1>

        <div className="mt-9 w-full">
          <button
            type="button"
            onClick={() => {
              void handleSignIn()
            }}
            disabled={submitting}
            aria-busy={submitting || undefined}
            data-testid="login-google"
            className="btn-primary min-h-[52px] w-full gap-2.5 rounded-[14px] px-5 text-[17px] leading-[22px] shadow-[0_6px_18px_rgba(11,103,208,0.22)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)] focus-visible:outline-none disabled:shadow-none"
          >
            {submitting ? (
              <Loader2
                size={19}
                strokeWidth={2}
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            ) : (
              <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.18)]">
                <GoogleG size={15} />
              </span>
            )}
            <span>{submitting ? 'Signing in…' : 'Sign in with Google'}</span>
          </button>

          {error ? (
            <p
              role="alert"
              data-testid="login-error"
              className="mt-3 rounded-[12px] bg-[var(--danger-tint)] px-3.5 py-2.5 text-left text-[14px] leading-[20px] break-words text-[var(--danger)]"
            >
              {error}
            </p>
          ) : null}

          {offlineAvailable ? (
            <div className="mt-4">
              <button
                type="button"
                onClick={handleOfflineCopy}
                data-testid="login-offline-copy"
                className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] px-3 text-[15px] leading-[20px] font-medium text-[var(--ink)] underline decoration-[var(--line-strong)] decoration-1 underline-offset-[3px] transition-colors duration-150 hover:text-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)] focus-visible:outline-none active:opacity-70 motion-reduce:transition-none"
              >
                Browse offline copy
              </button>
            </div>
          ) : null}
        </div>
      </main>

      <footer className="mx-auto w-full max-w-[400px] shrink-0 px-6 pb-[max(24px,calc(env(safe-area-inset-bottom,0px)+16px))] text-center">
        <p className="m-0 text-[13px] leading-[18px] text-[var(--ink-2)]">
          Your data syncs through your Google account.
        </p>
      </footer>
    </div>
  )
}
