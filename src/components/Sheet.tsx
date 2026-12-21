import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'

/** Dopasowanie do breakpointu desktopowego (≥1024 px) z DESIGN-V2. */
export function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    return window.matchMedia('(min-width: 1024px)').matches
  })

  useEffect(() => {
    const mql = window.matchMedia('(min-width: 1024px)')
    const onChange = () => setIsDesktop(mql.matches)
    onChange()
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])

  return isDesktop
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function getFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('disabled')) return false
    if (el.getAttribute('aria-hidden') === 'true') return false
    if (el.tabIndex < 0) return false
    if (el.getClientRects().length === 0) return false
    const style = window.getComputedStyle(el)
    if (style.visibility === 'hidden' || style.display === 'none') return false
    return true
  })
}

// Wspólny stos otwartych warstw (Sheet / ConfirmDialog / MoreMenu).
// Tylko najwyższa warstwa reaguje na Esc i Tab, blokada scrolla body obowiązuje dopóki stos nie jest pusty.
interface ModalLayerEntry {
  id: symbol
  getPanel: () => HTMLElement | null
}
const layerStack: ModalLayerEntry[] = []
let previousBodyOverflow: string | null = null

function isTopModalLayerPanel(panel: HTMLElement): boolean {
  const top = layerStack[layerStack.length - 1]
  if (!top) return true
  return top.getPanel() === panel
}

export interface ModalLayerOptions {
  open: boolean
  onClose: () => void
  getPanel: () => HTMLElement | null
}

export function useModalLayer({ open, onClose, getPanel }: ModalLayerOptions): void {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const getPanelRef = useRef(getPanel)
  getPanelRef.current = getPanel

  useEffect(() => {
    if (!open) return

    const id = Symbol('modal-layer')
    layerStack.push({ id, getPanel: () => getPanelRef.current() })
    if (layerStack.length === 1) {
      previousBodyOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }

    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    let raf1 = 0
    let raf2 = 0
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (layerStack[layerStack.length - 1]?.id !== id) return
        const panel = getPanelRef.current()
        if (!panel) return
        const auto = panel.querySelector<HTMLElement>('[data-autofocus], [autofocus]')
        const target = auto && !auto.hasAttribute('disabled') ? auto : panel
        target.focus({ preventScroll: true })
      })
    })

    const isTop = () => layerStack[layerStack.length - 1]?.id === id

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTop()) return

      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
        return
      }

      if (event.key !== 'Tab') return
      const panel = getPanelRef.current()
      if (!panel) return
      const focusables = getFocusable(panel)

      if (focusables.length === 0) {
        event.preventDefault()
        panel.focus({ preventScroll: true })
        return
      }

      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const idx = active ? focusables.indexOf(active) : -1

      // Zawsze sami przesuwamy fokus po liście panelu - Safari/WebKit domyślnie
      // pomija przyciski w kolejności Tab, więc poleganie na domyślnym Tab wypuszczało fokus.
      event.preventDefault()
      if (idx === -1) {
        ;(event.shiftKey ? focusables[focusables.length - 1] : focusables[0]).focus()
        return
      }
      const nextIdx = event.shiftKey
        ? (idx - 1 + focusables.length) % focusables.length
        : (idx + 1) % focusables.length
      focusables[nextIdx].focus()
    }

    document.addEventListener('keydown', onKeyDown, true)

    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
      document.removeEventListener('keydown', onKeyDown, true)
      const idx = layerStack.findIndex((entry) => entry.id === id)
      if (idx !== -1) layerStack.splice(idx, 1)
      if (layerStack.length === 0) {
        document.body.style.overflow = previousBodyOverflow ?? ''
        previousBodyOverflow = null
      }
      if (previousFocus) {
        requestAnimationFrame(() => {
          if (previousFocus.isConnected) previousFocus.focus({ preventScroll: true })
        })
      }
    }
  }, [open])
}

export interface SwipeDismissOptions {
  /** Panel arkusza, który podąża za palcem. */
  panelRef: RefObject<HTMLElement>
  /** Opcjonalny scrim/backdrop, który delikatnie gaśnie podczas przeciągania. */
  scrimRef?: RefObject<HTMLElement>
  onDismiss: () => void
  enabled?: boolean
  /** Odległość (px) od góry, po której puszczenie zamyka arkusz. */
  distanceThreshold?: number
  /** Prędkość (px/ms) potrzebna, by krótki ruch w dół zamknął arkusz. */
  velocityThreshold?: number
}

export interface SwipeDismissHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void
  onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void
}

export interface SwipeDismissResult {
  dragging: boolean
  handlers: SwipeDismissHandlers
}

interface SwipeDragState {
  source: 'pointer' | 'touch'
  pointerId: number | null
  touchId: number | null
  startX: number
  startY: number
  startOffset: number
  dy: number
  active: boolean
  samples: Array<{ y: number; t: number }>
}

const SWIPE_RETURN_MS = 200
const SWIPE_TRANSFORM_TRANSITION = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)'
const SWIPE_SCRIM_TRANSITION = 'opacity 180ms cubic-bezier(0.22, 1, 0.36, 1)'
const SWIPE_START_SLOP = 5
const SWIPE_BLOCKED_SELECTOR =
  'input, textarea, select, option, [contenteditable="true"], [data-sheet-swipe-ignore]'
const SWIPE_GRABBER_SELECTOR = '[data-sheet-grabber]'

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function isMobileSheetViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return !window.matchMedia('(min-width: 1024px)').matches
}

function findTouch(list: TouchList, identifier: number): Touch | null {
  for (let index = 0; index < list.length; index += 1) {
    const touch = list[index]
    if (touch && touch.identifier === identifier) return touch
  }
  return null
}

/** Czy gest startuje w kontenerze przewijalnym w pionie, który nie jest na górze. */
function hasScrolledContainer(target: Element, panel: HTMLElement): boolean {
  let node: Element | null = target
  while (node) {
    if (node instanceof HTMLElement) {
      const overflowY = window.getComputedStyle(node).overflowY
      if (
        (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
        node.scrollTop > 0
      ) {
        return true
      }
    }
    if (node === panel) break
    node = node.parentElement
  }
  return false
}

/** Odczyt aktualnego przesunięcia Y z computed transform (obsługuje trwający powrót). */
function readTranslateY(element: HTMLElement): number {
  const transform = window.getComputedStyle(element).transform
  if (!transform || transform === 'none') return 0
  try {
    const y = new DOMMatrixReadOnly(transform).m42
    return Number.isFinite(y) ? y : 0
  } catch {
    const match = /matrix(?:3d)?\(([^)]+)\)/.exec(transform)
    if (!match) return 0
    const values = match[1].split(',').map((value) => Number.parseFloat(value.trim()))
    if (values.length >= 16) return Number.isFinite(values[13]) ? values[13] : 0
    if (values.length >= 6) return Number.isFinite(values[5]) ? values[5] : 0
    return 0
  }
}

/**
 * Przeciąganie w dół, żeby zamknąć arkusz/menu (mobile, tylko górna warstwa).
 * Gest może zacząć się w dowolnym miejscu panelu poza polami formularzy, elementami
 * z [data-sheet-swipe-ignore] i przewiniętą treścią (scrollTop > 0).
 * - touch: natywne touchstart/touchmove ({passive:false})/touchend/touchcancel na panelu,
 * - mysz/pen: Pointer Events z progiem ruchu przed przechwyceniem pointera (kliknięcia działają),
 * - grabber (data-sheet-grabber) startuje drag od razu, jak dotychczas,
 * - panel podąża za palcem tylko w dół, scrim gaśnie proporcjonalnie do przesunięcia,
 * - puszczenie: dystans > distanceThreshold lub prędkość > velocityThreshold zamyka,
 *   w przeciwnym razie panel płynnie wraca na miejsce,
 * - przy zamknięciu czyścimy inline transform/transition, żeby zadziałała animacja wyjścia CSS.
 */
export function useSwipeDismiss({
  panelRef,
  scrimRef,
  onDismiss,
  enabled = true,
  distanceThreshold = 110,
  velocityThreshold = 0.5,
}: SwipeDismissOptions): SwipeDismissResult {
  const dragRef = useRef<SwipeDragState | null>(null)
  const resetTimerRef = useRef<number | null>(null)
  const suppressClickRef = useRef(false)
  const suppressClickTimerRef = useRef<number | null>(null)
  const [dragging, setDragging] = useState(false)

  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss
  const optionsRef = useRef({ enabled, distanceThreshold, velocityThreshold })
  optionsRef.current = { enabled, distanceThreshold, velocityThreshold }

  const clearResetTimer = () => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = null
    }
  }

  const clearSuppressTimer = () => {
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current)
      suppressClickTimerRef.current = null
    }
  }

  const clearInlineStyles = () => {
    const panel = panelRef.current
    if (panel) {
      panel.style.transform = ''
      panel.style.transition = ''
    }
    const scrim = scrimRef?.current
    if (scrim) {
      scrim.style.opacity = ''
      scrim.style.transition = ''
    }
  }

  const markDragged = () => {
    suppressClickRef.current = true
    clearSuppressTimer()
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressClickTimerRef.current = null
      suppressClickRef.current = false
    }, 350)
  }

  const releasePointerCapture = (pointerId: number | null) => {
    if (pointerId === null) return
    const panel = panelRef.current
    if (!panel) return
    try {
      if (panel.hasPointerCapture(pointerId)) panel.releasePointerCapture(pointerId)
    } catch {
      /* pointer capture mógł już zostać zwolniony */
    }
  }

  const recordSample = (gesture: SwipeDragState, y: number, t: number) => {
    gesture.samples.push({ y, t })
    while (gesture.samples.length > 1 && t - gesture.samples[0].t > 120) {
      gesture.samples.shift()
    }
  }

  const applyDragOffset = (panel: HTMLElement, scrim: HTMLElement | null, dy: number) => {
    panel.style.transform = `translate3d(0, ${dy}px, 0)`
    if (scrim) {
      const height = window.innerHeight || 1
      scrim.style.opacity = String(Math.max(0, 1 - dy / (height * 0.5)))
    }
  }

  const activateDrag = (gesture: SwipeDragState, panel: HTMLElement, clientY: number) => {
    if (gesture.active) return
    clearResetTimer()
    // Jeśli trwał powrót po nieudanym przeciągnięciu, zaczynamy od bieżącej pozycji.
    const base = Math.max(0, readTranslateY(panel))
    gesture.startOffset = base
    gesture.active = true
    const raw = clientY - gesture.startY + base
    const dy = raw > 0 ? raw : 0
    gesture.dy = dy
    panel.style.transition = 'none'
    panel.style.transform = `translate3d(0, ${dy}px, 0)`
    const scrim = scrimRef?.current
    if (scrim) {
      scrim.style.transition = 'none'
      const height = window.innerHeight || 1
      scrim.style.opacity = String(Math.max(0, 1 - dy / (height * 0.5)))
    }
    setDragging(true)
  }

  const finishGesture = (gesture: SwipeDragState, cancelled: boolean) => {
    if (dragRef.current !== gesture) return
    dragRef.current = null
    setDragging(false)
    if (gesture.source === 'pointer') releasePointerCapture(gesture.pointerId)
    if (!gesture.active) return
    markDragged()

    const { enabled: isEnabled, distanceThreshold: distThreshold, velocityThreshold: velThreshold } =
      optionsRef.current
    const panel = panelRef.current
    const scrim = scrimRef?.current
    const now = performance.now()

    // Prędkość liczona z ostatnich ~120 ms ruchu; jeśli palec stał przed puszczeniem, to 0.
    let velocity = 0
    const samples = gesture.samples
    if (samples.length >= 2) {
      const last = samples[samples.length - 1]
      if (now - last.t <= 120) {
        let first = samples[0]
        for (const sample of samples) {
          if (last.t - sample.t <= 120) {
            first = sample
            break
          }
        }
        const dt = last.t - first.t
        if (dt > 0) velocity = (last.y - first.y) / dt
      }
    }

    // Krótki flick liczy się dopiero od 56 px, żeby przypadkowy ruch 20-30 px wracał na miejsce.
    const shouldDismiss =
      isEnabled &&
      !cancelled &&
      (gesture.dy > distThreshold || (gesture.dy > 56 && velocity > velThreshold))

    if (shouldDismiss) {
      // Najpierw czyścimy inline, żeby klasa .is-open / exit zagrały od aktualnej pozycji.
      clearInlineStyles()
      onDismissRef.current()
      return
    }

    if (!panel) {
      clearInlineStyles()
      return
    }

    const reduced = prefersReducedMotion()
    panel.style.transition = reduced ? 'none' : SWIPE_TRANSFORM_TRANSITION
    panel.style.transform = 'translate3d(0, 0, 0)'
    if (scrim) {
      scrim.style.transition = reduced ? 'none' : SWIPE_SCRIM_TRANSITION
      scrim.style.opacity = '1'
    }

    clearResetTimer()
    resetTimerRef.current = window.setTimeout(
      () => {
        resetTimerRef.current = null
        clearInlineStyles()
      },
      reduced ? 20 : SWIPE_RETURN_MS,
    )
  }

  const canStartGesture = (target: EventTarget | null, panel: HTMLElement): boolean => {
    if (!optionsRef.current.enabled) return false
    if (!isMobileSheetViewport()) return false
    if (!isTopModalLayerPanel(panel)) return false
    if (!(target instanceof Element)) return false
    if (target.closest(SWIPE_BLOCKED_SELECTOR)) return false
    if (hasScrolledContainer(target, panel)) return false
    return true
  }

  const isGrabberTarget = (target: EventTarget | null, panel: HTMLElement): boolean => {
    if (!(target instanceof Element)) return false
    const grabber = target.closest(SWIPE_GRABBER_SELECTOR)
    return Boolean(grabber && panel.contains(grabber))
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (dragRef.current) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const panel = panelRef.current
    if (!panel) return
    if (!canStartGesture(event.target, panel)) return

    const grabber = isGrabberTarget(event.target, panel)
    const now = performance.now()
    const startOffset = Math.max(0, readTranslateY(panel))
    const gesture: SwipeDragState = {
      source: 'pointer',
      pointerId: event.pointerId,
      touchId: null,
      startX: event.clientX,
      startY: event.clientY,
      startOffset,
      dy: startOffset,
      active: false,
      samples: [{ y: event.clientY, t: now }],
    }
    dragRef.current = gesture

    if (grabber) {
      activateDrag(gesture, panel, event.clientY)
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        /* brak wsparcia pointer capture (np. zdarzenie syntetyczne) */
      }
      if (event.pointerType !== 'touch' && event.cancelable) event.preventDefault()
    }
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const gesture = dragRef.current
    if (!gesture || gesture.source !== 'pointer' || gesture.pointerId !== event.pointerId) return
    const panel = panelRef.current
    if (!panel) return

    const dx = event.clientX - gesture.startX
    const dyRaw = event.clientY - gesture.startY
    const now = performance.now()
    recordSample(gesture, event.clientY, now)

    if (!gesture.active) {
      const absX = Math.abs(dx)
      const absY = Math.abs(dyRaw)
      // Ruch w bok albo w górę nie zaczyna dragu (naturalny scroll / swipe poziomy).
      if (absX > SWIPE_START_SLOP && absX > absY) {
        dragRef.current = null
        return
      }
      if (dyRaw < -SWIPE_START_SLOP && absY >= absX) {
        dragRef.current = null
        return
      }
      if (dyRaw > SWIPE_START_SLOP && absY >= absX) {
        activateDrag(gesture, panel, event.clientY)
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          /* brak wsparcia pointer capture */
        }
        if (event.cancelable) event.preventDefault()
      }
      return
    }

    const raw = event.clientY - gesture.startY + gesture.startOffset
    const dy = raw > 0 ? raw : 0
    gesture.dy = dy
    applyDragOffset(panel, scrimRef?.current ?? null, dy)
    if (event.cancelable) event.preventDefault()
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const gesture = dragRef.current
    if (!gesture || gesture.source !== 'pointer' || gesture.pointerId !== event.pointerId) return
    if (!gesture.active) {
      dragRef.current = null
      return
    }
    finishGesture(gesture, false)
  }

  const onPointerCancel = (event: ReactPointerEvent<HTMLElement>) => {
    const gesture = dragRef.current
    if (!gesture || gesture.source !== 'pointer' || gesture.pointerId !== event.pointerId) return
    if (!gesture.active) {
      dragRef.current = null
      return
    }
    finishGesture(gesture, true)
  }

  const onLostPointerCapture = (event: ReactPointerEvent<HTMLElement>) => {
    const gesture = dragRef.current
    if (!gesture || gesture.source !== 'pointer' || gesture.pointerId !== event.pointerId) return
    if (!gesture.active) {
      dragRef.current = null
      return
    }
    finishGesture(gesture, true)
  }

  // Natywny touch na panelu (pointer events dla touch mogą zostać anulowane przez scroll).
  useEffect(() => {
    if (!enabled) {
      const gesture = dragRef.current
      if (gesture) {
        dragRef.current = null
        if (gesture.source === 'pointer') releasePointerCapture(gesture.pointerId)
        if (gesture.active) setDragging(false)
      }
      clearResetTimer()
      clearInlineStyles()
      return
    }

    const panel = panelRef.current
    if (!panel) return

    const cancelPointerGesture = (gesture: SwipeDragState) => {
      dragRef.current = null
      if (gesture.source === 'pointer') releasePointerCapture(gesture.pointerId)
      if (gesture.active) setDragging(false)
    }

    const onTouchStart = (event: TouchEvent) => {
      const existing = dragRef.current
      if (existing) {
        if (existing.source !== 'pointer') return
        // Realny dotyk zastępuje wstępny gest z pointerdown (pointerType touch).
        cancelPointerGesture(existing)
      }
      if (event.touches.length > 1) return
      const touch = event.changedTouches[0]
      if (!touch) return
      if (!canStartGesture(event.target, panel)) return

      const grabber = isGrabberTarget(event.target, panel)
      const now = performance.now()
      const startOffset = Math.max(0, readTranslateY(panel))
      const gesture: SwipeDragState = {
        source: 'touch',
        pointerId: null,
        touchId: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        startOffset,
        dy: startOffset,
        active: false,
        samples: [{ y: touch.clientY, t: now }],
      }
      dragRef.current = gesture
      if (grabber) {
        activateDrag(gesture, panel, touch.clientY)
        if (event.cancelable) event.preventDefault()
      }
    }

    const onTouchMove = (event: TouchEvent) => {
      const gesture = dragRef.current
      if (!gesture || gesture.source !== 'touch' || gesture.touchId === null) return
      const touch =
        findTouch(event.touches, gesture.touchId) ?? findTouch(event.changedTouches, gesture.touchId)
      if (!touch) return

      const dx = touch.clientX - gesture.startX
      const dyRaw = touch.clientY - gesture.startY
      const now = performance.now()
      recordSample(gesture, touch.clientY, now)

      if (!gesture.active) {
        const absX = Math.abs(dx)
        const absY = Math.abs(dyRaw)
        if (absX > SWIPE_START_SLOP && absX > absY) {
          dragRef.current = null
          return
        }
        if (dyRaw < -SWIPE_START_SLOP && absY >= absX) {
          dragRef.current = null
          return
        }
        if (dyRaw > SWIPE_START_SLOP && absY >= absX) {
          activateDrag(gesture, panel, touch.clientY)
          if (event.cancelable) event.preventDefault()
        }
        return
      }

      const raw = touch.clientY - gesture.startY + gesture.startOffset
      const dy = raw > 0 ? raw : 0
      gesture.dy = dy
      applyDragOffset(panel, scrimRef?.current ?? null, dy)
      if (event.cancelable) event.preventDefault()
    }

    const onTouchEnd = (event: TouchEvent) => {
      const gesture = dragRef.current
      if (!gesture || gesture.source !== 'touch' || gesture.touchId === null) return
      if (!findTouch(event.changedTouches, gesture.touchId)) return
      if (!gesture.active) {
        dragRef.current = null
        return
      }
      finishGesture(gesture, false)
    }

    const onTouchCancel = (event: TouchEvent) => {
      const gesture = dragRef.current
      if (!gesture || gesture.source !== 'touch' || gesture.touchId === null) return
      if (!findTouch(event.changedTouches, gesture.touchId)) return
      if (!gesture.active) {
        dragRef.current = null
        return
      }
      finishGesture(gesture, true)
    }

    const onWindowPointerEnd = (event: PointerEvent) => {
      const gesture = dragRef.current
      if (!gesture || gesture.source !== 'pointer' || gesture.pointerId !== event.pointerId) return
      if (gesture.active) finishGesture(gesture, event.type === 'pointercancel')
      else dragRef.current = null
    }

    panel.addEventListener('touchstart', onTouchStart, { passive: false })
    panel.addEventListener('touchmove', onTouchMove, { passive: false })
    panel.addEventListener('touchend', onTouchEnd, { passive: true })
    panel.addEventListener('touchcancel', onTouchCancel, { passive: true })
    window.addEventListener('pointerup', onWindowPointerEnd)
    window.addEventListener('pointercancel', onWindowPointerEnd)

    return () => {
      panel.removeEventListener('touchstart', onTouchStart)
      panel.removeEventListener('touchmove', onTouchMove)
      panel.removeEventListener('touchend', onTouchEnd)
      panel.removeEventListener('touchcancel', onTouchCancel)
      window.removeEventListener('pointerup', onWindowPointerEnd)
      window.removeEventListener('pointercancel', onWindowPointerEnd)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])

  // Wyciszenie kliknięcia po zakończonym przeciągnięciu (także gdy arkusz się zamyka).
  useEffect(() => {
    const onClickCapture = (event: MouseEvent) => {
      if (!suppressClickRef.current) return
      suppressClickRef.current = false
      clearSuppressTimer()
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('click', onClickCapture, true)
    return () => {
      window.removeEventListener('click', onClickCapture, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = null
      if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current)
      suppressClickTimerRef.current = null
      dragRef.current = null
      clearInlineStyles()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return {
    dragging,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture },
  }
}

export interface SheetProps {
  open: boolean
  onClose: () => void
  children: ReactNode
  title?: string
  labelledBy?: string
  /** Szerokość modala na desktopie (px). Na mobile arkusz jest pełnoekranowy. */
  desktopWidth?: number
  className?: string
  /** Klasa z-index warstwy (np. `z-[110]` dla arkusza otwieranego nad innym arkuszem). */
  zClassName?: string
  testId?: string
}

/** Czas animacji wyjścia (ms) - musi pokrywać najdłuższą tranzycję CSS panelu. */
const EXIT_MS = 260

/**
 * Bazowy arkusz iOS na lekkich tranzycjach CSS (bez Framer Motion i blur):
 * - mobile: pełnoekranowy panel od dołu (translateY 100% → 0, 240 ms ease-out),
 * - desktop (≥1024 px): wycentrowany modal (opacity + scale .98 → 1, 220 ms ease-out),
 * - scrim: opacity 180 ms, zamykanie kliknięciem w scrim / Esc / przyciskiem,
 * - portal do body, focus trap, blokada scrolla, safe-area, prefers-reduced-motion.
 */
export function Sheet({
  open,
  onClose,
  children,
  title,
  labelledBy,
  desktopWidth = 720,
  className = '',
  zClassName = 'z-[100]',
  testId,
}: SheetProps): JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null)
  const scrimRef = useRef<HTMLDivElement>(null)
  // Trzymamy panel zamontowany do końca animacji wyjścia.
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(false)

  useModalLayer({
    open,
    onClose,
    getPanel: () => panelRef.current,
  })

  const swipe = useSwipeDismiss({
    panelRef,
    scrimRef,
    onDismiss: onClose,
    enabled: open,
  })

  useEffect(() => {
    if (open) {
      setMounted(true)
      let raf1 = 0
      let raf2 = 0
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setShown(true))
      })
      return () => {
        cancelAnimationFrame(raf1)
        cancelAnimationFrame(raf2)
      }
    }
    setShown(false)
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(() => setMounted(false), reduced ? 20 : EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [open])

  const shouldRender = mounted || open
  const panelStyle = { '--sheet-w': `${desktopWidth}px` } as CSSProperties

  return createPortal(
    <div
      className={`pointer-events-none fixed inset-0 ${zClassName} flex items-stretch justify-center lg:items-center lg:p-6`}
    >
      {shouldRender && (
        <>
          <div
            ref={scrimRef}
            aria-hidden="true"
            data-testid={testId ? `${testId}-scrim` : undefined}
            className={`sheet-scrim fixed inset-0 bg-[var(--scrim)] ${
              shown ? 'is-open' : ''
            } ${open ? 'pointer-events-auto' : 'pointer-events-none'}`}
            onClick={onClose}
          />
          <div
            ref={panelRef}
            {...swipe.handlers}
            role="dialog"
            aria-modal="true"
            aria-label={!labelledBy && title ? title : undefined}
            aria-labelledby={labelledBy}
            tabIndex={-1}
            data-testid={testId}
            data-swiping={swipe.dragging ? 'true' : undefined}
            style={panelStyle}
            className={[
              'sheet-panel relative z-10 flex flex-col overflow-hidden bg-[var(--surface)] text-[var(--ink)]',
              shown ? 'is-open' : '',
              open ? 'pointer-events-auto' : 'pointer-events-none',
              // Mobile: pełnoekranowy panel bez zaokrągleń i cienia przy górnej krawędzi
              // (żaden jasny fringe / prześwit natywnego tła WKWebView nie ma się gdzie pokazać).
              'shadow-none focus:outline-none lg:shadow-[var(--elev-sheet)]',
              'fixed inset-0 h-auto max-h-none w-full rounded-none',
              'lg:relative lg:inset-auto lg:h-auto lg:max-h-[88vh] lg:w-[var(--sheet-w)] lg:max-w-[calc(100vw-48px)] lg:rounded-[16px] lg:ring-1 lg:ring-[var(--line)]',
              className,
            ].join(' ')}
          >
            {/* Grabber (tylko mobile): powiększony obszar chwytny, swipe w dół z dowolnego miejsca panelu zamyka arkusz */}
            <div
              data-sheet-grabber=""
              className={[
                'flex min-h-[44px] w-full shrink-0 touch-none select-none cursor-grab items-center justify-center pb-1 pt-[max(12px,env(safe-area-inset-top))] lg:hidden',
                swipe.dragging ? 'cursor-grabbing' : '',
              ].join(' ')}
              aria-hidden="true"
              data-dragging={swipe.dragging ? 'true' : undefined}
              data-testid={testId ? `${testId}-grabber` : undefined}
            >
              <div className="pointer-events-none h-[5px] w-9 rounded-full bg-[var(--line-strong)]" />
            </div>

            {children}
          </div>
        </>
      )}
    </div>,
    document.body,
  )
}
