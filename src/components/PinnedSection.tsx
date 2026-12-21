import type { CSSProperties } from 'react'
import { Monitor, Moon, Pin } from 'lucide-react'
import type { Book } from '../../shared/types.js'
import { Cover } from './Cover.js'
import { formatBooksCount } from './ShelfSection.js'

type QueueSlot = 'queue_desk' | 'queue_night'

function PinnedSlot({
  book,
  slot,
  onSelect,
}: {
  book: Book
  slot: 'desk' | 'nightstand'
  onSelect: (id: string) => void
}) {
  const isDesk = slot === 'desk'
  const Icon = isDesk ? Monitor : Moon
  const label = isDesk ? 'Desk' : 'Nightstand'
  const fg = isDesk ? 'var(--st-desk-fg)' : 'var(--st-night-fg)'
  const dot = isDesk ? 'var(--st-desk-dot)' : 'var(--st-night-dot)'
  const noSelectStyle = {
    WebkitUserSelect: 'none',
    WebkitTouchCallout: 'none',
    // iOS WKWebView rozpoznaje małą literę w nazwie właściwości; trzymamy oba warianty.
    webkitTouchCallout: 'none',
    userSelect: 'none',
  } as CSSProperties

  return (
    <button
      type="button"
      onClick={() => onSelect(book.id)}
      aria-haspopup="dialog"
      draggable={false}
      onDragStart={(event) => event.preventDefault()}
      onContextMenu={(event) => event.preventDefault()}
      style={noSelectStyle}
      className="pinned-slot flex min-h-[92px] w-full items-center gap-2 rounded-[14px] bg-surface p-2.5 text-left ring-1 ring-line select-none lg:min-h-[112px] lg:gap-3 lg:p-3"
    >
      <Cover
        book={book}
        className="h-[72px] w-12 shrink-0 rounded-[6px] shadow-[var(--elev-cover),0_0_0_0.5px_var(--cover-hairline)] lg:h-[84px] lg:w-14"
        imgClassName="rounded-[6px]"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className="flex items-center gap-1 text-[11px] leading-[13px] font-semibold whitespace-nowrap"
          style={{ color: fg }}
        >
          <Icon
            size={12}
            strokeWidth={1.75}
            aria-hidden="true"
            className="shrink-0"
            style={{ color: dot }}
          />
          <span>{label}</span>
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: dot }}
          />
        </span>
        <span className="mt-1 line-clamp-2 text-[13px] leading-[18px] font-semibold text-ink">
          {book.title}
        </span>
        <span className="mt-0.5 truncate text-[12px] leading-[16px] text-ink-2">
          {book.author}
        </span>
      </span>
    </button>
  )
}

function EmptySlot({ slot }: { slot: 'desk' | 'nightstand' }) {
  return (
    <div
      className="flex min-h-[92px] items-center justify-center gap-2 rounded-[14px] border border-dashed border-line-strong p-3 lg:min-h-[112px]"
      data-slot={slot}
    >
      <Pin size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-ink-3" />
      <span className="text-[13px] leading-[18px] text-ink-2">Pin a book…</span>
    </div>
  )
}

export function PinnedSection({
  books,
  onSelect,
  onOpenQueue,
}: {
  books: Book[]
  onSelect: (id: string) => void
  onOpenQueue: (queue: QueueSlot) => void
}) {
  const deskBook = books.find((book) => book.state === 'desk') ?? null
  const nightBook = books.find((book) => book.state === 'nightstand') ?? null
  const deskQueueCount = books.filter((book) => book.state === 'queue_desk').length
  const nightQueueCount = books.filter((book) => book.state === 'queue_night').length

  return (
    <section aria-labelledby="pinned-heading">
      <div className="mb-4">
        <h2
          id="pinned-heading"
          className="m-0 text-[22px] leading-[28px] font-bold tracking-[-0.015em] text-ink"
        >
          Reading now
        </h2>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:gap-4">
        {deskBook ? (
          <PinnedSlot book={deskBook} slot="desk" onSelect={onSelect} />
        ) : (
          <EmptySlot slot="desk" />
        )}
        {nightBook ? (
          <PinnedSlot book={nightBook} slot="nightstand" onSelect={onSelect} />
        ) : (
          <EmptySlot slot="nightstand" />
        )}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => onOpenQueue('queue_desk')}
          aria-label={`Open queue: Desk (${formatBooksCount(deskQueueCount)})`}
          className="queue-row-btn flex h-11 min-w-0 items-center justify-center gap-1.5 rounded-[12px] bg-fill px-2 text-[12px] leading-[16px] font-semibold text-ink"
        >
          <span className="truncate">Desk queue</span>
        </button>
        <button
          type="button"
          onClick={() => onOpenQueue('queue_night')}
          aria-label={`Open queue: Nightstand (${formatBooksCount(nightQueueCount)})`}
          className="queue-row-btn flex h-11 min-w-0 items-center justify-center gap-1.5 rounded-[12px] bg-fill px-2 text-[12px] leading-[16px] font-semibold text-ink"
        >
          <span className="truncate">Nightstand queue</span>
        </button>
      </div>
    </section>
  )
}
