import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import type { AccountSuggestion, SuggestionsResponse } from '../shared/api.ts'
import { call } from './api.ts'
import { Face } from './Face.tsx'

/** The least time between requests. They go on while someone types, so that they needn't stop to see any. */
const BETWEEN_MS = 150
const LIST = 'handle-suggestions'
const optionId = (index: number) => `${LIST}-${index}`

/** A field for a handle, which suggests accounts as someone types. Any other handle or DID can be typed in full. */
export function HandleInput({ name, label }: { name: string; label: string }) {
  const [value, setValue] = useState('')
  /** What to find suggestions for. Empty once one is chosen or the list is dismissed. */
  const [typed, setTyped] = useState('')
  const [found, setFound] = useState<AccountSuggestion[]>([])
  /** The account picked out with the arrow keys or pointer. It stays picked out if newer answers have it too. */
  const [activeDid, setActiveDid] = useState<string | null>(null)
  const askedAt = useRef(-Infinity)
  /** Requests are numbered, so that an answer never replaces one to a later request. */
  const asked = useRef(0)
  const settled = useRef(0)

  useEffect(() => {
    if (!typed) return
    const timer = setTimeout(async () => {
      askedAt.current = performance.now()
      const turn = ++asked.current
      const answer = await call<SuggestionsResponse>('GET', `/api/suggestions?${new URLSearchParams({ q: typed })}`).catch(() => null)
      if (turn <= settled.current) return
      settled.current = turn
      setFound(answer?.accounts ?? [])
    }, askedAt.current + BETWEEN_MS - performance.now())
    return () => clearTimeout(timer)
  }, [typed])

  // A handle typed in full needs no help, and the list would cover the button.
  const isComplete = found.some(({ handle }) => handle === typed.replace(/^@/, '').toLowerCase())
  const shown = typed && !isComplete ? found : []
  const active = shown.findIndex(({ did }) => did === activeDid)

  function dismiss() {
    settled.current = asked.current // so that answers still to come don't bring the list back
    setTyped('')
    setFound([])
    setActiveDid(null)
  }
  function choose({ handle }: AccountSuggestion) {
    setValue(handle)
    dismiss()
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      const account = shown[active]
      if (account) {
        event.preventDefault() // so that it doesn't sign in yet
        choose(account)
      } else dismiss()
      return
    }
    if (shown.length === 0) return
    if (event.key === 'Escape') {
      event.preventDefault() // so that the dialog stays open
      dismiss()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      // One stop past either end is the field itself.
      const stops = shown.length + 1
      const next = (active + 1 + (event.key === 'ArrowDown' ? 1 : stops - 1)) % stops - 1
      setActiveDid(shown[next]?.did ?? null)
    }
  }

  return (
    <div className="handle">
      <label>
        {label}
        <input
          name={name}
          value={value}
          required
          autoFocus
          placeholder="you.bsky.social"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={shown.length > 0}
          aria-controls={LIST}
          aria-activedescendant={shown[active] ? optionId(active) : undefined}
          onChange={(event) => {
            const text = event.target.value
            setValue(text)
            setActiveDid(null)
            if (text.trim()) setTyped(text.trim())
            else dismiss()
          }}
          onKeyDown={onKeyDown}
          onBlur={dismiss}
        />
      </label>
      <ul id={LIST} role="listbox" aria-label="Suggested accounts" hidden={shown.length === 0}>
        {shown.map((account, i) => (
          <li
            key={account.did}
            id={optionId(i)}
            role="option"
            aria-selected={i === active}
            onPointerMove={() => setActiveDid(account.did)}
            onMouseDown={(event) => event.preventDefault()} // keeps the cursor in the field
            onClick={() => choose(account)}
          >
            <Face account={account} />
            <span>
              <strong>{account.displayName ?? account.handle}</strong>
              {account.displayName && <small>{account.handle}</small>}
            </span>
          </li>
        ))}
      </ul>
      <p className="unseen" role="status">{shown.length > 0 && `${shown.length} suggested`}</p>
    </div>
  )
}
