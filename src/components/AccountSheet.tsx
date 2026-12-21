import { useEffect, useId, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { Loader2, LogOut, UserRound } from 'lucide-react'
import type { CloudSyncStatus, ProfileState } from '../api.js'
import { api, apiErrorMessage } from '../api.js'
import { fileToCoverDataUrl } from '../lib/image.js'
import { ImageCropDialog } from './ImageCropDialog.js'
import { Sheet } from './Sheet.js'

export interface AccountSheetProps {
  open: boolean
  onClose: () => void
  profile: ProfileState | null
  onProfileChange: (profile: ProfileState) => void
  syncStatus?: CloudSyncStatus
  syncError?: string | null
  onSignOut?: () => void | Promise<void>
}

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

const AUTOSAVE_DELAY = 700
const SAVED_VISIBLE_MS = 1500
const MAX_NAME_LENGTH = 40

function syncStatusLabel(status: CloudSyncStatus | undefined): string {
  switch (status) {
    case 'loading':
      return 'Loading library…'
    case 'saving':
      return 'Saving…'
    case 'synced':
      return 'Synced'
    case 'offline':
      return 'Offline, will retry later'
    case 'error':
      return 'Sync error'
    default:
      return 'Connected'
  }
}

function firstChar(word: string): string {
  return Array.from(word)[0] ?? ''
}

function initialsFor(profile: ProfileState | null): string {
  const displayName = (profile?.displayName ?? '').trim()
  if (displayName) {
    const words = displayName.split(/\s+/).filter(Boolean)
    if (words.length >= 2) {
      return `${firstChar(words[0])}${firstChar(words[words.length - 1])}`.toLocaleUpperCase('en-US')
    }
    return firstChar(words[0]).toLocaleUpperCase('en-US')
  }
  const email = (profile?.email ?? '').trim()
  if (email) {
    const local = email.split('@')[0] ?? email
    return firstChar(local).toLocaleUpperCase('en-US')
  }
  return ''
}

export function AccountSheet({
  open,
  onClose,
  profile,
  onProfileChange,
  syncStatus,
  syncError,
  onSignOut,
}: AccountSheetProps): JSX.Element {
  const titleId = useId()
  const nameFieldId = useId()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const onProfileChangeRef = useRef(onProfileChange)
  onProfileChangeRef.current = onProfileChange
  const onSignOutRef = useRef(onSignOut)
  onSignOutRef.current = onSignOut

  const [name, setName] = useState('')
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [avatarBusy, setAvatarBusy] = useState<null | 'upload' | 'delete'>(null)
  const [avatarReading, setAvatarReading] = useState(false)
  const [cropSrc, setCropSrc] = useState<string | null>(null)
  const [cropNonce, setCropNonce] = useState(0)
  const [avatarError, setAvatarError] = useState<string | null>(null)
  const [imgFailed, setImgFailed] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState<string | null>(null)

  const nameValueRef = useRef('')
  const nameSavedRef = useRef('')
  const timerRef = useRef<number | null>(null)
  const hideRef = useRef<number | null>(null)
  const flightRef = useRef<Promise<void> | null>(null)
  const pendingRef = useRef(false)
  const genRef = useRef(0)
  const closingRef = useRef(false)
  const avatarInputRef = useRef<HTMLInputElement>(null)

  // Reset stanu przy otwarciu arkusza.
  useEffect(() => {
    if (!open) return
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (hideRef.current !== null) {
      window.clearTimeout(hideRef.current)
      hideRef.current = null
    }
    genRef.current += 1
    flightRef.current = null
    pendingRef.current = false
    closingRef.current = false
    const initial = (profile?.displayName ?? '').slice(0, MAX_NAME_LENGTH)
    nameValueRef.current = initial
    nameSavedRef.current = initial
    setName(initial)
    setSaveStatus('idle')
    setSaveError(null)
    setAvatarError(null)
    setAvatarBusy(null)
    setAvatarReading(false)
    setCropSrc(null)
    setImgFailed(false)
    setSigningOut(false)
    setSignOutError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Profil mógł dojść z chmury chwilę po otwarciu albo zmienić się z innego urządzenia.
  useEffect(() => {
    if (!open) return
    const incoming = (profile?.displayName ?? '').slice(0, MAX_NAME_LENGTH)
    if (incoming !== nameSavedRef.current && nameValueRef.current === nameSavedRef.current) {
      nameSavedRef.current = incoming
      nameValueRef.current = incoming
      setName(incoming)
    }
  }, [open, profile?.displayName])

  // Reset ulotnych stanów po zamknięciu.
  useEffect(() => {
    if (open) return
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (hideRef.current !== null) {
      window.clearTimeout(hideRef.current)
      hideRef.current = null
    }
    setSaveStatus('idle')
    setSaveError(null)
    setAvatarError(null)
    setAvatarBusy(null)
    setAvatarReading(false)
    setCropSrc(null)
    setSigningOut(false)
    setSignOutError(null)
    closingRef.current = false
  }, [open])

  useEffect(() => {
    setImgFailed(false)
  }, [profile?.avatarUrl])

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      if (hideRef.current !== null) window.clearTimeout(hideRef.current)
    }
  }, [])

  // ----- Pseudonim: autozapis 700 ms / blur -----
  function saveName(): Promise<void> {
    if (flightRef.current) {
      pendingRef.current = true
      return flightRef.current
    }
    const value = nameValueRef.current
    if (value === nameSavedRef.current) return Promise.resolve()
    const gen = genRef.current
    setSaveStatus('saving')
    setSaveError(null)
    const run = (async () => {
      try {
        const updated = await api.updateProfile({ displayName: value })
        if (genRef.current !== gen) return
        onProfileChangeRef.current(updated)
        const normalized = updated.displayName.slice(0, MAX_NAME_LENGTH)
        if (nameValueRef.current === value) {
          nameSavedRef.current = normalized
          if (normalized !== value) {
            nameValueRef.current = normalized
            setName(normalized)
          }
          setSaveStatus('saved')
          setSaveError(null)
          if (hideRef.current !== null) window.clearTimeout(hideRef.current)
          hideRef.current = window.setTimeout(() => {
            hideRef.current = null
            setSaveStatus((current) => (current === 'saved' ? 'idle' : current))
          }, SAVED_VISIBLE_MS)
        } else {
          nameSavedRef.current = normalized
          pendingRef.current = true
        }
      } catch (err) {
        if (genRef.current !== gen) return
        setSaveStatus('error')
        setSaveError(apiErrorMessage(err, 'Not saved. Try again.'))
      } finally {
        if (genRef.current === gen) {
          flightRef.current = null
          if (pendingRef.current) {
            pendingRef.current = false
            if (nameValueRef.current !== nameSavedRef.current) void saveName()
          }
        }
      }
    })()
    flightRef.current = run
    return run
  }

  function handleNameChange(next: string) {
    const value = next.slice(0, MAX_NAME_LENGTH)
    setName(value)
    nameValueRef.current = value
    if (hideRef.current !== null) {
      window.clearTimeout(hideRef.current)
      hideRef.current = null
    }
    setSaveError(null)
    if (value === nameSavedRef.current) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      if (!flightRef.current) setSaveStatus('idle')
      return
    }
    setSaveStatus('saving')
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      void saveName()
    }, AUTOSAVE_DELAY)
  }

  function handleNameBlur() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (nameValueRef.current !== nameSavedRef.current) void saveName()
  }

  async function flushName(): Promise<boolean> {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    for (let i = 0; i < 3; i++) {
      if (flightRef.current) {
        await flightRef.current
      } else if (nameValueRef.current !== nameSavedRef.current) {
        await saveName()
      } else {
        return true
      }
      if (!flightRef.current && nameValueRef.current === nameSavedRef.current) return true
    }
    return !flightRef.current && nameValueRef.current === nameSavedRef.current
  }

  async function handleRequestClose() {
    if (closingRef.current || signingOut) return
    closingRef.current = true
    try {
      const ok = await flushName()
      if (ok) onCloseRef.current()
    } finally {
      closingRef.current = false
    }
  }

  // ----- Zdjęcie profilowe (wybór pliku -> kadr -> upload) -----
  async function handleAvatarFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file || avatarBusy !== null || avatarReading) return
    setAvatarError(null)
    setAvatarReading(true)
    try {
      let dataUrl: string
      try {
        dataUrl = await fileToCoverDataUrl(file, 1600)
      } catch (err) {
        setAvatarError(
          err instanceof Error && err.message
            ? err.message
            : 'Could not read the photo. Try again.',
        )
        return
      }
      setCropNonce((n) => n + 1)
      setCropSrc(dataUrl)
    } finally {
      input.value = ''
      setAvatarReading(false)
    }
  }

  function handleCropCancel() {
    if (avatarBusy !== null) return
    setCropSrc(null)
  }

  async function handleCropSave(dataUrl: string) {
    if (avatarBusy !== null) return
    setAvatarError(null)
    setAvatarBusy('upload')
    try {
      const updated = await api.uploadProfileAvatar(dataUrl)
      onProfileChangeRef.current(updated)
      setCropSrc(null)
    } catch (err) {
      setAvatarError(apiErrorMessage(err, 'Could not change the photo. Try again.'))
      setCropSrc(null)
    } finally {
      setAvatarBusy(null)
    }
  }

  async function handleDeleteAvatar() {
    if (avatarBusy !== null) return
    setAvatarError(null)
    setAvatarBusy('delete')
    try {
      const updated = await api.deleteProfileAvatar()
      onProfileChangeRef.current(updated)
    } catch (err) {
      setAvatarError(apiErrorMessage(err, 'Could not remove the photo. Try again.'))
    } finally {
      setAvatarBusy(null)
    }
  }

  // ----- Wylogowanie -----
  async function handleSignOutClick() {
    if (signingOut) return
    setSignOutError(null)
    setSigningOut(true)
    const ok = await flushName()
    if (!ok) {
      setSigningOut(false)
      return
    }
    try {
      await onSignOutRef.current?.()
    } catch {
      setSigningOut(false)
      setSignOutError('Could not sign out. Try again.')
    }
  }

  const hasAvatarUrl = Boolean(profile?.avatarUrl) && !imgFailed
  const hasAnyAvatar = Boolean(profile?.avatarUrl || profile?.avatarPath)
  const initials = initialsFor(profile)
  const email = profile?.email ?? null
  const busy = avatarBusy !== null || signingOut || avatarReading

  let saveIndicator: JSX.Element | null = null
  if (saveStatus === 'saving') {
    saveIndicator = (
      <span className="text-[var(--ink-2)]" data-testid="account-save-status">
        Saving…
      </span>
    )
  } else if (saveStatus === 'saved') {
    saveIndicator = (
      <span className="text-[var(--ink-2)]" data-testid="account-save-status">
        Saved
      </span>
    )
  } else if (saveStatus === 'error') {
    saveIndicator = (
      <button
        type="button"
        onClick={() => {
          void saveName()
        }}
        data-testid="account-save-status"
        className="rounded-[4px] text-right text-[var(--danger)] underline decoration-[var(--danger)] underline-offset-2 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none"
      >
        {saveError || 'Not saved. Try again.'}
      </button>
    )
  }

  return (
    <>
      <Sheet
        open={open}
        onClose={() => {
          void handleRequestClose()
        }}
        labelledBy={titleId}
        desktopWidth={480}
        zClassName="z-[110]"
        testId="account-sheet"
      >
      <div className="shrink-0 px-4 pt-1 lg:px-6 lg:pt-4">
        <div className="flex items-center justify-between gap-3">
          <h2
            id={titleId}
            className="text-[22px] leading-[28px] font-bold tracking-[-0.015em] text-[var(--ink)]"
          >
            Account
          </h2>
          <button
            type="button"
            onClick={() => {
              void handleRequestClose()
            }}
            disabled={signingOut}
            data-testid="account-done"
            className="-mr-2 flex min-h-[44px] items-center rounded-[10px] px-2 text-[17px] leading-[22px] font-semibold text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-40"
          >
            Done
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-4 pb-[max(24px,env(safe-area-inset-bottom))] lg:px-6 lg:pb-6">
        <div className="flex flex-col items-center">
          <div
            className="h-[88px] w-[88px] shrink-0 overflow-hidden rounded-full bg-[var(--bg-fill)] ring-1 ring-[var(--line)]"
            data-testid="account-avatar"
          >
            {hasAvatarUrl ? (
              <img
                src={profile?.avatarUrl}
                alt="Profile photo"
                draggable={false}
                onError={() => setImgFailed(true)}
                data-testid="account-avatar-img"
                className="h-full w-full object-cover"
              />
            ) : (
              <span
                aria-hidden="true"
                data-testid="account-avatar-initials"
                className="flex h-full w-full items-center justify-center bg-[var(--accent-tint)] text-[30px] leading-none font-semibold tracking-[-0.01em] text-[var(--accent)]"
              >
                {initials || <UserRound size={34} strokeWidth={1.5} />}
              </span>
            )}
          </div>

          <input
            ref={avatarInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            tabIndex={-1}
            aria-hidden="true"
            disabled={busy}
            onChange={(e) => {
              void handleAvatarFile(e)
            }}
            data-testid="account-avatar-input"
          />

          <div className="mt-2 flex flex-wrap items-center justify-center gap-x-1">
            <button
              type="button"
              onClick={() => avatarInputRef.current?.click()}
              disabled={busy}
              data-testid="account-change-photo"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] px-2 text-[15px] leading-[20px] font-medium text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-50"
            >
              {(avatarBusy === 'upload' || avatarReading) && (
                <Loader2
                  size={15}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              )}
              {avatarReading
                ? 'Loading photo…'
                : avatarBusy === 'upload'
                  ? 'Changing photo…'
                  : 'Change photo'}
            </button>
            {hasAnyAvatar && (
              <>
                <span aria-hidden="true" className="text-[var(--ink-3)]">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void handleDeleteAvatar()
                  }}
                  disabled={busy}
                  data-testid="account-remove-photo"
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] px-2 text-[15px] leading-[20px] text-[var(--ink-2)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60 disabled:opacity-50"
                >
                  {avatarBusy === 'delete' && (
                    <Loader2
                      size={15}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="animate-spin motion-reduce:animate-none"
                    />
                  )}
                  {avatarBusy === 'delete' ? 'Removing photo…' : 'Remove photo'}
                </button>
              </>
            )}
          </div>
          {avatarError && (
            <p
              role="alert"
              data-testid="account-avatar-error"
              className="mt-1 max-w-[320px] text-center text-[13px] leading-[18px] break-words text-[var(--danger)]"
            >
              {avatarError}
            </p>
          )}
        </div>

        <div className="mt-5">
          <label
            htmlFor={nameFieldId}
            className="block text-[13px] leading-[18px] text-[var(--ink-2)]"
          >
            Display name
          </label>
          <input
            id={nameFieldId}
            type="text"
            value={name}
            onChange={(e) => handleNameChange(e.target.value)}
            onBlur={handleNameBlur}
            disabled={signingOut}
            maxLength={MAX_NAME_LENGTH}
            autoComplete="nickname"
            placeholder="e.g. Alex"
            data-testid="account-name-input"
            className="mt-1.5 h-12 w-full rounded-[12px] bg-[var(--bg-fill)] px-4 text-[17px] leading-[22px] text-[var(--ink)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60"
          />
          <div
            className="mt-1.5 flex min-h-[18px] items-center justify-between gap-3 text-[12px] leading-[16px]"
            aria-live="polite"
          >
            <span className="text-[var(--ink-3)]">
              {name.length}/{MAX_NAME_LENGTH}
            </span>
            {saveIndicator}
          </div>
        </div>

        <div className="mt-4 overflow-hidden rounded-[12px] bg-[var(--surface-2)] ring-1 ring-[var(--line)]">
          <div className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-2.5">
            <span className="shrink-0 text-[15px] leading-[20px] text-[var(--ink)]">Email</span>
            <span
              className="min-w-0 truncate text-right text-[15px] leading-[20px] text-[var(--ink-2)]"
              data-testid="account-email"
            >
              {email ?? 'None'}
            </span>
          </div>
          <div className="border-t border-[var(--line)]">
            <div className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-2.5">
              <span className="shrink-0 text-[15px] leading-[20px] text-[var(--ink)]">
                Sync
              </span>
              <span
                className="flex min-w-0 items-center gap-1.5 text-[15px] leading-[20px] text-[var(--ink-2)]"
                data-testid="account-sync-status"
              >
                {syncStatus === 'saving' || syncStatus === 'loading' ? (
                  <Loader2
                    size={13}
                    strokeWidth={2}
                    aria-hidden="true"
                    className="shrink-0 animate-spin motion-reduce:animate-none"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className={[
                      'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
                      syncStatus === 'synced'
                        ? 'bg-[var(--st-read-dot)]'
                        : syncStatus === 'error'
                          ? 'bg-[var(--danger)]'
                          : syncStatus === 'offline'
                            ? 'bg-[var(--ink-3)]'
                            : 'bg-[var(--accent)]',
                    ].join(' ')}
                  />
                )}
                <span className="truncate">{syncStatusLabel(syncStatus)}</span>
              </span>
            </div>
            {syncStatus === 'error' && syncError ? (
              <p
                role="status"
                className="m-0 px-4 pb-3 text-[12px] leading-[16px] break-words text-[var(--danger)]"
                data-testid="account-sync-error"
              >
                {syncError}
              </p>
            ) : null}
          </div>
        </div>

        {onSignOut ? (
          <div className="mt-5">
            <button
              type="button"
              onClick={() => {
                void handleSignOutClick()
              }}
              disabled={signingOut}
              aria-busy={signingOut || undefined}
              data-testid="account-signout"
              className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-[12px] bg-[var(--surface-2)] px-4 text-[17px] leading-[22px] font-medium text-[var(--danger)] ring-1 ring-[var(--line)] transition-opacity duration-150 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-70 disabled:opacity-50 motion-reduce:transition-none"
            >
              {signingOut ? (
                <Loader2
                  size={18}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              ) : (
                <LogOut size={18} strokeWidth={1.75} aria-hidden="true" />
              )}
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
            {signOutError && (
              <p
                role="alert"
                data-testid="account-signout-error"
                className="mt-2 px-1 text-[13px] leading-[18px] text-[var(--danger)]"
              >
                {signOutError}
              </p>
            )}
          </div>
        ) : null}

          <p
            className="mt-6 text-center text-[12px] leading-[16px] text-[var(--ink-3)]"
            data-testid="account-version"
          >
            Librarium 1.0
          </p>
        </div>
      </Sheet>

      {cropSrc ? (
        <ImageCropDialog
          key={cropNonce}
          open
          imageSrc={cropSrc}
          busy={avatarBusy === 'upload'}
          onCancel={handleCropCancel}
          onSave={handleCropSave}
        />
      ) : null}
    </>
  )
}
