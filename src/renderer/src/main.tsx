import { createRoot } from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { App } from './App'

// an uncaught render error unmounts the whole UI: log which component it came from
createRoot(document.getElementById('root')!, {
  onUncaughtError: (error, info) => console.error('Uncaught UI error:', error, info.componentStack)
}).render(<App />)
