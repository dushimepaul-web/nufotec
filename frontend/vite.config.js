import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// Un seul projet, deux points d'entrée :
//   index.html -> site public ;  admin.html -> administration (/admin) et espace médecin (/medecin), connexion (/login).
// Chacun garde ses propres styles (l'admin NiceAdmin ne touche jamais au design du site public).
const ADMIN_PATHS = /^\/(admin|medecin|login)(\/|$|\?)/

/** Développement : les adresses de l'admin servent admin.html (en production, même règle côté serveur web). */
function adminEntry() {
  const rewrite = (req, _res, next) => {
    const url = req.url || ''
    const accept = req.headers.accept || ''
    if (ADMIN_PATHS.test(url) && accept.includes('text/html')) req.url = '/admin.html'
    next()
  }
  return {
    name: 'nufotec-admin-entry',
    // corps en accolades : renvoyer une valeur ici serait pris par Vite pour un crochet « après »
    configureServer(server) { server.middlewares.use(rewrite) },
    configurePreviewServer(server) { server.middlewares.use(rewrite) },
  }
}

/**
 * Hors connexion (site public) : écrit dist/sw.js à partir de sw/service-worker.js, avec la liste des fichiers
 * du site public (code, styles, polices, y compris les pages chargées à la demande) à enregistrer sur l'appareil.
 * Les fichiers propres à l'administration n'y sont pas. Une nouvelle version du site = un nouveau sw.js.
 */
function nufotecServiceWorker() {
  let apiBase = 'http://127.0.0.1:8000/api/v1'
  return {
    name: 'nufotec-service-worker',
    apply: 'build',
    configResolved(config) {
      const env = loadEnv(config.mode, config.envDir || config.root, 'VITE_')
      apiBase = (env.VITE_API_URL || apiBase).replace(/\/+$/, '')
    },
    generateBundle(_options, bundle) {
      const files = Object.values(bundle)
      const entry = files.find((f) => f.type === 'chunk' && f.isEntry && f.facadeModuleId?.endsWith('index.html'))
      if (!entry) return
      const byName = new Map(files.map((f) => [f.fileName, f]))
      const keep = new Set()
      const visit = (name) => {
        if (keep.has(name)) return
        const f = byName.get(name)
        if (!f) return
        keep.add(name)
        if (f.type !== 'chunk') return
        ;[...f.imports, ...f.dynamicImports].forEach(visit)
        f.viteMetadata?.importedCss?.forEach(visit)
        f.viteMetadata?.importedAssets?.forEach(visit)
      }
      visit(entry.fileName)
      // polices et images référencées par le CSS du site
      for (const name of [...keep]) {
        const f = byName.get(name)
        if (f?.type === 'asset' && name.endsWith('.css')) {
          const css = String(f.source)
          for (const [, ref] of css.matchAll(/url\(["']?\/?(assets\/[^"')?#]+)/g)) keep.add(ref)
        }
      }
      // .woff : doublon des .woff2 (tous les navigateurs récents prennent le .woff2) ; la grande police
      // d'icônes (chargée seulement si une page en a besoin) est gardée à la première utilisation
      const precache = [...keep]
        .filter((n) => !n.endsWith('.woff') && !/bootstrap-icons-[^/]*\.woff2$/.test(n) && !n.endsWith('.map'))
        .concat(['logo.jpeg', 'default-product.svg', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'])
        .sort()
      const template = readFileSync(resolve(import.meta.dirname, 'sw/service-worker.js'), 'utf8')
      const id = createHash('sha256').update(template).update(precache.join('|')).update(apiBase).digest('hex').slice(0, 12)
      const source = template
        .replace("'__BUILD_ID__'", JSON.stringify(id))
        .replace('__PRECACHE_MANIFEST__', JSON.stringify(precache, null, 2))
        .replace("'__API_BASE__'", JSON.stringify(apiBase))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), adminEntry(), nufotecServiceWorker()],
  build: {
    rollupOptions: {
      input: { main: resolve(import.meta.dirname, 'index.html'), admin: resolve(import.meta.dirname, 'admin.html') },
    },
  },
})
