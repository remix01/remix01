/** @jest-environment node */
import fs from 'fs'
import path from 'path'
import vm from 'vm'
import { pathToRegexp } from 'next/dist/compiled/path-to-regexp'
import { CACHE_HEADER_RULES, OTHER_SECTIONS, PRIVATE_NO_STORE, PRIVATE_SECTIONS } from '@/lib/http/cache-headers'

const root = path.resolve(__dirname, '../..')

/** The value that Next.js sends: the last matching rule wins. */
function cacheControl(pathname: string) {
  return CACHE_HEADER_RULES.filter((rule) => pathToRegexp(rule.source).test(pathname)).at(-1)?.headers[0].value
}

/** Paths of all pages or routes in app/, with route groups removed and [id] filled in. */
function appPaths(file: string, dir = path.join(root, 'app')): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return appPaths(file, full)
    if (entry.name !== file) return []
    const parts = path.relative(path.join(root, 'app'), dir).split(path.sep).filter((part) => part && !part.startsWith('('))
    return ['/' + parts.map((part) => (part.startsWith('[') ? 'ljubljana' : part)).join('/')]
  })
}

describe('Cache-Control rules', () => {
  it('keeps every API private unless the route itself says otherwise', () => {
    const routes = appPaths('route.ts').filter((route) => route.startsWith('/api/'))
    expect(routes.length).toBeGreaterThan(150)
    expect(routes.filter((route) => cacheControl(route) !== PRIVATE_NO_STORE)).toEqual([])
    expect(cacheControl('/api/unknown')).toBe(PRIVATE_NO_STORE)
    expect(cacheControl('/api/ljubljana')).toBe(PRIVATE_NO_STORE)
  })

  it('caches the category and city pages publicly', () => {
    for (const page of ['/vodovodna-dela/ljubljana', '/elektrika/novo-mesto', '/api-servis/celje', '/profilne-stene/koper']) {
      expect(cacheControl(page)).toMatch(/^public, /)
    }
  })

  it('does not treat any other address as a category', () => {
    for (const page of ['/vodovodna-dela/neznano', '/vodovodna-dela/ljubljana/x', '/mojstri/ljubljana', '/blog/ljubljana', '/wp.php/ljubljana']) {
      expect(cacheControl(page)).toBeUndefined()
    }
  })

  it('keeps every personal page private', () => {
    const pages = appPaths('page.tsx').filter((page) => PRIVATE_SECTIONS.includes(page.split('/')[1]))
    expect(pages.length).toBeGreaterThan(70)
    expect(pages.filter((page) => cacheControl(page) !== PRIVATE_NO_STORE)).toEqual([])
  })

  it('knows every section of the app, so a new one cannot pass as a category', () => {
    const sections = [...appPaths('page.tsx'), ...appPaths('route.ts')].map((page) => page.split('/')[1])
    const known = ['', 'ljubljana', ...PRIVATE_SECTIONS, ...OTHER_SECTIONS]
    expect([...new Set(sections)].filter((section) => !known.includes(section) && !section.includes('.'))).toEqual([])
  })

  it('lists a section as private when its page reads the session', () => {
    const readers: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/^(page|layout)\.tsx$/.test(entry.name) && /lib\/supabase\/server'|auth\.getUser|cookies\(\)/.test(fs.readFileSync(full, 'utf8'))) {
          readers.push(path.relative(path.join(root, 'app'), dir).split(path.sep).filter((part) => !part.startsWith('('))[0] ?? '')
        }
      }
    }
    walk(path.join(root, 'app'))
    expect(readers.filter((section) => section && !PRIVATE_SECTIONS.includes(section))).toEqual([])
  })

  it('never sends a CDN header that would win over Cache-Control', () => {
    expect(CACHE_HEADER_RULES.flatMap((rule) => rule.headers.map((header) => header.key))).toEqual(CACHE_HEADER_RULES.map(() => 'Cache-Control'))
  })
})

describe('service worker', () => {
  type Match = (input: { url: URL; request: { destination: string } }) => boolean
  const routes: { match: Match; strategy: { cacheName: string } }[] = []
  const listeners: Record<string, ((event: any) => void)[]> = {}
  const cacheNames = ['liftgo-user-data-v2', 'liftgo-static-v2', 'liftgo-static-v3']
  const deleted: string[] = []

  class Strategy { cacheName: string; constructor(options: { cacheName: string }) { this.cacheName = options.cacheName } }
  class Plugin {}
  const workbox = {
    core: { skipWaiting() {}, clientsClaim() {} },
    navigationPreload: { enable() {} },
    routing: { registerRoute: (match: Match, strategy: Strategy) => routes.push({ match, strategy }) },
    strategies: { CacheFirst: Strategy, StaleWhileRevalidate: Strategy, NetworkFirst: Strategy },
    expiration: { ExpirationPlugin: Plugin },
    backgroundSync: { Queue: Plugin },
  }
  const self = {
    workbox,
    skipWaiting() {},
    location: { origin: 'https://liftgo.net' },
    clients: { claim() {} },
    addEventListener: (type: string, listener: (event: any) => void) => (listeners[type] ??= []).push(listener),
  }
  vm.runInNewContext(fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8'), {
    importScripts() {}, workbox, self, URL, console: { log() {} },
    caches: { keys: async () => cacheNames, delete: async (name: string) => deleted.push(name) },
  })

  const storedIn = (address: string, destination = '') =>
    routes.find((route) => route.match({ url: new URL(address, self.location.origin), request: { destination } }))?.strategy.cacheName

  it('stores no API response except the public list of craftsmen', () => {
    const apis = appPaths('route.ts').filter((route) => route.startsWith('/api/'))
    expect(apis.filter((api) => storedIn(api))).toEqual(['/api/obrtniki'])
    expect(storedIn('/api/obrtniki?admin=true')).toBeUndefined()
    expect(storedIn('/api/profile')).toBeUndefined()
  })

  it('stores scripts and public images, but no private file', () => {
    const image = (address: string) => storedIn(address, 'image')
    expect(storedIn('/_next/static/chunks/a.js', 'script')).toBe('liftgo-static-v3')
    expect(image('/images/a.png')).toBe('liftgo-static-v3')
    expect(image('/_next/image?url=%2Fimages%2Fa.png&w=64&q=75')).toBe('liftgo-static-v3')
    expect(image('https://x.supabase.co/storage/v1/object/public/portfolio/a.png')).toBe('liftgo-static-v3')
    const signed = 'https://x.supabase.co/storage/v1/object/sign/documents/a.png?token=t'
    expect(image(signed)).toBeUndefined()
    expect(image(`/_next/image?url=${encodeURIComponent(signed)}&w=64&q=75`)).toBeUndefined()
    expect(image('/api/storage/a.png')).toBeUndefined()
    expect(image('/images/100%.png')).toBe('liftgo-static-v3')
  })

  it('still installs when the Content-Security-Policy blocks Workbox', () => {
    const types: string[] = []
    vm.runInNewContext(fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8'), {
      importScripts() { throw new Error('NetworkError') },
      self: { addEventListener: (type: string) => types.push(type) },
      console: { warn() {} },
    })
    expect(types).toEqual(expect.arrayContaining(['install', 'activate', 'push', 'notificationclick']))
  })

  it('deletes the personal responses stored by the previous version', async () => {
    const pending: Promise<unknown>[] = []
    listeners.activate.forEach((listener) => listener({ waitUntil: (work: Promise<unknown>) => pending.push(work) }))
    await Promise.all(pending)
    expect(deleted).toEqual(['liftgo-user-data-v2', 'liftgo-static-v2'])
  })
})
