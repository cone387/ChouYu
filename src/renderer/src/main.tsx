import React, { lazy, Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import ConfirmProvider from './components/common/ConfirmProvider'
import { initTheme } from './core/theme'
import { initSelectInteractions } from './core/select'
import { initEscapeInteractions } from './core/escape'
import './styles/tokens.css'
import './styles/index.css'

const Journal = lazy(() => import('./components/Journal/Journal'))

initTheme()
initSelectInteractions()
initEscapeInteractions()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConfirmProvider>{new URLSearchParams(window.location.search).get('view') === 'journal' ? <Suspense fallback={null}><Journal /></Suspense> : <App />}</ConfirmProvider>
  </React.StrictMode>
)
