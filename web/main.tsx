import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { applyTheme, savedTheme } from './theme.ts'

applyTheme(savedTheme()) // before anything is drawn
await import('./styles.css')

createRoot(document.getElementById('root')!).render(<App />)
