import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'

export function Toast({ message }: { message: string | null }) {
  const reduceMotion = useReducedMotion()
  const offset = reduceMotion ? 0 : 8
  const duration = reduceMotion ? 0.12 : 0.18

  return (
    <div
      className="pointer-events-none fixed inset-x-0 z-[80] flex justify-center px-4"
      style={{ bottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}
    >
      <AnimatePresence initial={false}>
        {message ? (
          <motion.div
            key={message}
            role="status"
            aria-live="polite"
            aria-atomic="true"
            initial={{ opacity: 0, y: offset }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: offset }}
            transition={{ duration, ease: [0.22, 1, 0.36, 1] }}
            className="max-w-[min(100%,420px)] rounded-md bg-[var(--toast-bg)] px-4 py-2.5 text-center text-[13px] leading-[18px] font-medium text-[var(--toast-fg)]"
          >
            {message}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
