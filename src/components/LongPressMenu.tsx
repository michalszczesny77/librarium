import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Monitor, Moon, Pencil, X } from 'lucide-react'
import type { Book } from '../../shared/types.js'

export interface LongPressMenuProps {
  book: Book | null
  onClose: () => void
  onPinDesk: (book: Book) => void
  onPinNightstand: (book: Book) => void
  onEdit: (book: Book) => void
}

const actionClass =
  'flex h-12 w-full items-center gap-3 rounded-[12px] px-3 text-left text-[16px] leading-[21px] font-medium text-[var(--ink)] transition-colors duration-150 hover:bg-[var(--bg-fill)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none active:bg-[var(--bg-fill)]'

export function LongPressMenu({
  book,
  onClose,
  onPinDesk,
  onPinNightstand,
  onEdit,
}: LongPressMenuProps): JSX.Element | null {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const openedAtRef = useRef(0)
  const open = book !== null

  useEffect(() => {
    if (!open) return
    openedAtRef.current = Date.now()
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onCloseRef.current()
    }
    document.addEventListener('keydown', onKeyDown, true)

    const focusTimer = window.setTimeout(() => {
      const panel = panelRef.current
      if (!panel) return
      const autofocus = panel.querySelector<HTMLElement>('[data-autofocus]')
      ;(autofocus ?? panel).focus({ preventScroll: true })
    }, 0)

    return () => {
      window.clearTimeout(focusTimer)
      document.removeEventListener('keydown', onKeyDown, true)
      document.body.style.overflow = previousOverflow
    }
  }, [open])

  if (!book) return null

  const deskActive = book.state === 'desk'
  const nightstandActive = book.state === 'nightstand'

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-end justify-center lg:items-center lg:p-6">
      <div
        aria-hidden="true"
        data-testid="longpress-menu-backdrop"
        className="absolute inset-0 bg-[var(--scrim)]"
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) onClose()
        }}
        onClick={() => {
          // Chroni przed kliknieciem generowanym przez puszczenie palca/myszy,
          // ktore otwarlo menu long-pressem.
          if (Date.now() - openedAtRef.current < 350) return
          onClose()
        }}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid="longpress-menu"
        className="relative z-10 w-full max-w-[440px] rounded-t-[16px] bg-[var(--surface)] px-4 pt-4 pb-[max(16px,env(safe-area-inset-bottom))] text-[var(--ink)] shadow-[var(--elev-sheet)] ring-1 ring-[var(--line)] focus:outline-none lg:rounded-[16px] lg:pb-4"
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="m-0 truncate text-[17px] leading-[22px] font-semibold text-[var(--ink)]"
            >
              {book.title}
            </h2>
            <p className="m-0 mt-0.5 truncate text-[13px] leading-[18px] text-[var(--ink-2)]">
              {book.author}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            data-testid="longpress-close"
            className="-mt-1 -mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
          >
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-col gap-1">
          <button
            type="button"
            data-testid="longpress-pin-desk"
            data-autofocus
            onClick={() => onPinDesk(book)}
            className={actionClass}
          >
            <Monitor
              size={18}
              strokeWidth={1.75}
              aria-hidden="true"
              className="shrink-0 text-[var(--ink-2)]"
            />
            <span>{deskActive ? 'Unpin from desk' : 'Pin to desk'}</span>
          </button>
          <button
            type="button"
            data-testid="longpress-pin-nightstand"
            onClick={() => onPinNightstand(book)}
            className={actionClass}
          >
            <Moon
              size={18}
              strokeWidth={1.75}
              aria-hidden="true"
              className="shrink-0 text-[var(--ink-2)]"
            />
            <span>{nightstandActive ? 'Unpin from nightstand' : 'Pin to nightstand'}</span>
          </button>
          <button
            type="button"
            data-testid="longpress-edit"
            onClick={() => onEdit(book)}
            className={actionClass}
          >
            <Pencil
              size={18}
              strokeWidth={1.75}
              aria-hidden="true"
              className="shrink-0 text-[var(--ink-2)]"
            />
            <span>Edit book</span>
          </button>
        </div>

        <button
          type="button"
          data-testid="longpress-cancel"
          onClick={onClose}
          className="mt-2 flex h-12 w-full items-center justify-center rounded-[12px] bg-[var(--bg-fill)] px-4 text-[16px] leading-[21px] font-semibold text-[var(--ink)] transition-colors duration-150 hover:bg-[var(--line)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none active:bg-[var(--line)]"
        >
          Cancel
        </button>
      </div>
    </div>,
    document.body,
  )
}
