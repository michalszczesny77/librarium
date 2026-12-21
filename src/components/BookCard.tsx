import { Pin } from 'lucide-react'
import { bookLabel } from '../../shared/types.js'
import type { Book } from '../../shared/types.js'
import { Cover } from './Cover.js'
import { StatusPill } from './StatusPill.js'

/** Kolejka jest widoczna w sekcji kolejek, na karcie nie pokazujemy wtedy pilla. */
function showsStatusOnCard(book: Book): boolean {
  return (
    book.state === 'desk' ||
    book.state === 'nightstand' ||
    book.state === 'read' ||
    book.state === 'dnf'
  )
}

export function BookCard({
  book,
  onOpen,
  priority = false,
}: {
  book: Book
  onOpen: (book: Book) => void
  priority?: boolean
}) {
  const pinned = book.state === 'desk' || book.state === 'nightstand'

  return (
    <button
      type="button"
      className="book-card group select-none [-webkit-touch-callout:none]"
      draggable={false}
      onDragStart={(event) => event.preventDefault()}
      onContextMenu={(event) => event.preventDefault()}
      onClick={() => onOpen(book)}
      style={{
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
        userSelect: 'none',
      }}
      aria-haspopup="dialog"
      aria-label={`${book.title}, ${bookLabel(book)}`}
    >
      <span className="book-card-cover relative block rounded-sm">
        <Cover book={book} priority={priority} className="rounded-sm" />
        {pinned ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--pin-badge-bg)] text-[var(--pin-badge-fg)] shadow-[0_1px_3px_rgba(0,0,0,.28)]"
          >
            <Pin size={12} strokeWidth={1.75} />
          </span>
        ) : null}
      </span>
      <span className="mt-2 block">
        <span className="line-clamp-2 min-h-[36px] text-[13px] leading-[18px] font-semibold text-ink">
          {book.title}
        </span>
        {/* Stała wysokość rzędu pilla: karty w kolejce są czyste, ale tytuły są wyrównane. */}
        <span className="mt-1.5 flex min-h-[24px] min-w-0 items-center">
          {showsStatusOnCard(book) ? (
            <StatusPill state={book.state} queuePosition={book.queuePosition} />
          ) : null}
        </span>
      </span>
    </button>
  )
}
