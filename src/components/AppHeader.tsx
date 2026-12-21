import { useEffect, useState } from 'react'
import { MoreHorizontal, Plus, ShoppingCart } from 'lucide-react'
import { SearchField } from './SearchField.js'
import { formatBooksCount } from './ShelfSection.js'

const COMPACT_SCROLL_THRESHOLD = 40
const DIRECTION_DELTA_THRESHOLD = 4

function CartButton({
  cartCount,
  onCart,
  desktop = false,
}: {
  cartCount: number
  onCart: () => void
  desktop?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onCart}
      aria-label={`Wishlist: ${formatBooksCount(cartCount)}`}
      className={`icon-btn relative ${desktop ? 'icon-btn-36' : ''}`}
    >
      <ShoppingCart
        size={desktop ? 20 : 22}
        strokeWidth={1.75}
        aria-hidden="true"
      />
      {cartCount > 0 ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0.5 right-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--accent-fill)] px-1 text-[11px] leading-none font-semibold text-[var(--on-accent)]"
        >
          {cartCount}
        </span>
      ) : null}
    </button>
  )
}

function MobileActions({
  cartCount,
  onCart,
  onAdd,
  onMenu,
  menuOpen,
  inactive = false,
}: {
  cartCount: number
  onCart: () => void
  onAdd: () => void
  onMenu: () => void
  menuOpen: boolean
  inactive?: boolean
}) {
  const tabIndex = inactive ? -1 : undefined
  return (
    <div className={`flex shrink-0 items-center ${inactive ? 'invisible' : ''}`} aria-hidden={inactive || undefined}>
      <CartButton cartCount={cartCount} onCart={onCart} />
      <button
        type="button"
        onClick={onAdd}
        aria-label="Add book"
        tabIndex={tabIndex}
        className="icon-btn"
      >
        <Plus size={22} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onMenu}
        aria-label="Menu"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        tabIndex={tabIndex}
        className="icon-btn -mr-1"
      >
        <MoreHorizontal size={22} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  )
}

export function AppHeader({
  query,
  onQueryChange,
  onAdd,
  onMenu,
  onCart,
  cartCount,
  menuOpen = false,
}: {
  query: string
  onQueryChange: (value: string) => void
  onAdd: () => void
  onMenu: () => void
  onCart: () => void
  cartCount: number
  menuOpen?: boolean
}) {
  const [compact, setCompact] = useState(false)
  const [scrolled, setScrolled] = useState(false)

  useEffect(() => {
    let frame = 0
    let lastY = Math.max(0, window.scrollY)
    let accumulated = 0

    const update = () => {
      frame = 0
      const y = Math.max(0, window.scrollY)
      const delta = y - lastY
      lastY = y

      // Desktop: sticky header dostaje subtelny cień po przekroczeniu progu (bez zmian).
      const nextScrolled = y > COMPACT_SCROLL_THRESHOLD
      setScrolled((prev) => (prev === nextScrolled ? prev : nextScrolled))

      // Mobile: kompaktowy pasek kierunkowy. Przy górze zawsze ukryty,
      // pokazuje się przy przewijaniu w dół treści, znika przy swipe w dół (scrollY maleje).
      if (y <= COMPACT_SCROLL_THRESHOLD) {
        accumulated = 0
        setCompact((prev) => (prev ? false : prev))
        return
      }
      if (delta === 0) return
      if (accumulated !== 0 && Math.sign(delta) !== Math.sign(accumulated)) accumulated = 0
      accumulated += delta
      if (accumulated >= DIRECTION_DELTA_THRESHOLD) {
        accumulated = 0
        setCompact((prev) => (prev ? prev : true))
      } else if (accumulated <= -DIRECTION_DELTA_THRESHOLD) {
        accumulated = 0
        setCompact((prev) => (prev ? false : prev))
      }
    }

    const onScroll = () => {
      if (frame) return
      frame = window.requestAnimationFrame(update)
    }

    const initialScrolled = lastY > COMPACT_SCROLL_THRESHOLD
    setScrolled(initialScrolled)
    if (initialScrolled) setCompact(true)
    accumulated = 0

    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [])

  return (
    <>
      {/* Mobile: Large Title w normalnym przepływie strony (przewija się z treścią) */}
      <header className="pt-[env(safe-area-inset-top,0px)] lg:hidden">
        <div className="container-page">
          <div className="flex h-[52px] items-center justify-between gap-3">
            <h1 className="header-large-title m-0 min-w-0 truncate text-[34px] leading-[41px] font-bold tracking-[-0.02em] whitespace-nowrap text-ink">
              Librarium
            </h1>
            <MobileActions
              cartCount={cartCount}
              onCart={onCart}
              onAdd={onAdd}
              onMenu={onMenu}
              menuOpen={menuOpen}
              inactive={compact}
            />
          </div>
        </div>
      </header>

      {/* Mobile: wyszukiwarka przewija się z treścią */}
      <div className="container-page pt-0.5 pb-4 lg:hidden">
        <SearchField value={query} onChange={onQueryChange} inputId="library-search-mobile" />
      </div>

      {/* Desktop ≥1024: sticky 72 px bar (jedna linia) */}
      <header className={`app-header sticky top-0 z-40 hidden lg:block ${scrolled ? 'is-compact' : ''}`}>
        <div className="container-page">
          <div className="flex h-[72px] items-center gap-3">
            <h1 className="m-0 shrink-0 text-[34px] leading-[41px] font-bold tracking-[-0.02em] text-ink">
              Librarium
            </h1>
            <div className="ml-auto flex items-center gap-3">
              <SearchField
                value={query}
                onChange={onQueryChange}
                inputId="library-search-desktop"
                className="w-[280px] shrink-0"
              />
              <button
                type="button"
                onClick={onAdd}
                className="btn-primary h-10 shrink-0 px-4 text-[17px] leading-[22px]"
              >
                <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>Add book</span>
              </button>
              <CartButton cartCount={cartCount} onCart={onCart} desktop />
              <button
                type="button"
                onClick={onMenu}
                aria-label="Menu"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                className="icon-btn icon-btn-36"
              >
                <MoreHorizontal size={20} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Mobile: kompaktowy pasek 52 px: pojawia się przy przewijaniu w dół (> 40 px), znika przy swipe w dół */}
      <div
        className={`mobile-compact-bar lg:hidden ${compact ? 'is-visible' : ''}`}
        aria-hidden={!compact || undefined}
        data-compact-visible={compact ? 'true' : undefined}
      >
        <div className="container-page pt-[env(safe-area-inset-top,0px)]">
          <div className="flex h-[52px] items-center justify-between gap-3">
            <span className="header-compact-title m-0 min-w-0 truncate text-[17px] leading-[22px] font-semibold tracking-[-0.01em] whitespace-nowrap text-ink">
              Librarium
            </span>
            <MobileActions
              cartCount={cartCount}
              onCart={onCart}
              onAdd={onAdd}
              onMenu={onMenu}
              menuOpen={menuOpen}
              inactive={!compact}
            />
          </div>
        </div>
      </div>
    </>
  )
}
