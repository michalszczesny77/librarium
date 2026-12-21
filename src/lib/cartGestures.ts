// Gesty wiersza koszyka „Do kupienia”: swipe w bok (akcje) i długie przytrzymanie (przenoszenie między półkami).
// Nazwy prefiksowane `cart`, żeby nie kolidować z gestami półek.

export const CART_LONG_PRESS_MS = 420
export const CART_LONG_PRESS_SLOP = 10
export const CART_SWIPE_SLOP = 8
export const CART_SWIPE_SNAP = 96
export const CART_SWIPE_MAX = 120
export const CART_SWIPE_FULL = 110
export const CART_SWIPE_RESISTANCE = 0.6

export type CartGestureAxis = 'pending' | 'horizontal' | 'vertical'

/** Przesunięcie wiersza z oporem po przekroczeniu pozycji otwartej akcji i twardym clampem. */
export function cartSwipeOffset(raw: number): number {
  if (!Number.isFinite(raw)) return 0
  const abs = Math.abs(raw)
  if (abs <= CART_SWIPE_SNAP) return raw
  const resisted = CART_SWIPE_SNAP + (abs - CART_SWIPE_SNAP) * CART_SWIPE_RESISTANCE
  return Math.sign(raw) * Math.min(CART_SWIPE_MAX, resisted)
}

/** Próg pełnego swipe: powyżej 55% szerokości wiersza albo powyżej 110 px. */
export function cartSwipeFullThreshold(width: number): number {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 393
  return Math.min(CART_SWIPE_FULL, safeWidth * 0.55)
}

/** Blokada osi: pionowy ruch ponad slop przed poziomym oddaje gest scrollowi. */
export function cartGestureAxis(
  dx: number,
  dy: number,
  slop: number = CART_SWIPE_SLOP,
): CartGestureAxis {
  const ax = Math.abs(dx)
  const ay = Math.abs(dy)
  if (ax <= slop && ay <= slop) return 'pending'
  if (ay > slop && ay >= ax) return 'vertical'
  if (ax > slop && ax > ay) return 'horizontal'
  return 'pending'
}

/** Sekcja koszyka pod punktem ekranu (także pusta półka użytkownika). */
export function cartShelfAtPoint(x: number, y: number): string | null {
  if (typeof document === 'undefined') return null
  const hit = document.elementFromPoint(x, y)
  if (!hit || typeof hit.closest !== 'function') return null
  const section = hit.closest<HTMLElement>('[data-cart-group]')
  const id = section?.getAttribute('data-cart-group') ?? ''
  return id.length > 0 ? id : null
}
