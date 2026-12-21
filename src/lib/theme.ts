// Motyw aplikacji: 'light' (domyślny), 'dark', 'system' (prefers-color-scheme).
// Wartości muszą być zgodne ze skryptem inline w index.html.

export type ThemePref = 'light' | 'dark' | 'system'

export const THEME_STORAGE_KEY = 'library-theme'
export const THEME_COLOR_LIGHT = '#FAFAF8'
export const THEME_COLOR_DARK = '#10100F'

export function isThemePref(value: unknown): value is ThemePref {
  return value === 'light' || value === 'dark' || value === 'system'
}

export function readThemePref(): ThemePref {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY)
    if (isThemePref(stored)) return stored
  } catch {
    /* localStorage niedostępny */
  }
  return 'light'
}

export function saveThemePref(pref: ThemePref): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, pref)
  } catch {
    /* ignore */
  }
}

export function prefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function resolveDark(pref: ThemePref): boolean {
  return pref === 'dark' || (pref === 'system' && prefersDark())
}

export function applyTheme(pref: ThemePref): void {
  if (typeof document === 'undefined') return
  const dark = resolveDark(pref)
  const root = document.documentElement
  if (dark) root.setAttribute('data-theme', 'dark')
  else root.removeAttribute('data-theme')
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', dark ? THEME_COLOR_DARK : THEME_COLOR_LIGHT)
}
