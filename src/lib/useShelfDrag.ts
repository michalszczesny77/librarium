import { useEffect, useRef } from 'react'
import type { ShelfDropRequest } from './shelfDrag.js'

const LONG_PRESS_MS = 420
const MOVE_CANCEL_PX = 10
const CLICK_SUPPRESS_FALLBACK_MS = 1200
const EDGE_SCROLL_X_PX = 48
const EDGE_SCROLL_Y_PX = 72
const MAX_SCROLL_STEP = 16

interface PendingPress {
  pointerId: number
  bookId: string
  shelfId: string
  startX: number
  startY: number
  timer: number
}

interface DropTarget {
  shelfId: string
  index: number
}

interface ActiveDrag {
  pointerId: number
  bookId: string
  sourceShelf: string
  startX: number
  startY: number
  lastX: number
  lastY: number
  offsetX: number
  offsetY: number
  moved: number
  target: DropTarget | null
  needsTarget: boolean
  wrapperEl: HTMLElement
  prevOpacity: string
  prevTransition: string
  ghostEl: HTMLElement
  markerEl: HTMLElement
  rafId: number
  captureEl: Element | null
  rowSnaps: { el: HTMLElement; prev: string }[]
}

export interface UseShelfDragOptions {
  /** Blokada calkowita (np. otwarty arkusz lub wyszukiwanie z otwartym menu). */
  disabled?: boolean
  /** true w wyszukiwaniu: long-press od razu otwiera menu zamiast rozpoczynac przeciaganie. */
  dragDisabled?: boolean
  onDrop: (request: ShelfDropRequest) => void
  onOpenMenu: (bookId: string) => void
}

function findCardWrapper(bookId: string): HTMLElement | null {
  const nodes = document.querySelectorAll<HTMLElement>('[data-book-id]')
  for (const node of Array.from(nodes)) {
    if (node.getAttribute('data-book-id') === bookId) return node
  }
  return null
}

function findShelfSection(shelfId: string): HTMLElement | null {
  const nodes = document.querySelectorAll<HTMLElement>('[data-shelf-drop]')
  for (const node of Array.from(nodes)) {
    if (node.getAttribute('data-shelf-drop') === shelfId) return node
  }
  return null
}

function computeDropTarget(x: number, y: number): DropTarget | null {
  const element = document.elementFromPoint(x, y)
  if (!element) return null
  const section = element.closest<HTMLElement>('[data-shelf-drop]')
  if (!section) return null
  const shelfId = section.getAttribute('data-shelf-drop')
  if (!shelfId) return null
  const row = section.querySelector<HTMLElement>('[data-shelf-row]')
  if (!row) return null
  const cards = Array.from(row.querySelectorAll<HTMLElement>('[data-book-id]'))
  let index = 0
  for (const card of cards) {
    const rect = card.getBoundingClientRect()
    if (x > rect.left + rect.width / 2) index += 1
    else break
  }
  return { shelfId, index }
}

function createGhost(wrapperEl: HTMLElement, rect: DOMRect): HTMLElement {
  const clone = wrapperEl.cloneNode(true) as HTMLElement
  clone.removeAttribute('data-book-id')
  clone.removeAttribute('data-shelf-id')
  clone.removeAttribute('data-dragging')
  clone.setAttribute('data-drag-ghost', 'true')
  clone.setAttribute('data-testid', 'drag-ghost')
  clone.setAttribute('aria-hidden', 'true')
  clone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'))
  clone.querySelectorAll('button').forEach((node) => {
    node.setAttribute('tabindex', '-1')
    node.setAttribute('draggable', 'false')
  })
  clone.style.position = 'fixed'
  clone.style.left = '0'
  clone.style.top = '0'
  clone.style.width = `${rect.width}px`
  clone.style.margin = '0'
  clone.style.pointerEvents = 'none'
  clone.style.zIndex = '300'
  clone.style.opacity = '0.96'
  clone.style.filter = 'drop-shadow(0 10px 22px rgba(20, 20, 18, 0.32))'
  clone.style.transformOrigin = 'center center'
  clone.style.willChange = 'transform'
  clone.style.transition = 'none'
  clone.classList.add('pointer-events-none', 'select-none')
  clone.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0) scale(1.04)`
  return clone
}

function createMarker(): HTMLElement {
  const marker = document.createElement('div')
  marker.setAttribute('aria-hidden', 'true')
  marker.setAttribute('data-testid', 'shelf-drop-marker')
  marker.style.position = 'fixed'
  marker.style.left = '0'
  marker.style.top = '0'
  marker.style.pointerEvents = 'none'
  marker.style.zIndex = '250'
  marker.style.display = 'none'
  return marker
}

function paintMarker(marker: HTMLElement, target: DropTarget | null): void {
  if (!target) {
    marker.style.display = 'none'
    return
  }
  const section = findShelfSection(target.shelfId)
  const row = section?.querySelector<HTMLElement>('[data-shelf-row]')
  if (!section || !row) {
    marker.style.display = 'none'
    return
  }
  const rowRect = row.getBoundingClientRect()
  const cards = Array.from(row.querySelectorAll<HTMLElement>('[data-book-id]'))
  if (cards.length === 0) {
    const emptyEl =
      section.querySelector<HTMLElement>('[data-shelf-empty]') ?? row
    const rect = emptyEl.getBoundingClientRect()
    marker.setAttribute('data-kind', 'empty')
    marker.style.display = 'block'
    marker.style.left = `${rect.left - 2}px`
    marker.style.top = `${rect.top - 2}px`
    marker.style.width = `${rect.width + 4}px`
    marker.style.height = `${rect.height + 4}px`
    marker.style.border = '2px solid var(--accent)'
    marker.style.borderRadius = '8px'
    marker.style.background = 'var(--accent-tint)'
    marker.style.boxShadow = '0 0 0 4px var(--accent-tint)'
    return
  }
  const desktop = window.matchMedia('(min-width: 1024px)').matches
  let gap = desktop ? 20 : 12
  if (cards.length > 1) {
    const first = cards[0].getBoundingClientRect()
    const second = cards[1].getBoundingClientRect()
    gap = Math.max(4, second.left - first.right)
  }
  let lineX: number
  let reference: DOMRect
  if (target.index <= 0) {
    reference = cards[0].getBoundingClientRect()
    lineX = reference.left - gap / 2
  } else if (target.index >= cards.length) {
    reference = cards[cards.length - 1].getBoundingClientRect()
    lineX = reference.right + gap / 2
  } else {
    const prev = cards[target.index - 1].getBoundingClientRect()
    const next = cards[target.index].getBoundingClientRect()
    reference = next
    lineX = (prev.right + next.left) / 2
  }
  const clampedX = Math.min(
    Math.max(lineX, rowRect.left + 1.5),
    Math.max(rowRect.left + 1.5, rowRect.right - 1.5),
  )
  marker.setAttribute('data-kind', 'line')
  marker.style.display = 'block'
  marker.style.left = `${clampedX - 1.5}px`
  marker.style.top = `${reference.top}px`
  marker.style.width = '3px'
  marker.style.height = `${reference.height}px`
  marker.style.border = 'none'
  marker.style.borderRadius = '2px'
  marker.style.background = 'var(--accent)'
  marker.style.boxShadow = '0 1px 6px rgba(11, 103, 208, 0.35)'
}

export function useShelfDrag(options: UseShelfDragOptions): void {
  const optionsRef = useRef(options)
  optionsRef.current = options

  useEffect(() => {
    const pendingRef: { current: PendingPress | null } = { current: null }
    const activeRef: { current: ActiveDrag | null } = { current: null }
    let suppressClick = false
    let suppressTimer: number | null = null

    function clearPending(): void {
      const pending = pendingRef.current
      if (!pending) return
      pendingRef.current = null
      window.clearTimeout(pending.timer)
    }

    function clearSuppressTimer(): void {
      if (suppressTimer === null) return
      window.clearTimeout(suppressTimer)
      suppressTimer = null
    }

    function armClickSuppression(): void {
      suppressClick = true
      clearSuppressTimer()
      suppressTimer = window.setTimeout(() => {
        suppressTimer = null
        suppressClick = false
      }, CLICK_SUPPRESS_FALLBACK_MS)
    }

    function resetClickSuppression(): void {
      suppressClick = false
      clearSuppressTimer()
    }

    function preventActiveScroll(event: Event): void {
      if (activeRef.current) event.preventDefault()
    }

    function preventActiveContextMenu(event: Event): void {
      if (activeRef.current) event.preventDefault()
    }

    function releaseCapture(active: ActiveDrag): void {
      try {
        if (active.captureEl && active.captureEl.hasPointerCapture(active.pointerId)) {
          active.captureEl.releasePointerCapture(active.pointerId)
        }
      } catch {
        /* ignorujemy */
      }
    }

    function cleanupActive(): void {
      const active = activeRef.current
      if (!active) return
      activeRef.current = null
      window.cancelAnimationFrame(active.rafId)
      releaseCapture(active)
      window.removeEventListener('touchmove', preventActiveScroll)
      window.removeEventListener('wheel', preventActiveScroll)
      window.removeEventListener('contextmenu', preventActiveContextMenu, true)
      window.removeEventListener('selectstart', preventActiveScroll, true)
      active.ghostEl.remove()
      active.markerEl.remove()
      for (const snap of active.rowSnaps) snap.el.style.scrollSnapType = snap.prev
      active.wrapperEl.style.opacity = active.prevOpacity
      active.wrapperEl.style.transition = active.prevTransition
      active.wrapperEl.removeAttribute('data-dragging')
      document.body.removeAttribute('data-shelf-dragging')
    }

    function positionGhost(active: ActiveDrag): void {
      const x = active.lastX - active.offsetX
      const y = active.lastY - active.offsetY
      active.ghostEl.style.transform = `translate3d(${x}px, ${y}px, 0) scale(1.04)`
    }

    function applyTarget(active: ActiveDrag, next: DropTarget | null): void {
      const prev = active.target
      if (prev && next && prev.shelfId === next.shelfId && prev.index === next.index) return
      if (!prev && !next) return
      active.target = next
      paintMarker(active.markerEl, next)
    }

    function scrollTick(): void {
      const active = activeRef.current
      if (!active) return
      const x = active.lastX
      const y = active.lastY
      let moved = false

      let row: HTMLElement | null = null
      if (active.target) {
        const section = findShelfSection(active.target.shelfId)
        row = section?.querySelector<HTMLElement>('[data-shelf-row]') ?? null
      } else {
        const element = document.elementFromPoint(x, y)
        const section = element?.closest<HTMLElement>('[data-shelf-drop]') ?? null
        row = section?.querySelector<HTMLElement>('[data-shelf-row]') ?? null
      }

      if (row) {
        const rect = row.getBoundingClientRect()
        const maxScroll = row.scrollWidth - row.clientWidth
        if (maxScroll > 1 && y >= rect.top - 24 && y <= rect.bottom + 24) {
          let delta = 0
          if (x < rect.left + EDGE_SCROLL_X_PX) {
            delta = -Math.min(
              MAX_SCROLL_STEP,
              Math.max(2, Math.ceil((rect.left + EDGE_SCROLL_X_PX - x) / 4)),
            )
          } else if (x > rect.right - EDGE_SCROLL_X_PX) {
            delta = Math.min(
              MAX_SCROLL_STEP,
              Math.max(2, Math.ceil((x - (rect.right - EDGE_SCROLL_X_PX)) / 4)),
            )
          }
          if (delta !== 0) {
            const before = row.scrollLeft
            const next = Math.max(0, Math.min(maxScroll, before + delta))
            if (next !== before) {
              row.scrollLeft = next
              moved = true
            }
          }
        }
      }

      const viewportHeight = window.innerHeight
      if (y < EDGE_SCROLL_Y_PX) {
        const step = Math.min(
          MAX_SCROLL_STEP,
          Math.max(2, Math.ceil((EDGE_SCROLL_Y_PX - y) / 4)),
        )
        const before = window.scrollY
        window.scrollBy(0, -step)
        if (window.scrollY !== before) moved = true
      } else if (y > viewportHeight - EDGE_SCROLL_Y_PX) {
        const step = Math.min(
          MAX_SCROLL_STEP,
          Math.max(2, Math.ceil((y - (viewportHeight - EDGE_SCROLL_Y_PX)) / 4)),
        )
        const before = window.scrollY
        window.scrollBy(0, step)
        if (window.scrollY !== before) moved = true
      }

      if (moved) active.needsTarget = true
      if (active.needsTarget) {
        active.needsTarget = false
        applyTarget(active, computeDropTarget(x, y))
      }
      active.rafId = window.requestAnimationFrame(scrollTick)
    }

    function startDrag(pending: PendingPress): void {
      const wrapperEl = findCardWrapper(pending.bookId)
      if (!wrapperEl) return
      const rect = wrapperEl.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const ghostEl = createGhost(wrapperEl, rect)
      const markerEl = createMarker()
      document.body.appendChild(ghostEl)
      document.body.appendChild(markerEl)
      const captureEl: Element | null =
        wrapperEl.querySelector('.book-card') ?? wrapperEl
      try {
        if (captureEl && typeof captureEl.setPointerCapture === 'function') {
          captureEl.setPointerCapture(pending.pointerId)
        }
      } catch {
        /* ignored */
      }
      const rows = Array.from(document.querySelectorAll<HTMLElement>('.shelf-row'))
      const rowSnaps = rows.map((row) => ({ el: row, prev: row.style.scrollSnapType }))
      for (const snap of rowSnaps) snap.el.style.scrollSnapType = 'none'
      const active: ActiveDrag = {
        pointerId: pending.pointerId,
        bookId: pending.bookId,
        sourceShelf: pending.shelfId,
        startX: pending.startX,
        startY: pending.startY,
        lastX: pending.startX,
        lastY: pending.startY,
        offsetX: pending.startX - rect.left,
        offsetY: pending.startY - rect.top,
        moved: 0,
        target: null,
        needsTarget: true,
        wrapperEl,
        prevOpacity: wrapperEl.style.opacity,
        prevTransition: wrapperEl.style.transition,
        ghostEl,
        markerEl,
        rafId: 0,
        captureEl,
        rowSnaps,
      }
      activeRef.current = active
      wrapperEl.style.transition = 'opacity 120ms ease-out'
      wrapperEl.style.opacity = '0.32'
      wrapperEl.setAttribute('data-dragging', 'true')
      document.body.setAttribute('data-shelf-dragging', 'true')
      window.addEventListener('touchmove', preventActiveScroll, { passive: false })
      window.addEventListener('wheel', preventActiveScroll, { passive: false })
      window.addEventListener('contextmenu', preventActiveContextMenu, true)
      window.addEventListener('selectstart', preventActiveScroll, true)
      active.rafId = window.requestAnimationFrame(scrollTick)
    }

    function onPointerDown(event: PointerEvent): void {
      resetClickSuppression()
      if (activeRef.current) return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      if (event.isPrimary === false) return
      if (optionsRef.current.disabled) return
      const target = event.target as Element | null
      const wrapper = target?.closest?.('[data-book-id]') as HTMLElement | null
      if (!wrapper) return
      const section = wrapper.closest<HTMLElement>('[data-shelf-drop]')
      if (!section) return
      const bookId = wrapper.getAttribute('data-book-id')
      const shelfId =
        wrapper.getAttribute('data-shelf-id') ?? section.getAttribute('data-shelf-drop') ?? ''
      if (!bookId) return
      clearPending()
      const pointerId = event.pointerId
      const timer = window.setTimeout(() => {
        const current = pendingRef.current
        if (!current || current.pointerId !== pointerId) return
        pendingRef.current = null
        armClickSuppression()
        try {
          if (typeof navigator.vibrate === 'function') navigator.vibrate(8)
        } catch {
          /* ignorujemy */
        }
        if (optionsRef.current.dragDisabled) {
          optionsRef.current.onOpenMenu(current.bookId)
          return
        }
        startDrag(current)
      }, LONG_PRESS_MS)
      pendingRef.current = {
        pointerId,
        bookId,
        shelfId,
        startX: event.clientX,
        startY: event.clientY,
        timer,
      }
    }

    function onPointerMove(event: PointerEvent): void {
      const pending = pendingRef.current
      if (pending && pending.pointerId === event.pointerId) {
        const dx = event.clientX - pending.startX
        const dy = event.clientY - pending.startY
        if (Math.hypot(dx, dy) > MOVE_CANCEL_PX) clearPending()
        return
      }
      const active = activeRef.current
      if (!active || active.pointerId !== event.pointerId) return
      active.lastX = event.clientX
      active.lastY = event.clientY
      const distance = Math.hypot(
        event.clientX - active.startX,
        event.clientY - active.startY,
      )
      if (distance > active.moved) active.moved = distance
      active.needsTarget = true
      positionGhost(active)
    }

    function onPointerUp(event: PointerEvent): void {
      const pending = pendingRef.current
      if (pending && pending.pointerId === event.pointerId) {
        clearPending()
        return
      }
      const active = activeRef.current
      if (!active || active.pointerId !== event.pointerId) return
      active.lastX = event.clientX
      active.lastY = event.clientY
      const distance = Math.hypot(
        event.clientX - active.startX,
        event.clientY - active.startY,
      )
      if (distance > active.moved) active.moved = distance
      const finalTarget = computeDropTarget(event.clientX, event.clientY)
      const { bookId, sourceShelf, moved } = active
      cleanupActive()
      armClickSuppression()
      if (finalTarget) {
        optionsRef.current.onDrop({
          bookId,
          sourceShelf,
          targetShelf: finalTarget.shelfId,
          targetIndex: finalTarget.index,
        })
      } else if (moved <= MOVE_CANCEL_PX) {
        optionsRef.current.onOpenMenu(bookId)
      }
    }

    function onPointerCancel(event: PointerEvent): void {
      const pending = pendingRef.current
      if (pending && pending.pointerId === event.pointerId) {
        clearPending()
        return
      }
      const active = activeRef.current
      if (active && active.pointerId === event.pointerId) {
        cleanupActive()
        armClickSuppression()
      }
    }

    function onTouchMovePending(event: TouchEvent): void {
      const pending = pendingRef.current
      if (!pending || event.touches.length === 0) return
      const touch = event.touches[0]
      const distance = Math.hypot(
        touch.clientX - pending.startX,
        touch.clientY - pending.startY,
      )
      if (distance > MOVE_CANCEL_PX) clearPending()
    }

    function onClickCapture(event: MouseEvent): void {
      if (!suppressClick) return
      const target = event.target as Element | null
      if (!target || typeof target.closest !== 'function') return
      if (!target.closest('.book-card') && !target.closest('[data-book-id]')) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      resetClickSuppression()
    }

    function onDragStart(event: DragEvent): void {
      const target = event.target as Element | null
      if (!target || typeof target.closest !== 'function') return
      if (
        target.closest('.book-card') ||
        target.closest('[data-book-id]') ||
        target.tagName === 'IMG'
      ) {
        event.preventDefault()
      }
    }

    function onKeyDown(event: KeyboardEvent): void {
      resetClickSuppression()
      if (event.defaultPrevented) return
      const isMenuKey =
        event.key === 'ContextMenu' || (event.shiftKey && (event.key === 'F10' || event.code === 'F10'))
      if (!isMenuKey) return
      if (optionsRef.current.disabled) return
      const target = event.target as Element | null
      const wrapper = target?.closest?.('[data-book-id]') as HTMLElement | null
      if (!wrapper) return
      const bookId = wrapper.getAttribute('data-book-id')
      if (!bookId) return
      event.preventDefault()
      optionsRef.current.onOpenMenu(bookId)
    }

    function onWindowBlur(): void {
      clearPending()
      if (activeRef.current) cleanupActive()
    }

    window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true })
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerup', onPointerUp, { passive: true })
    window.addEventListener('pointercancel', onPointerCancel, { passive: true })
    window.addEventListener('touchmove', onTouchMovePending, { passive: true })
    window.addEventListener('click', onClickCapture, true)
    window.addEventListener('dragstart', onDragStart, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onWindowBlur)

    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('touchmove', onTouchMovePending)
      window.removeEventListener('click', onClickCapture, true)
      window.removeEventListener('dragstart', onDragStart, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onWindowBlur)
      clearPending()
      cleanupActive()
      clearSuppressTimer()
      suppressClick = false
    }
  }, [])
}
