import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Loader2 } from 'lucide-react'
import type { LibraryResponse, ShelfId, ShelfMeta } from '../../shared/types.js'
import { SHELVES, UNASSIGNED_SHELF, UNASSIGNED_SHELF_ID } from '../../shared/types.js'
import { api, apiErrorMessage } from '../api.js'

export interface ShelfSelectProps {
  id?: string
  value: ShelfId
  shelves?: ShelfMeta[]
  disabled?: boolean
  testId?: string
  className?: string
  selectClassName?: string
  /** Dodaje opcję „Bez półki” na końcu listy (do odpinania książek od półki). */
  allowUnassigned?: boolean
  onChange: (next: ShelfId) => void | Promise<void>
  onShelfCreated?: (library: LibraryResponse, shelf: ShelfMeta) => void
}

const NEW_SHELF_VALUE = '__new__'

/**
 * Wybór półki z możliwością dodania nowej. Po wybraniu „+ Nowa półka…” pokazuje
 * inline formularz (nazwa + Dodaj/Anuluj); nowa półka od razu jest wybierana.
 */
export function ShelfSelect({
  id,
  value,
  shelves,
  disabled = false,
  testId,
  className = '',
  selectClassName = '',
  allowUnassigned = false,
  onChange,
  onShelfCreated,
}: ShelfSelectProps): JSX.Element {
  const initial = shelves && shelves.length > 0 ? shelves : SHELVES
  const [options, setOptions] = useState<ShelfMeta[]>(initial)
  const [adding, setAdding] = useState(false)
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const onShelfCreatedRef = useRef(onShelfCreated)
  onShelfCreatedRef.current = onShelfCreated

  useEffect(() => {
    if (shelves && shelves.length > 0) setOptions(shelves)
  }, [shelves])

  useEffect(() => {
    if (disabled) {
      setAdding(false)
      setError(null)
    }
  }, [disabled])

  useEffect(() => {
    if (adding) {
      const raf = window.requestAnimationFrame(() => inputRef.current?.focus())
      return () => window.cancelAnimationFrame(raf)
    }
    return undefined
  }, [adding])

  async function handleCreate() {
    if (busy || disabled) return
    const name = label.trim()
    if (!name) {
      setError('Enter a shelf name.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const lib = await api.createShelf({ label: name })
      const known = new Set(options.map((shelf) => shelf.id))
      const created =
        lib.shelves.find(
          (shelf) =>
            !known.has(shelf.id) &&
            shelf.label.toLocaleLowerCase('en-US') === name.toLocaleLowerCase('en-US'),
        ) ?? lib.shelves.find((shelf) => !known.has(shelf.id))
      setOptions(lib.shelves)
      setAdding(false)
      setLabel('')
      if (created) {
        onShelfCreatedRef.current?.(lib, created)
        await onChangeRef.current(created.id)
      }
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not add the shelf. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  const baseSelectClass =
    'h-11 w-full appearance-none rounded-[12px] bg-[var(--bg-fill)] pr-10 pl-3 text-[16px] leading-[21px] text-[var(--ink)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60'

  return (
    <div className={className}>
      <div className="relative">
        <select
          id={id}
          value={value}
          disabled={disabled || busy}
          onChange={(e) => {
            const next = e.target.value
            if (next === NEW_SHELF_VALUE) {
              setAdding(true)
              setError(null)
              return
            }
            void onChangeRef.current(next)
          }}
          data-testid={testId}
          className={`${baseSelectClass} ${selectClassName}`}
        >
          {!options.some((shelf) => shelf.id === value) && value !== UNASSIGNED_SHELF_ID ? (
            <option value={value}>{value}</option>
          ) : null}
          {options.map((shelf) => (
            <option key={shelf.id} value={shelf.id}>
              {shelf.label}
            </option>
          ))}
          {allowUnassigned || value === UNASSIGNED_SHELF_ID ? (
            <option value={UNASSIGNED_SHELF_ID}>{UNASSIGNED_SHELF.label}</option>
          ) : null}
          <option value={NEW_SHELF_VALUE}>+ New shelf…</option>
        </select>
        <ChevronDown
          size={16}
          strokeWidth={1.75}
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[var(--ink-2)]"
        />
      </div>

      {adding ? (
        <div
          className="mt-2 rounded-[12px] bg-[var(--bg-fill)] p-2.5"
          data-testid={testId ? `${testId}-new-form` : undefined}
        >
          <label
            htmlFor={id ? `${id}-new` : undefined}
            className="block text-[12px] leading-[16px] text-[var(--ink-2)]"
          >
            New shelf name
          </label>
          <div className="mt-1.5 flex items-center gap-2">
            <input
              ref={inputRef}
              id={id ? `${id}-new` : undefined}
              type="text"
              value={label}
              onChange={(e) => {
                setLabel(e.target.value)
                setError(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void handleCreate()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  if (!busy) {
                    setAdding(false)
                    setError(null)
                  }
                }
              }}
              disabled={busy}
              maxLength={60}
              autoComplete="off"
              placeholder="e.g. Classics"
              data-testid={testId ? `${testId}-new-input` : undefined}
              className="h-10 min-w-0 flex-1 rounded-[10px] bg-[var(--surface)] px-3 text-[16px] leading-[21px] text-[var(--ink)] placeholder:text-[var(--ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none disabled:opacity-60"
            />
            <button
              type="button"
              onClick={() => {
                void handleCreate()
              }}
              disabled={busy || !label.trim()}
              data-testid={testId ? `${testId}-new-save` : undefined}
              className="flex h-10 shrink-0 items-center gap-1.5 rounded-[10px] bg-[var(--accent-fill)] px-3 text-[14px] leading-[18px] font-semibold text-[var(--on-accent)] transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-fill)] focus-visible:outline-none active:opacity-80 disabled:opacity-50"
            >
              {busy ? (
                <Loader2
                  size={14}
                  strokeWidth={2}
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              ) : null}
              Add
            </button>
            <button
              type="button"
              onClick={() => {
                setAdding(false)
                setLabel('')
                setError(null)
              }}
              disabled={busy}
              data-testid={testId ? `${testId}-new-cancel` : undefined}
              className="flex h-10 shrink-0 items-center rounded-[10px] px-2 text-[14px] leading-[18px] font-medium text-[var(--ink-2)] transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none active:opacity-70 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
          {error ? (
            <p
              role="alert"
              data-testid={testId ? `${testId}-new-error` : undefined}
              className="mt-1.5 text-[12px] leading-[16px] break-words text-[var(--danger)]"
            >
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
