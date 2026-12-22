import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { UpdatePrompt } from './components/UpdatePrompt'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
    <UpdatePrompt />
  </React.StrictMode>,
)

// Service Worker tylko w buildzie produkcyjnym web/PWA - w dev nie cache'ujemy HMR ani modułów Vite,
// a w natywnej aplikacji Capacitor pliki i tak serwuje lokalny WebView offline.
const isNativeCapacitor = Boolean(
  (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.(),
)
if (import.meta.env.PROD && 'serviceWorker' in navigator && !isNativeCapacitor) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch((err) => console.warn('Nie udało się zarejestrować Service Workera:', err))
  })
}
