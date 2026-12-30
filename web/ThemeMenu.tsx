import { useState } from 'react'
import { savedTheme, setTheme, THEMES } from './theme.ts'

const NAMES = { system: 'System', light: 'Light', dark: 'Dark' }

export function ThemeMenu() {
  const [chosen, setChosen] = useState(savedTheme)
  return (
    <>
      <button className="theme" popoverTarget="theme-menu" aria-label="Light or dark">
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M10 2.5a7.5 7.5 0 0 1 0 15z" fill="currentColor" />
        </svg>
      </button>
      <div id="theme-menu" className="menu" popover="auto">
        {THEMES.map((theme) => (
          <button
            key={theme}
            aria-pressed={theme === chosen}
            popoverTarget="theme-menu"
            popoverTargetAction="hide"
            onClick={() => {
              setTheme(theme)
              setChosen(theme)
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 8.5l3.5 3.5L13 4.5" /></svg>
            {NAMES[theme]}
          </button>
        ))}
      </div>
    </>
  )
}
