import { type KeyboardEvent, useEffect, useState } from 'react'
import type { AccountSuggestion, SuggestionsResponse } from '../shared/api.ts'
import { call } from './api.ts'
import { Face } from './Face.tsx'

/** How long to wait for another key before asking. */
const PAUSE_MS = 150
const LIST = 'handle-suggestions'
const optionId = (index: number) => `${LIST}-${index}`

/** A field for a handle, which suggests accounts as someone types. Any other handle or DID can be typed in full. */
export function HandleInput({ name, label }: { name: string; label: string }) {
  const [value, setValue] = useState('')
  /** What to find suggestions for. Empty once one is chosen or the list is dismissed. */
  const [typed, setTyped] = useState('')
  const [found, setFound] = useState<AccountSuggestion[]>([])
  const [active, setActive] = useState(-1)

  useEffect(() => {
    if (!typed) return setFound([])
    const asking = new AbortController()
    const timer = setTimeout(async () => {
      const answer = await call<SuggestionsResponse>('GET', `/api/suggestions?${new URLSearchParams({ q: typed })}`, undefined, asking.signal).catch(() => null)
      if (asking.signal.aborted) return
      setFound(answer?.accounts ?? [])
      setActive(-1)
    }, PAUSE_MS)
    return () => {
      clearTimeout(timer)
      asking.abort()
    }
  }, [typed])

  // A handle typed in full needs no help, and the list would cover the button.
  const isComplete = found.some(({ handle }) => handle === typed.replace(/^@/, '').toLowerCase())
  const shown = typed && !isComplete ? found : []

  function dismiss() {
    setTyped('')
    setFound([])
    setActive(-1)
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
      setActive((active + 1 + (event.key === 'ArrowDown' ? 1 : stops - 1)) % stops - 1)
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
            setValue(event.target.value)
            setTyped(event.target.value.trim())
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
            onPointerMove={() => setActive(i)}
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
