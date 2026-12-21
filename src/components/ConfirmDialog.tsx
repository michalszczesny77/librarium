import { useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Loader2 } from 'lucide-react'
import { useModalLayer } from './Sheet.js'

const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1]

export interface ConfirmDialogProps {
  open: boolean
  title: string
  message: string
  confirmLabel: string
  cancelLabel?: string
  destructive?: boolean
  onConfirm: () => void
  onCancel: () => void
  busy?: boolean
}

/** iOS-owy alert: wycentrowany panel ~300 px, dwa przyciski obok siebie. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  destructive = false,
  onConfirm,
  onCancel,
  busy = false,
}: ConfirmDialogProps): JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null)
  const reduceMotion = useReducedMotion() === true
  const titleId = useId()
  const messageId = useId()

  useModalLayer({
    open,
    onClose: () => {
      if (!busy) onCancel()
    },
    getPanel: () => panelRef.current,
  })

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[120] flex items-center justify-center p-6">
      <AnimatePresence>
        {open && (
          <motion.div
            key="confirm-scrim"
            aria-hidden="true"
            className="pointer-events-auto fixed inset-0 bg-[var(--scrim)]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0.12 : 0.18, ease: EASE_OUT }}
            onClick={() => {
              if (!busy) onCancel()
            }}
          />
        )}
        {open && (
          <motion.div
            key="confirm-panel"
            ref={panelRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={messageId}
            tabIndex={-1}
            data-testid="confirm-dialog"
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
            animate={reduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
            transition={{ duration: reduceMotion ? 0.12 : 0.18, ease: EASE_OUT }}
            className="pointer-events-auto relative w-[calc(100vw-48px)] max-w-[300px] overflow-hidden rounded-[16px] bg-[var(--surface)] text-[var(--ink)] shadow-[var(--elev-sheet)] ring-1 ring-[var(--line)] focus:outline-none"
          >
            <div className="px-5 pb-4 pt-5 text-center">
              <h2
                id={titleId}
                className="text-[17px] leading-[22px] font-semibold break-words text-[var(--ink)]"
              >
                {title}
              </h2>
              <p
                id={messageId}
                className="mt-1.5 text-[13px] leading-[18px] break-words text-[var(--ink-2)]"
              >
                {message}
              </p>
            </div>
            <div className="grid grid-cols-2 border-t border-[var(--line)]">
              <button
                type="button"
                onClick={onCancel}
                disabled={busy}
                data-autofocus
                className="flex min-h-[44px] items-center justify-center border-r border-[var(--line)] px-3 text-[17px] leading-[22px] text-[var(--accent)] transition-colors duration-150 hover:bg-[var(--bg-fill)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] focus-visible:outline-none active:bg-[var(--bg-fill)] disabled:opacity-40"
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                onClick={onConfirm}
                disabled={busy}
                data-testid="confirm-dialog-confirm"
                className={[
                  'flex min-h-[44px] items-center justify-center gap-1.5 px-3 text-[17px] leading-[22px] font-semibold transition-colors duration-150 hover:bg-[var(--bg-fill)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] focus-visible:outline-none active:bg-[var(--bg-fill)] disabled:opacity-60',
                  destructive ? 'text-[var(--danger)]' : 'text-[var(--accent)]',
                ].join(' ')}
              >
                {busy && (
                  <Loader2
                    size={16}
                    strokeWidth={2}
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                )}
                {confirmLabel}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>,
    document.body,
  )
}
