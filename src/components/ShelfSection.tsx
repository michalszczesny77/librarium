import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Book } from '../../shared/types.js'
import { BookCard } from './BookCard.js'

/** English pluralization: 1 book, N books. */
export function formatBooksCount(count: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
  return n === 1 ? '1 book' : `${n} books`
}

export function ShelfSection({
  id,
  title,
  books,
  onOpen,
  eagerCount = 0,
  onOpenShelf,
}: {
  id: string
  title: string
  books: Book[]
  onOpen: (book: Book) => void
  eagerCount?: number
  onOpenShelf?: (id: string) => void
}) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ left: false, right: false })

  const updateEdges = useCallback(() => {
    const el = scrollerRef.current
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    const left = el.scrollLeft > 4
    const right = max > 4 && el.scrollLeft < max - 4
    setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
  }, [])

  useEffect(() => {
    if (books.length === 0) return
    updateEdges()
    const el = scrollerRef.current
    if (!el) return
    el.addEventListener('scroll', updateEdges, { passive: true })
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateEdges)
      observer.observe(el)
    }
    window.addEventListener('resize', updateEdges)
    return () => {
      el.removeEventListener('scroll', updateEdges)
      observer?.disconnect()
      window.removeEventListener('resize', updateEdges)
    }
  }, [books.length, updateEdges])

  const headingId = `shelf-${id}`
  const isEmpty = books.length === 0

  return (
    <section aria-labelledby={headingId} data-shelf-drop={id} className="min-w-0">
      <div className="mb-3 flex items-baseline justify-between gap-4 lg:mb-4">
        <h2
          id={headingId}
          className="m-0 min-w-0 text-[22px] leading-[28px] font-bold tracking-[-0.015em] text-ink"
        >
          {title}
        </h2>
        {onOpenShelf ? (
          <button
            type="button"
            onClick={() => onOpenShelf(id)}
            data-testid={`shelf-open-${id}`}
            aria-haspopup="dialog"
            aria-label={`Open shelf: ${title} (${formatBooksCount(books.length)})`}
            className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border border-line bg-[var(--bg-fill)] px-2 text-[12px] leading-[16px] font-medium whitespace-nowrap text-ink-2 transition-colors duration-150 hover:border-line-strong hover:text-ink focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)] focus-visible:outline-none active:opacity-70 motion-reduce:transition-none"
          >
            <span>{formatBooksCount(books.length)}</span>
            <ChevronRight size={15} strokeWidth={2} aria-hidden="true" className="shrink-0 opacity-70" />
          </button>
        ) : (
          <span className="shrink-0 text-[12px] leading-[16px] font-medium whitespace-nowrap text-ink-2">
            {formatBooksCount(books.length)}
          </span>
        )}
      </div>
      <div className="shelf-row-wrap relative -mx-4 lg:-mx-8">
        <div
          ref={scrollerRef}
          data-testid={`shelf-row-${id}`}
          data-shelf-row={id}
          role="group"
          aria-label={`${title}, scroll horizontally`}
          className="shelf-row no-scrollbar flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pt-2 pb-3 lg:gap-5 lg:px-8"
        >
          {isEmpty ? (
            <div className="w-[112px] shrink-0 snap-start lg:w-[170px]">
              <div
                data-testid={`shelf-empty-${id}`}
                data-shelf-empty={id}
                className="flex aspect-[2/3] w-full items-center justify-center rounded-sm border border-dashed border-line-strong px-2 text-center text-[12px] leading-[16px] text-ink-2 select-none [-webkit-touch-callout:none]"
              >
                Empty shelf
              </div>
            </div>
          ) : (
            books.map((book, index) => (
              <div
                key={book.id}
                data-book-id={book.id}
                data-shelf-id={id}
                className="w-[112px] shrink-0 snap-start select-none [-webkit-touch-callout:none] lg:w-[170px]"
              >
                <BookCard book={book} onOpen={onOpen} priority={index < eagerCount} />
              </div>
            ))
          )}
        </div>
        <div
          aria-hidden="true"
          className={`shelf-fade shelf-fade-left ${edges.left ? 'is-visible' : ''}`}
        />
        <div
          aria-hidden="true"
          className={`shelf-fade shelf-fade-right ${edges.right ? 'is-visible' : ''}`}
        />
      </div>
    </section>
  )
}
