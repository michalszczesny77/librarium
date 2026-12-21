import { useEffect, useId, useState } from 'react'
import {
  ensureFirstLaunchAt,
  getExpiryInfo,
  getNotificationPermission,
  getReminderSettings,
  isNativeNotificationsAvailable,
  requestNotificationPermission,
  syncAllReminders,
  updateReminderSettings,
  type ReminderPermission,
  type ReminderSettings,
} from '../lib/reminders.js'
import { Sheet } from './Sheet.js'

export interface RemindersSheetProps {
  open: boolean
  onClose: () => void
}

function formatDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

function Toggle({
  checked,
  onChange,
  label,
  testId,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  testId: string
}): JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      onClick={() => onChange(!checked)}
      className={[
        'relative inline-flex h-[31px] w-[51px] shrink-0 items-center rounded-full transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-2)] focus-visible:outline-none motion-reduce:transition-none',
        checked ? 'bg-[var(--accent-fill)]' : 'bg-[var(--line-strong)]',
      ].join(' ')}
    >
      <span
        aria-hidden="true"
        className={[
          'inline-block h-[27px] w-[27px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.25)] transition-transform duration-200 motion-reduce:transition-none',
          checked ? 'translate-x-[22px]' : 'translate-x-[2px]',
        ].join(' ')}
      />
    </button>
  )
}

export function RemindersSheet({ open, onClose }: RemindersSheetProps): JSX.Element {
  const titleId = useId()
  const expiryHeadingId = useId()

  const [nativeAvailable] = useState<boolean>(() => isNativeNotificationsAvailable())
  const [settings, setSettings] = useState<ReminderSettings>(() => getReminderSettings())
  const [permission, setPermission] = useState<ReminderPermission>(() =>
    isNativeNotificationsAvailable() ? 'prompt' : 'unavailable',
  )

  useEffect(() => {
    if (!open) return
    ensureFirstLaunchAt()
    setSettings(getReminderSettings())
    if (!nativeAvailable) {
      setPermission('unavailable')
      return
    }
    let cancelled = false
    void (async () => {
      const current = await getNotificationPermission()
      if (cancelled) return
      setPermission(current)
      if (current !== 'granted') return
      const result = await syncAllReminders()
      if (!cancelled) setPermission(result.permission)
    })()
    return () => {
      cancelled = true
    }
  }, [open, nativeAvailable])

  async function handleToggleExpiry(value: boolean): Promise<void> {
    setSettings(updateReminderSettings({ expiryEnabled: value }))
    if (value && nativeAvailable) {
      const nextPermission = await requestNotificationPermission()
      setPermission(nextPermission)
      if (nextPermission !== 'granted') return
    }
    const result = await syncAllReminders()
    if (nativeAvailable) setPermission(result.permission)
  }

  const expiryInfo = getExpiryInfo(settings)
  const expiryDate = expiryInfo.expiryAt ? new Date(expiryInfo.expiryAt) : null

  let expiryCaption = 'The expiry date will appear after the app is launched for the first time.'
  if (expiryDate) {
    if (expiryInfo.expired) {
      expiryCaption = `The signature expired on ${formatDate(expiryDate)}. Open Xcode and reinstall the app.`
    } else {
      expiryCaption =
        `The signature expires on ${formatDate(expiryDate)}.` +
        (settings.expiryEnabled ? ' You will get a reminder the day before at 10:00 AM.' : '')
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      desktopWidth={480}
      testId="reminders-sheet"
    >
      <div className="shrink-0 px-4 pt-1 lg:px-6 lg:pt-4">
        <div className="flex items-center justify-between gap-3">
          <h2
            id={titleId}
            className="text-[22px] leading-[28px] font-bold tracking-[-0.015em] text-[var(--ink)]"
          >
            Notifications
          </h2>
          <button
            type="button"
            onClick={onClose}
            data-testid="reminders-done"
            className="-mr-2 flex min-h-[44px] items-center rounded-[10px] px-2 text-[17px] leading-[22px] font-semibold text-[var(--accent)] transition-opacity duration-150 hover:opacity-70 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-60"
          >
            Done
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-[max(24px,env(safe-area-inset-bottom))] lg:px-6 lg:pb-6">
        <section aria-labelledby={expiryHeadingId}>
          <h3
            id={expiryHeadingId}
            className="px-1 text-[13px] leading-[18px] font-semibold text-[var(--ink-2)]"
          >
            App signature
          </h3>
          <div className="mt-1.5 overflow-hidden rounded-[12px] bg-[var(--surface-2)] ring-1 ring-[var(--line)]">
            <div className="flex min-h-[56px] items-center gap-3 px-4 py-2.5">
              <p className="min-w-0 flex-1 text-[16px] leading-[21px] font-medium text-[var(--ink)]">
                Remind me one day before expiry
              </p>
              <Toggle
                checked={settings.expiryEnabled}
                onChange={(next) => {
                  void handleToggleExpiry(next)
                }}
                label="Remind me one day before the signature expires"
                testId="reminders-expiry-toggle"
              />
            </div>
          </div>
          <p
            className="mt-2 px-1 text-[12px] leading-[16px] text-[var(--ink-2)]"
            data-testid="reminders-expiry-caption"
          >
            {expiryCaption}
          </p>
        </section>

        <div className="mt-5" aria-live="polite">
          {!nativeAvailable ? (
            <p
              data-testid="reminders-web-hint"
              className="rounded-[12px] bg-[var(--bg-fill)] px-4 py-3 text-[13px] leading-[18px] text-[var(--ink-2)]"
            >
              Notifications only work in the iPhone app.
            </p>
          ) : permission === 'denied' ? (
            <p
              role="alert"
              data-testid="reminders-permission-denied"
              className="rounded-[12px] bg-[var(--danger-tint)] px-4 py-3 text-[13px] leading-[18px] text-[var(--danger)]"
            >
              Notifications are turned off in iPhone Settings. Turn them on in Settings →
              Librarium → Notifications.
            </p>
          ) : permission === 'granted' ? (
            <p
              data-testid="reminders-permission-granted"
              className="px-1 text-[12px] leading-[16px] text-[var(--ink-2)]"
            >
              Notifications are on.
            </p>
          ) : null}
        </div>
      </div>
    </Sheet>
  )
}
