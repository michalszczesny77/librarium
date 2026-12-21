import { useEffect, useRef } from 'react'
import { Search, X } from 'lucide-react'

export function SearchField({
  value,
  onChange,
  inputId = 'library-search',
  className = '',
}: {
  value: string
  onChange: (value: string) => void
  inputId?: string
  className?: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  // Desktop: klawisz "/" focusuje wyszukiwarkę (gdy nie ma otwartego modala i nie piszemy w polu).
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      if (!window.matchMedia('(min-width: 1024px)').matches) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      const target = event.target as HTMLElement | null
      if (target) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return
        }
      }
      const el = inputRef.current
      if (!el || el.offsetParent === null) return
      event.preventDefault()
      el.focus()
      el.select()
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div className={`relative flex h-11 items-center ${className}`}>
      <Search
        size={16}
        strokeWidth={1.75}
        aria-hidden="true"
        className="pointer-events-none absolute left-3 text-ink-3"
      />
      <input
        ref={inputRef}
        id={inputId}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && value) {
            event.stopPropagation()
            onChange('')
          }
        }}
        placeholder="Search library"
        aria-label="Search library"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        enterKeyHint="search"
        className="search-input h-9 w-full rounded-[10px] bg-fill pr-11 pl-9 text-[16px] leading-[21px] font-normal text-ink"
      />
      {value ? (
        <button
          type="button"
          onClick={() => {
            onChange('')
            inputRef.current?.focus()
          }}
          aria-label="Clear search"
          className="search-clear-btn absolute right-0 flex h-11 w-11 items-center justify-center rounded-full text-ink-2"
        >
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  )
}
