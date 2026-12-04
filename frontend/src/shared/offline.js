// Site public consultable hors connexion : enregistre le service worker (dist/sw.js, voir sw/service-worker.js)
// puis, en tâche de fond, met de côté les listes principales du site pour qu'elles s'ouvrent aussi sans réseau,
// même si le visiteur ne les a pas encore visitées. Seulement en production (npm run build) : en développement,
// rien n'est enregistré pour ne pas garder d'anciennes versions du code.
import { API_URL } from '../lib/api'

const WARMUP_KEY = 'nuf_offline_warmup'
const WARMUP_EVERY = 6 * 3600 * 1000   // au plus toutes les 6 heures

// Mêmes adresses ET mêmes paramètres (dans le même ordre) que les pages : c'est l'adresse exacte qui est enregistrée.
const WARMUP = [
  ['/site/parametres'],
  ['/reseaux-sociaux'],
  ['/chiffres-cles'],
  ['/produits/categories'],
  ['/produits', { per_page: 4 }],                              // accueil, téléconsultation
  ['/produits', { page: 1, per_page: 12, tri: 'recent' }],    // boutique (1re page)
  ['/medecins'],
  ['/medias/categories'],
  ['/medias', { tri: 'recent', page: 1, per_page: 100 }],     // médiathèque
  ['/actualites', { page: 1, per_page: 10 }],                 // actualités (1re page)
  ['/actualites', { per_page: 12 }],                          // médias : à la une
  ['/temoignages'],
  ['/faq'],
  ['/partenaires'],
  ['/pays'],
]

function url(path, params) {
  const query = params ? `?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}` : ''
  return `${API_URL}${path}${query}`
}

async function warmup() {
  try {
    const last = Number(localStorage.getItem(WARMUP_KEY) || 0)
    if (Date.now() - last < WARMUP_EVERY) return
    if (navigator.onLine === false || navigator.connection?.saveData) return
    localStorage.setItem(WARMUP_KEY, String(Date.now()))
  } catch {
    return
  }
  // une requête à la fois : on ne gêne pas la page en cours sur une connexion faible
  for (const [path, params] of WARMUP) {
    try {
      await fetch(url(path, params), { headers: { Accept: 'application/json, text/plain, */*', 'Accept-Language': 'fr' } })
    } catch {
      try { localStorage.removeItem(WARMUP_KEY) } catch { /* stockage indisponible */ }
      return   // réseau coupé : on reprendra au retour de la connexion
    }
  }
}

const idle = (fn) => (window.requestIdleCallback ? window.requestIdleCallback(fn, { timeout: 10000 }) : setTimeout(fn, 4000))

export function startOffline() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !import.meta.env.PROD) return

  // Nouvelle version du site mise en ligne pendant la visite : une page chargée à la demande peut ne plus
  // exister sur le serveur. On recharge une fois (la nouvelle version) au lieu d'afficher une page blanche.
  window.addEventListener('vite:preloadError', (event) => {
    if (sessionStorage.getItem('nuf_reloaded')) return
    sessionStorage.setItem('nuf_reloaded', '1')
    event.preventDefault()
    window.location.reload()
  })
  setTimeout(() => sessionStorage.removeItem('nuf_reloaded'), 10000)

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((reg) => {
        // vérifier une nouvelle version de temps en temps (application laissée ouverte longtemps)
        setInterval(() => reg.update().catch(() => {}), 3600 * 1000)
        return navigator.serviceWorker.ready
      })
      .then(() => {
        const go = () => idle(warmup)
        if (navigator.serviceWorker.controller) go()
        else navigator.serviceWorker.addEventListener('controllerchange', go, { once: true })
      })
      .catch(() => {})
  })
  window.addEventListener('online', () => idle(warmup))
}
