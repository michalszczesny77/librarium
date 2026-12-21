import { Check, Monitor, Moon, ShoppingBag, X } from 'lucide-react'
import { bookLabel, STATE_LABELS } from '../../shared/types.js'
import type { BookState } from '../../shared/types.js'

function isQueueState(state: BookState): state is 'queue_desk' | 'queue_night' {
  return state === 'queue_desk' || state === 'queue_night'
}

const PILL_CLASS: Record<Exclude<BookState, 'queue_desk' | 'queue_night'>, string> = {
  desk: 'st-pill-desk',
  nightstand: 'st-pill-night',
  read: 'st-pill-read',
  dnf: 'st-pill-dnf',
  wishlist: 'st-pill-wish',
}

function PillIcon({ state }: { state: Exclude<BookState, 'queue_desk' | 'queue_night'> }) {
  const common = { size: 13, strokeWidth: 2, 'aria-hidden': true } as const
  switch (state) {
    case 'desk':
      return <Monitor {...common} />
    case 'nightstand':
      return <Moon {...common} />
    case 'read':
      return <Check {...common} strokeWidth={2.25} />
    case 'dnf':
      return <X {...common} />
    case 'wishlist':
      return <ShoppingBag {...common} />
  }
}

export function StatusPill({
  state,
  queuePosition,
  className = '',
}: {
  state: BookState
  queuePosition?: number
  className?: string
}) {
  const fullLabel = bookLabel({ state, queuePosition })

  if (isQueueState(state)) {
    const Icon = state === 'queue_desk' ? Monitor : Moon
    const iconColor = state === 'queue_desk' ? 'var(--st-desk-dot)' : 'var(--st-night-dot)'
    return (
      <span
        className={`st-pill st-pill-queue ${className}`}
        aria-label={fullLabel}
        title={fullLabel}
      >
        <span className="st-pill-ic" aria-hidden="true" style={{ color: iconColor }}>
          <Icon size={13} strokeWidth={2} />
        </span>
        <span className="min-w-0 truncate">{fullLabel}</span>
      </span>
    )
  }

  return (
    <span
      className={`st-pill ${PILL_CLASS[state]} ${className}`}
      aria-label={fullLabel}
      title={fullLabel}
    >
      <span className="st-pill-ic" aria-hidden="true">
        <PillIcon state={state} />
      </span>
      <span className="min-w-0 truncate">{fullLabel}</span>
    </span>
  )
}

interface PickerDef {
  state: Exclude<BookState, 'queue_desk' | 'queue_night'>
  label: string
  icon?: 'desk' | 'night' | 'read' | 'wishlist'
}

const NOW_ROW: PickerDef[] = [
  { state: 'desk', label: STATE_LABELS.desk, icon: 'desk' },
  { state: 'nightstand', label: STATE_LABELS.nightstand, icon: 'night' },
]

const OTHER_ROW: PickerDef[] = [
  { state: 'read', label: STATE_LABELS.read, icon: 'read' },
  { state: 'dnf', label: STATE_LABELS.dnf },
]

const CART_ROW: PickerDef[] = [{ state: 'wishlist', label: STATE_LABELS.wishlist, icon: 'wishlist' }]

function PickerIcon({ icon }: { icon?: PickerDef['icon'] }) {
  if (icon === 'desk') return <Monitor size={13} strokeWidth={2} aria-hidden="true" className="stp-ic" />
  if (icon === 'night') return <Moon size={13} strokeWidth={2} aria-hidden="true" className="stp-ic" />
  if (icon === 'read')
    return <Check size={13} strokeWidth={2.25} aria-hidden="true" className="stp-ic" />
  if (icon === 'wishlist')
    return <ShoppingBag size={13} strokeWidth={2} aria-hidden="true" className="stp-ic" />
  return <span className="stp-dot stp-dot-empty" aria-hidden="true" />
}

function PickerPill({
  def,
  selected,
  clearable,
  onSelect,
}: {
  def: PickerDef
  selected: boolean
  clearable: boolean
  onSelect: (state: BookState) => void
}) {
  const canClear = selected && clearable
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={
        canClear ? `${def.label}. Click again to remove status` : undefined
      }
      title={canClear ? 'Click again to remove status' : undefined}
      onClick={() => onSelect(def.state)}
      className="stp-btn"
    >
      <span className={`stp stp-${def.state} ${selected ? 'is-selected' : ''}`}>
        <PickerIcon icon={def.icon} />
        <span>{def.label}</span>
      </span>
    </button>
  )
}

export function StatusPicker({
  value,
  onChange,
  onClear,
  allowWishlist = false,
  className = '',
}: {
  value: BookState
  onChange: (state: BookState) => void
  onClear?: () => void
  allowWishlist?: boolean
  className?: string
}) {
  const rows = allowWishlist ? [NOW_ROW, OTHER_ROW, CART_ROW] : [NOW_ROW, OTHER_ROW]
  const handleSelect = (next: BookState) => {
    if (onClear && value === next) {
      onClear()
      return
    }
    onChange(next)
  }
  return (
    <div role="group" aria-label="Status" className={`flex flex-col gap-2 ${className}`}>
      {rows.map((row, rowIndex) => (
        <div key={rowIndex} className="flex flex-wrap gap-2">
          {row.map((def) => (
            <PickerPill
              key={def.state}
              def={def}
              selected={value === def.state}
              clearable={Boolean(onClear)}
              onSelect={handleSelect}
            />
          ))}
        </div>
      ))}
    </div>
  )
}
