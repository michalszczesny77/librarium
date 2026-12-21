import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive,
  Bell,
  ChevronRight,
  CircleUserRound,
  CloudOff,
  LibraryBig,
  Loader2,
  LogIn,
  RefreshCw,
} from 'lucide-react'
import type { CloudSyncStatus, ProfileState } from '../api.js'
import { useIsDesktop, useModalLayer, useSwipeDismiss } from './Sheet.js'

export type ThemePref = 'light' | 'dark' | 'system'

export interface MoreMenuProps {
  open: boolean
  onClose: () => void
  theme: ThemePref
  onThemeChange: (t: ThemePref) => void
  onExportMarkdown: () => void
  /** Show Markdown export only on the local web build with a local Node backend. */
  showMarkdownExport?: boolean
  onOpenReminders: () => void
  syncing: boolean
  snapshotInfo?: { generatedAt: string | null } | null
  /** Sekcja konta widoczna tylko w trybie cloud po zalogowaniu. */
  account?: { email: string | null; name: string | null } | null
  profile?: ProfileState | null
  syncStatus?: CloudSyncStatus
  syncError?: string | null
  onOpenAccount?: () => void
  /** Podglad wbudowanej kopii offline (zamiast sekcji konta). */
  offlineCopy?: boolean
  onExitOfflineCopy?: () => void
  onOpenArchive?: () => void
  archiveCount?: number
  onOpenShelves?: () => void
  shelvesCount?: number
}

/** Czas animacji wyjścia (ms) - pokrywa najdłuższą tranzycję CSS panelu. */
const EXIT_MS = 240

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePref; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'Auto' },
]

const ROW_CLASS =
  'flex min-h-[52px] w-full items-center gap-3 px-4 text-left text-[17px] leading-[22px] text-[var(--ink)] transition-colors duration-150 hover:bg-[var(--bg-fill)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] focus-visible:outline-none active:bg-[var(--bg-fill)] disabled:hover:bg-transparent motion-reduce:transition-none'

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

function formatSnapshotDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('en-US', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function MoreMenu({
  open,
  onClose,
  theme,
  onThemeChange,
  onExportMarkdown,
  showMarkdownExport = false,
  onOpenReminders,
  syncing,
  snapshotInfo,
  account,
  profile,
  syncStatus,
  syncError,
  onOpenAccount,
  offlineCopy,
  onExitOfflineCopy,
  onOpenArchive,
  archiveCount,
  onOpenShelves,
  shelvesCount,
}: MoreMenuProps): JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const isDesktop = useIsDesktop()
  const themeLabelId = useId()
  const [avatarFailed, setAvatarFailed] = useState(false)
  // Panel trzymamy zamontowany do końca animacji wyjścia (CSS, bez Framer Motion).
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(false)
  const snapshotDate =
    snapshotInfo?.generatedAt ? formatSnapshotDate(snapshotInfo.generatedAt) : ''
  const avatarUrl = profile?.avatarUrl
  const archiveBadge =
    typeof archiveCount === 'number' && Number.isFinite(archiveCount) && archiveCount > 0
      ? Math.trunc(archiveCount)
      : 0

  useEffect(() => {
    setAvatarFailed(false)
  }, [avatarUrl])

  useModalLayer({
    open,
    onClose,
    getPanel: () => panelRef.current,
  })

  const swipe = useSwipeDismiss({
    panelRef,
    scrimRef: backdropRef,
    onDismiss: onClose,
    enabled: open && !isDesktop,
  })

  useEffect(() => {
    if (open) {
      setMounted(true)
      let raf1 = 0
      let raf2 = 0
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setShown(true))
      })
      return () => {
        cancelAnimationFrame(raf1)
        cancelAnimationFrame(raf2)
      }
    }
    setShown(false)
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(() => setMounted(false), reduced ? 20 : EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [open])

  const shouldRender = mounted || open

  const panelStyle: CSSProperties = isDesktop
    ? {
        top: '72px',
        right: 'max(32px, calc((100vw - 1184px) / 2 + 32px))',
        width: '280px',
        transformOrigin: 'top right',
      }
    : {}

  return createPortal(
    <>
      {shouldRender && (
        <>
          <div
            ref={backdropRef}
            aria-hidden="true"
            data-testid="more-menu-backdrop"
            className={[
              'more-menu-backdrop fixed inset-0 z-[105]',
              isDesktop ? 'bg-transparent' : 'bg-[var(--scrim)]',
              shown ? 'is-open' : '',
              open ? 'pointer-events-auto' : 'pointer-events-none',
            ].join(' ')}
            onClick={onClose}
          />
          <div
            ref={panelRef}
            {...swipe.handlers}
            role="dialog"
            aria-modal="true"
            aria-label="More options"
            tabIndex={-1}
            data-testid="more-menu"
            data-swiping={swipe.dragging ? 'true' : undefined}
            style={panelStyle}
            className={[
              'more-menu-panel fixed z-[106] flex flex-col overflow-y-auto overscroll-contain bg-[var(--surface)] text-[var(--ink)] shadow-[var(--elev-sheet)] focus:outline-none',
              shown ? 'is-open' : '',
              open ? 'pointer-events-auto' : 'pointer-events-none',
              'inset-x-0 bottom-0 max-h-[80dvh] rounded-t-[16px]',
              'lg:inset-x-auto lg:bottom-auto lg:max-h-[min(80dvh,640px)] lg:rounded-[12px] lg:ring-1 lg:ring-[var(--line)]',
            ].join(' ')}
          >
            {/* Grabber (tylko mobile): powiększony obszar chwytny, swipe w dół z dowolnego miejsca menu zamyka panel */}
            <div
              data-sheet-grabber=""
              className={[
                'flex min-h-[44px] w-full shrink-0 touch-none select-none cursor-grab items-center justify-center pb-1 pt-2.5 lg:hidden',
                swipe.dragging ? 'cursor-grabbing' : '',
              ].join(' ')}
              aria-hidden="true"
              data-dragging={swipe.dragging ? 'true' : undefined}
              data-testid="more-menu-grabber"
            >
              <div className="pointer-events-none h-[5px] w-9 rounded-full bg-[var(--line-strong)]" />
            </div>

            {offlineCopy ? (
              <>
                <div className="shrink-0 px-4 pt-2 pb-2 lg:pt-3" data-testid="more-offline-copy">
                  <div className="flex items-center gap-3">
                    <span
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--bg-fill)] text-[var(--ink-2)]"
                      aria-hidden="true"
                    >
                      <CloudOff size={20} strokeWidth={1.75} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p
                        className="m-0 text-[15px] leading-[20px] font-medium text-[var(--ink)]"
                        data-testid="more-offline-title"
                      >
                        Offline copy
                      </p>
                      <p className="m-0 mt-0.5 text-[13px] leading-[18px] text-[var(--ink-2)]">
                        Read only
                      </p>
                    </div>
                  </div>
                  {onExitOfflineCopy ? (
                    <button
                      type="button"
                      onClick={onExitOfflineCopy}
                      data-testid="more-offline-login"
                      className={[
                        ROW_CLASS,
                        '-mx-4 mt-2 w-[calc(100%+32px)]',
                      ].join(' ')}
                    >
                      <LogIn
                        size={20}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        className="shrink-0 text-[var(--ink-2)]"
                      />
                      Sign in with Google
                    </button>
                  ) : null}
                </div>
                <div className="mx-4 my-1 h-px shrink-0 bg-[var(--line)]" role="presentation" />
              </>
            ) : account ? (
              <>
                <div className="shrink-0 px-4 pt-2 pb-2 lg:pt-3" data-testid="more-account">
                  <button
                    type="button"
                    onClick={onOpenAccount}
                    disabled={!onOpenAccount}
                    data-testid="more-account-button"
                    className="flex w-full items-center gap-3 rounded-[10px] py-1 text-left transition-opacity duration-150 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-70 disabled:opacity-100 motion-reduce:transition-none"
                  >
                    <span
                      className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--bg-fill)] text-[var(--ink-2)]"
                      aria-hidden="true"
                    >
                      {avatarUrl && !avatarFailed ? (
                        <img
                          src={avatarUrl}
                          alt=""
                          draggable={false}
                          onError={() => setAvatarFailed(true)}
                          data-testid="more-account-avatar"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <CircleUserRound size={22} strokeWidth={1.75} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className="block truncate text-[15px] leading-[20px] font-medium text-[var(--ink)]"
                        data-testid="more-account-name"
                      >
                        {profile?.displayName || account.email || account.name || 'Google account'}
                      </span>
                      <span
                        className="mt-0.5 flex items-center gap-1.5 text-[13px] leading-[18px] text-[var(--ink-2)]"
                        data-testid="more-sync-status"
                      >
                        {syncStatus === 'saving' || syncStatus === 'loading' ? (
                          <Loader2
                            size={12}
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
                      {syncStatus === 'error' && syncError ? (
                        <span
                          role="status"
                          className="mt-1 block text-[12px] leading-[16px] text-[var(--danger)]"
                          data-testid="more-sync-error"
                        >
                          {syncError}
                        </span>
                      ) : null}
                    </span>
                    {onOpenAccount ? (
                      <ChevronRight
                        size={16}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        className="shrink-0 text-[var(--ink-3)]"
                      />
                    ) : null}
                  </button>
                </div>
                <div className="mx-4 my-1 h-px shrink-0 bg-[var(--line)]" role="presentation" />
              </>
            ) : null}

            <button
              type="button"
              onClick={() => onOpenShelves?.()}
              disabled={!onOpenShelves}
              data-testid="more-shelves"
              className={[ROW_CLASS, !onOpenShelves ? 'opacity-60' : ''].join(' ')}
            >
              <LibraryBig
                size={20}
                strokeWidth={1.75}
                aria-hidden="true"
                className="shrink-0 text-[var(--ink-2)]"
              />
              Shelves
            </button>

            <button
              type="button"
              onClick={() => onOpenArchive?.()}
              disabled={!onOpenArchive}
              data-testid="more-archive"
              className={[ROW_CLASS, !onOpenArchive ? 'opacity-60' : ''].join(' ')}
            >
              <Archive
                size={20}
                strokeWidth={1.75}
                aria-hidden="true"
                className="shrink-0 text-[var(--ink-2)]"
              />
              Archive
              {archiveBadge > 0 ? (
                <span
                  data-testid="more-archive-count"
                  className="ml-auto min-w-[24px] shrink-0 rounded-full bg-[var(--bg-fill)] px-1.5 py-0.5 text-center font-mono text-[12px] leading-[16px] font-medium text-[var(--ink-2)] tabular-nums"
                >
                  {archiveBadge}
                </span>
              ) : null}
            </button>

            {showMarkdownExport ? (
              <button
                type="button"
                onClick={() => {
                  if (!syncing) onExportMarkdown()
                }}
                disabled={syncing}
                aria-busy={syncing || undefined}
                data-testid="more-sync"
                className={[ROW_CLASS, syncing ? 'text-[var(--ink-2)]' : ''].join(' ')}
              >
                {syncing ? (
                  <Loader2
                    size={20}
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="shrink-0 animate-spin text-[var(--ink-2)] motion-reduce:animate-none"
                  />
                ) : (
                  <RefreshCw
                    size={20}
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="shrink-0 text-[var(--ink-2)]"
                  />
                )}
                {syncing ? 'Exporting...' : 'Export Markdown'}
              </button>
            ) : null}

            <button
              type="button"
              onClick={onOpenReminders}
              data-testid="more-reminders"
              className={ROW_CLASS}
            >
              <Bell
                size={20}
                strokeWidth={1.75}
                aria-hidden="true"
                className="shrink-0 text-[var(--ink-2)]"
              />
              Notifications
            </button>

            <div className="mx-4 my-1 h-px shrink-0 bg-[var(--line)]" role="presentation" />

            <div className="px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] lg:pb-4">
              <p id={themeLabelId} className="text-[13px] leading-[18px] text-[var(--ink-2)]">
                Theme
              </p>
              <div
                role="group"
                aria-labelledby={themeLabelId}
                className="mt-2 grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--bg-fill)] p-1"
              >
                {THEME_OPTIONS.map((option) => {
                  const active = theme === option.value
                  return (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => onThemeChange(option.value)}
                      aria-pressed={active}
                      data-testid={`more-theme-${option.value}`}
                      className={[
                        'min-h-[44px] rounded-[8px] px-1 text-[15px] leading-[20px] transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-fill)] focus-visible:outline-none motion-reduce:transition-none',
                        active
                          ? 'bg-[var(--surface)] font-semibold text-[var(--ink)] ring-1 ring-[var(--line)]'
                          : 'text-[var(--ink-2)] hover:text-[var(--ink)]',
                      ].join(' ')}
                    >
                      {option.label}
                    </button>
                  )
                })}
              </div>
              {snapshotInfo ? (
                <p
                  className="mt-3 border-t border-[var(--line)] pt-3 text-[12px] leading-[16px] text-[var(--ink-2)]"
                  data-testid="more-snapshot-info"
                >
                  Offline copy{snapshotDate ? ` · data from ${snapshotDate}` : ''}
                </p>
              ) : null}
            </div>
          </div>
        </>
      )}
    </>,
    document.body,
  )
}
