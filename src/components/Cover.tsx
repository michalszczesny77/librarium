import { useEffect, useState } from 'react'
import {
  coverInitials,
  resolveCoverSrc,
  useCoversManifest,
  type CoverBook,
} from '../lib/covers.js'

export interface CoverProps {
  book: CoverBook
  className?: string
  imgClassName?: string
  /** Zachowane dla kompatybilności API; wspólna animacja layoutu nie jest już używana. */
  layoutId?: string
  priority?: boolean
}

export function Cover({
  book,
  className = '',
  imgClassName = '',
  priority = false,
}: CoverProps) {
  const manifest = useCoversManifest()
  const resolved = resolveCoverSrc(book, manifest)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [resolved])

  const showImage = typeof resolved === 'string' && !failed
  const pending = resolved === undefined
  const showFallback = !pending && !showImage

  const rootClass = `relative block aspect-[2/3] overflow-hidden bg-fill select-none [-webkit-touch-callout:none] ${className}`

  return (
    <div
      className={rootClass}
      draggable={false}
      onContextMenu={(event) => event.preventDefault()}
      style={{
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
        userSelect: 'none',
      }}
    >
      {showImage ? (
        <img
          src={resolved}
          alt=""
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          draggable={false}
          onDragStart={(event) => event.preventDefault()}
          onContextMenu={(event) => event.preventDefault()}
          onError={() => setFailed(true)}
          style={{
            WebkitTouchCallout: 'none',
            WebkitUserSelect: 'none',
            userSelect: 'none',
          }}
          className={`pointer-events-none h-full w-full object-cover select-none [-webkit-user-drag:none] [-webkit-touch-callout:none] ${imgClassName}`}
        />
      ) : showFallback ? (
        <span
          aria-hidden="true"
          className="flex h-full w-full items-center justify-center bg-fill px-2 text-center shadow-[inset_0_0_0_0.5px_var(--line)]"
        >
          <span className="font-serif text-[20px] leading-none font-semibold tracking-[-0.01em] text-ink-3">
            {coverInitials(book.title)}
          </span>
        </span>
      ) : null}
    </div>
  )
}
