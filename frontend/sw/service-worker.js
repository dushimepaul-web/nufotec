/* Service worker du site public NUFOTEC : consultation hors connexion.
 *
 * Modèle : vite.config.js (plugin nufotecServiceWorker) le copie dans dist/sw.js à chaque « npm run build »
 * en remplaçant les trois valeurs ci-dessous (version, liste des fichiers du site, adresse de l'API).
 * Ne pas modifier dist/sw.js à la main.
 *
 *  - Pages du site : réseau d'abord ; sans réseau, la page enregistrée (application React) s'ouvre quand même.
 *  - Code, styles, polices (fichiers à empreinte de assets/) : enregistrés à l'installation, servis sans réseau.
 *  - API publique (GET sans compte) : réseau d'abord ; si pas de réseau (ou réseau trop lent), dernière réponse
 *    enregistrée, marquée par l'en-tête X-Nufotec-Cache pour que le site affiche le bandeau « hors connexion ».
 *  - Images déjà vues : gardées (250 au plus) et servies sans réseau.
 *  - Administration (/admin, /medecin, /login), requêtes avec compte, audio/vidéo, envois : jamais touchés.
 */

const BUILD_ID = '__BUILD_ID__'
const PRECACHE = __PRECACHE_MANIFEST__
const API_BASE = '__API_BASE__'

const SHELL = `nufotec-shell-${BUILD_ID}`   // site de cette version (remplacé à chaque nouvelle version)
const API = 'nufotec-api-v1'                // réponses de l'API (gardées d'une version à l'autre)
const IMAGES = 'nufotec-images-v1'
const RUNTIME = 'nufotec-runtime-v1'        // fichiers du site chargés hors liste (icônes complètes, img/…)
const KEEP = [SHELL, API, IMAGES, RUNTIME]

const MAX_API = 300
const MAX_IMAGES = 250
const MAX_RUNTIME = 80
const API_TIMEOUT_MS = 5000   // réseau plus lent que ça et réponse déjà enregistrée : on montre l'enregistrée
const PAGE_TIMEOUT_MS = 4000

const SCOPE = new URL(self.registration.scope)
const INDEX = new URL('index.html', SCOPE).href
const ADMIN_PATH = new RegExp(`^${SCOPE.pathname}(admin|medecin|login)(/|$)`)
// jamais enregistrés : statistiques, santé, recherche en direct, flux (lecture audio/vidéo), téléchargements
const API_SKIP = /\/(stats|health|recherche|chatbot)(\/|\?|$)|\/(flux|stream|download|telecharger|apercu)(\/|\?|$)/

/* ───────────── installation : le site de cette version ───────────── */

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL)
    // index.html obligatoire ; le reste au mieux (un fichier manquant ne bloque pas l'installation)
    await cache.add(new Request(INDEX, { cache: 'reload' }))
    await Promise.allSettled(PRECACHE.map((path) => cache.add(new Request(new URL(path, SCOPE).href, { cache: 'reload' }))))
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter((n) => n.startsWith('nufotec-') && !KEEP.includes(n)).map((n) => caches.delete(n)))
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable().catch(() => {})
    await self.clients.claim()
  })())
})

/* ───────────── aiguillage ───────────── */

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  if (request.headers.has('range')) return                       // audio / vidéo
  const url = new URL(request.url)
  if (!['http:', 'https:'].includes(url.protocol)) return

  if (request.mode === 'navigate') {
    if (url.origin !== SCOPE.origin || ADMIN_PATH.test(url.pathname)) return
    event.respondWith(page(event))
    return
  }
  if (API_BASE && request.url.startsWith(API_BASE)) {
    if (request.headers.has('authorization') || API_SKIP.test(url.pathname)) return
    event.respondWith(apiResponse(event))
    return
  }
  if (request.destination === 'image') {
    event.respondWith(image(event))
    return
  }
  if (url.origin === SCOPE.origin) {
    if (['audio', 'video'].includes(request.destination)) return
    if (url.pathname.endsWith('/sw.js')) return
    event.respondWith(staticFile(event))
  }
})

/* ───────────── pages ───────────── */

async function page(event) {
  try {
    const preload = await event.preloadResponse
    if (preload) return preload
    return await withTimeout(fetch(event.request), PAGE_TIMEOUT_MS)
  } catch {
    // pas de réseau (ou trop lent) : l'application enregistrée ; React affiche ensuite la bonne page
    const cached = await caches.match(INDEX, { cacheName: SHELL }) || await caches.match(INDEX)
    if (cached) return cached
    return offlineHtml()
  }
}

/* ───────────── API publique ───────────── */

async function apiResponse(event) {
  const { request } = event
  const cache = await caches.open(API)
  const cached = await cache.match(request, { ignoreVary: true })
  const network = fetch(request).then(async (res) => {
    if (res.ok && res.status === 200 && isJson(res)) {
      const copy = res.clone()
      const body = await copy.blob()
      const headers = new Headers(copy.headers)
      headers.set('X-Nufotec-Saved-At', new Date().toISOString())
      await cache.put(request, new Response(body, { status: 200, statusText: 'OK', headers }))
      await trim(cache, MAX_API)
    }
    return res
  })

  if (!cached) {
    try {
      return await network
    } catch {
      return offlineJson()
    }
  }

  // une réponse est déjà enregistrée : réseau, mais pas plus de API_TIMEOUT_MS ; la mise à jour continue en fond
  event.waitUntil(network.catch(() => {}))
  try {
    return await withTimeout(network, API_TIMEOUT_MS)
  } catch {
    return markCached(cached, self.navigator?.onLine === false ? 'offline' : 'stale')
  }
}

function isJson(res) {
  return (res.headers.get('content-type') || '').includes('json')
}

/** Copie la réponse enregistrée avec l'en-tête X-Nufotec-Cache (lisible par le site, même entre domaines). */
async function markCached(res, kind) {
  const headers = new Headers()
  headers.set('Content-Type', res.headers.get('Content-Type') || 'application/json')
  headers.set('X-Nufotec-Cache', kind)
  const saved = res.headers.get('X-Nufotec-Saved-At')
  if (saved) headers.set('X-Nufotec-Saved-At', saved)
  return new Response(await res.blob(), { status: 200, statusText: 'OK', headers })
}

function offlineJson() {
  const body = {
    success: false,
    error: { code: 'OFFLINE', message: "Pas de connexion internet. Ce contenu n'a pas encore été enregistré sur cet appareil.", details: null },
  }
  return new Response(JSON.stringify(body), {
    status: 503,
    headers: { 'Content-Type': 'application/json', 'X-Nufotec-Offline': '1' },
  })
}

/* ───────────── images ───────────── */

async function image(event) {
  const { request } = event
  const cache = await caches.open(IMAGES)
  const cached = await cache.match(request.url, { ignoreVary: true })
  if (cached) {
    event.waitUntil(saveImage(request, cache).catch(() => {}))   // rafraîchie en fond, au plus une fois par jour
    return cached
  }
  try {
    return await saveImage(request, cache, true)
  } catch {
    return fetch(request).catch(() => new Response('', { status: 504 }))
  }
}

const refreshed = new Map()

async function saveImage(request, cache, first = false) {
  if (!first) {
    const last = refreshed.get(request.url) || 0
    if (Date.now() - last < 86400000) return null
  }
  refreshed.set(request.url, Date.now())
  const same = new URL(request.url).origin === SCOPE.origin
  // image d'un autre domaine (fichiers de l'API) : demandée en CORS pour pouvoir la garder sans gaspiller la place
  const res = same
    ? await fetch(request)
    : await fetch(request.url, { mode: 'cors', credentials: 'omit', headers: { Accept: request.headers.get('Accept') || 'image/*' } })
  if (res.ok) {
    await cache.put(request.url, res.clone())
    await trim(cache, MAX_IMAGES)
  }
  return res
}

/* ───────────── fichiers du site ───────────── */

async function staticFile(event) {
  const { request } = event
  const cached = await caches.match(request, { ignoreSearch: false, ignoreVary: true })
  if (cached) return cached
  try {
    const res = await fetch(request)
    if (res.ok && res.type === 'basic') {
      const cache = await caches.open(RUNTIME)
      await cache.put(request, res.clone())
      await trim(cache, MAX_RUNTIME)
    }
    return res
  } catch {
    return new Response('', { status: 504 })
  }
}

/* ───────────── outils ───────────── */

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms)
    promise.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })
}

/** Garde les `max` entrées les plus récentes (les plus anciennes sont en tête de liste). */
async function trim(cache, max) {
  const keys = await cache.keys()
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i])
}

function offlineHtml() {
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NUFOTEC — hors connexion</title><style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f4f8f6;color:#0f4c3a;text-align:center;padding:24px}button{background:#0f4c3a;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-size:16px}</style></head>
<body><div><h1>Pas de connexion internet</h1><p>Ouvrez le site une fois avec une connexion : il restera ensuite consultable sans réseau.</p>
<button onclick="location.reload()">Réessayer</button></div></body></html>`
  return new Response(html, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}

/* Le site demande d'activer tout de suite une nouvelle version. */
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting()
})
