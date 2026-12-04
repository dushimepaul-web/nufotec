import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'bootstrap/dist/css/bootstrap.min.css'
import './styles/icons/bootstrap-icons.css' // police d'icônes allégée (scripts/build_icons.py)
import './styles/fonts.css'
import './index.css'
import App from './App.jsx'
import { startOffline } from './shared/offline'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// consultation hors connexion (service worker, production seulement)
startOffline()
