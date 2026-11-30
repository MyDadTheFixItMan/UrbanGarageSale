import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App.jsx'
import '@fontsource-variable/nunito'
import '@/index.css'
import { initErrorReporting } from '@/lib/errorReporting'
import { captureFirstTouch } from '@/lib/signupSource'

initErrorReporting()
captureFirstTouch()

// The installed app (Play Store / home screen) needs a service worker; see public/sw.js.
// Production only, so local dev never has a worker sitting between it and the dev server.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Service worker not registered', err))
  })
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <App />
)
