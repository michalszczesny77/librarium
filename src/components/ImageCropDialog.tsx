import { useEffect, useId, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Loader2 } from 'lucide-react'
import { cropImageToSquareDataUrl } from '../lib/image.js'
import { useModalLayer } from './Sheet.js'

export interface ImageCropDialogProps {
  open: boolean
  imageSrc: string | null
  busy?: boolean
  title?: string
  onCancel: () => void
  onSave: (dataUrl: string) => void | Promise<void>
}

interface Dimensions {
  w: number
  h: number
}

const OUTPUT_SIZE = 512
const OUTPUT_QUALITY = 0.88
const DEFAULT_VIEWPORT = 280

function clampOffsets(
  next: { x: number; y: number },
  dims: Dimensions | null,
  zoom: number,
  viewport: number,
): { x: number; y: number } {
  if (!dims || viewport <= 0) return { x: 0, y: 0 }
  const baseScale = viewport / Math.min(dims.w, dims.h)
  const scale = baseScale * zoom
  const maxX = Math.max(0, (dims.w * scale - viewport) / 2)
  const maxY = Math.max(0, (dims.h * scale - viewport) / 2)
  return {
    x: Math.min(maxX, Math.max(-maxX, next.x)),
    y: Math.min(maxY, Math.max(-maxY, next.y)),
  }
}

/**
 * Kwadratowy kadr zdjęcia (np. avatar): podgląd z siatką 3x3, przesuwanie
 * wskaźnikiem/palcem i zoom 1..3. Zapis eksportuje kadr 512x512 JPEG.
 */
export function ImageCropDialog({
  open,
  imageSrc,
  busy = false,
  title = 'Crop photo',
  onCancel,
  onSave,
}: ImageCropDialogProps): JSX.Element | null {
  const titleId = useId()
  const hintId = useId()
  const zoomId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null)

  const [size, setSize] = useState(DEFAULT_VIEWPORT)
  const [natural, setNatural] = useState<Dimensions | null>(null)
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [imgError, setImgError] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)

  const isBusy = busy || exporting

  useModalLayer({
    open,
    onClose: () => {
      if (!isBusy) onCancel()
    },
    getPanel: () => panelRef.current,
  })

  // Reset kadru przy otwarciu / zmianie zdjęcia.
  useEffect(() => {
    if (!open) return
    setZoom(1)
    setOffset({ x: 0, y: 0 })
    setImgError(false)
    setLocalError(null)
    setExporting(false)
    dragRef.current = null
  }, [open, imageSrc])

  // Pomiar kwadratowego podglądu (280 px, max 80vw).
  useEffect(() => {
    if (!open) return
    const el = viewportRef.current
    if (!el) return
    const measure = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0) setSize(rect.width)
    }
    measure()
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure)
      observer.observe(el)
    }
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [open])

  if (!open || !imageSrc) return null

  const ready = natural !== null && !imgError
  const baseScale = natural ? size / Math.min(natural.w, natural.h) : 1
  const scale = baseScale * zoom
  const imgW = natural ? natural.w * scale : size
  const imgH = natural ? natural.h * scale : size
  const left = size / 2 + offset.x - imgW / 2
  const top = size / 2 + offset.y - imgH / 2

  function handleZoom(nextValue: number) {
    if (isBusy) return
    const next = Math.min(3, Math.max(1, nextValue))
    setZoom(next)
    setOffset((prev) => clampOffsets(prev, natural, next, size))
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (isBusy || !ready) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.preventDefault()
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      /* ignore */
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    drag.x = event.clientX
    drag.y = event.clientY
    if (dx === 0 && dy === 0) return
    setOffset((prev) => clampOffsets({ x: prev.x + dx, y: prev.y + dy }, natural, zoom, size))
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* ignore */
    }
  }

  async function handleSave() {
    if (isBusy || !ready) return
    const img = imgRef.current
    if (!img || !natural || !img.complete || img.naturalWidth === 0) return
    setLocalError(null)
    setExporting(true)
    try {
      const cropScale = (size / Math.min(natural.w, natural.h)) * zoom
      const cropLeft = size / 2 + offset.x - (natural.w * cropScale) / 2
      const cropTop = size / 2 + offset.y - (natural.h * cropScale) / 2
      const cropSize = size / cropScale
      const dataUrl = cropImageToSquareDataUrl(
        img,
        {
          x: -cropLeft / cropScale,
          y: -cropTop / cropScale,
          size: cropSize,
        },
        OUTPUT_SIZE,
        OUTPUT_QUALITY,
      )
      await onSave(dataUrl)
    } catch (err) {
      setLocalError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not prepare the photo. Try again.',
      )
    } finally {
      setExporting(false)
    }
  }

  const errorText = localError || (imgError ? 'Could not load the photo. Try again.' : null)

  const lineClass = 'bg-white/70 shadow-[0_0_0_0.5px_rgba(0,0,0,0.28)]'

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[120] flex items-center justify-center p-4 lg:p-6">
      <div
        aria-hidden="true"
        data-testid="avatar-crop-scrim"
        className="pointer-events-auto fixed inset-0 bg-[var(--scrim)]"
        onClick={() => {
          if (!isBusy) onCancel()
        }}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={hintId}
        tabIndex={-1}
        data-testid="avatar-crop-dialog"
        className="pointer-events-auto relative z-10 flex max-h-[calc(100dvh-32px)] w-full max-w-[360px] flex-col overflow-y-auto rounded-[18px] bg-[var(--surface)] p-5 text-[var(--ink)] shadow-[var(--elev-sheet)] ring-1 ring-[var(--line)] focus:outline-none"
      >
        <h2
          id={titleId}
          className="text-center text-[19px] leading-[24px] font-bold tracking-[-0.01em] text-[var(--ink)]"
        >
          {title}
        </h2>
        <p
          id={hintId}
          className="mt-1 text-center text-[13px] leading-[18px] text-[var(--ink-2)]"
        >
          Drag the photo and adjust the zoom.
        </p>

        <div className="mt-4 flex justify-center">
          <div
            ref={viewportRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            data-testid="avatar-crop-viewport"
            className="relative aspect-square touch-none overflow-hidden rounded-[14px] bg-[#111110] ring-1 ring-[var(--line)] select-none"
            style={{
              width: DEFAULT_VIEWPORT,
              maxWidth: '80vw',
              cursor: ready && !isBusy ? 'grab' : 'default',
            }}
          >
            {imageSrc ? (
              <img
                ref={imgRef}
                src={imageSrc}
                alt=""
                draggable={false}
                onLoad={(event) => {
                  const el = event.currentTarget
                  if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                    setNatural({ w: el.naturalWidth, h: el.naturalHeight })
                  } else {
                    setImgError(true)
                  }
                }}
                onError={() => setImgError(true)}
                data-testid="avatar-crop-image"
                className="pointer-events-none absolute max-w-none select-none"
                style={{
                  left: `${left}px`,
                  top: `${top}px`,
                  width: `${imgW}px`,
                  height: `${imgH}px`,
                  maxWidth: 'none',
                  opacity: ready ? 1 : 0,
                }}
              />
            ) : null}

            {/* Siatka 3x3 */}
            <div
              aria-hidden="true"
              data-testid="avatar-crop-grid"
              className="pointer-events-none absolute inset-0"
            >
              <div className={`absolute top-0 bottom-0 left-1/3 w-px ${lineClass}`} />
              <div className={`absolute top-0 bottom-0 left-2/3 w-px ${lineClass}`} />
              <div className={`absolute top-1/3 right-0 left-0 h-px ${lineClass}`} />
              <div className={`absolute top-2/3 right-0 left-0 h-px ${lineClass}`} />
            </div>
          </div>
        </div>

        <div className="mt-4">
          <div className="flex items-center justify-between text-[13px] leading-[18px] text-[var(--ink-2)]">
            <label htmlFor={zoomId}>Zoom</label>
            <span className="font-mono text-[12px] leading-[16px] text-[var(--ink-2)]">
              {zoom.toFixed(1)}×
            </span>
          </div>
          <input
            id={zoomId}
            type="range"
            min={1}
            max={3}
            step={0.01}
            value={zoom}
            disabled={isBusy || !ready}
            onChange={(event) => handleZoom(Number(event.target.value))}
            data-testid="avatar-crop-zoom"
            className="mt-1 h-11 w-full disabled:opacity-50"
            style={{ accentColor: 'var(--accent)' }}
          />
        </div>

        {errorText ? (
          <p
            role="alert"
            data-testid="avatar-crop-error"
            className="mt-1 text-center text-[13px] leading-[18px] break-words text-[var(--danger)]"
          >
            {errorText}
          </p>
        ) : null}

        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            data-testid="avatar-crop-cancel"
            className="flex min-h-[44px] flex-1 items-center justify-center rounded-[12px] bg-[var(--bg-fill)] px-3 text-[16px] leading-[21px] font-medium text-[var(--ink)] transition-opacity duration-150 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-70 disabled:opacity-50 motion-reduce:transition-none"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              void handleSave()
            }}
            disabled={isBusy || !ready}
            aria-busy={isBusy || undefined}
            data-testid="avatar-crop-save"
            className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[12px] bg-[var(--accent-fill)] px-3 text-[16px] leading-[21px] font-semibold text-[var(--on-accent)] transition-opacity duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] focus-visible:outline-none active:opacity-80 disabled:opacity-50 motion-reduce:transition-none"
          >
            {isBusy && (
              <Loader2
                size={16}
                strokeWidth={2}
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            )}
            Save photo
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
