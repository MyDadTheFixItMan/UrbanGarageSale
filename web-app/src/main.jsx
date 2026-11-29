import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App.jsx'
import '@fontsource-variable/nunito'
import '@/index.css'
import { initErrorReporting } from '@/lib/errorReporting'
import { captureFirstTouch } from '@/lib/signupSource'

initErrorReporting()
captureFirstTouch()

ReactDOM.createRoot(document.getElementById('root')).render(
  <App />
)
