// Service Worker for LiftGO with Workbox caching strategies
// Import Workbox from CDN (no build step needed). The Content-Security-Policy of the site
// blocks it. Without the try the whole worker would fail to install, and browsers
// would keep an old version that stores personal API responses.
try {
  importScripts('https://storage.googleapis.com/workbox-cdn/releases/6.5.4/workbox-sw.js')
} catch (error) {
  console.warn('[SW] Workbox ni na voljo, brez predpomnjenja:', error)
}

// Bump this version any time you need to force-evict all cached assets.
// On activate the SW deletes every cache not in CURRENT_CACHES, so stale
// bundles from previous deployments are cleared on the user's next visit.
// v3 also deletes the personal API responses that v2 stored.
const CACHE_VERSION = 'v3'
const CURRENT_CACHES = [
  `liftgo-precache-${CACHE_VERSION}`,
  `liftgo-static-${CACHE_VERSION}`,
  `liftgo-api-lists-${CACHE_VERSION}`,
]

if (self.workbox) {
  // CRITICAL: prevent page reload when coming back online - this prevents losing form data
  workbox.core.skipWaiting()
  workbox.core.clientsClaim()
  workbox.navigationPreload.enable()

  const { registerRoute } = workbox.routing
  const { CacheFirst, StaleWhileRevalidate } = workbox.strategies
  const { ExpirationPlugin } = workbox.expiration
  const { Queue } = workbox.backgroundSync

  // ─── 1. CACHE FIRST — Static assets (JS, CSS, fonts, icons) ────────────────
  // Not files that only one user may open: the cache is shared by everybody who uses this browser.
  const isPrivateFile = (url) =>
    /\/api\/|\/(sign|authenticated)\/|[?&](token|X-Amz-Signature)=/i.test(
      // An optimized image has the address of the original in ?url=
      `${url.href} ${url.searchParams.get('url') || ''}`
    )

  registerRoute(
    ({ request, url }) =>
      ['script', 'style', 'font', 'image'].includes(request.destination) && !isPrivateFile(url),
    new CacheFirst({
      cacheName: `liftgo-static-${CACHE_VERSION}`,
      plugins: [
        new ExpirationPlugin({
          maxEntries: 100,
          maxAgeSeconds: 30 * 24 * 60 * 60, // 30 days
        })
      ]
    })
  )

  // ─── 2. STALE WHILE REVALIDATE — Public list of craftsmen ──────────────────
  // It is the same for everybody, except that ?admin=true adds phone numbers.

  registerRoute(
    ({ url }) =>
      url.origin === self.location.origin &&
      url.pathname === '/api/obrtniki' &&
      !url.searchParams.has('admin'),
    new StaleWhileRevalidate({
      cacheName: `liftgo-api-lists-${CACHE_VERSION}`,
      plugins: [
        new ExpirationPlugin({
          maxEntries: 50,
          maxAgeSeconds: 5 * 60, // 5 minutes
        })
      ]
    })
  )

  // ─── 3. All other API responses may be personal and are never stored ───────

  // ─── 4. BACKGROUND SYNC — Queue failed povprasevanje submissions ────────────
  const bgSyncQueue = new Queue('liftgo-povprasevanje-queue', {
    maxRetentionTime: 24 * 60, // 24 hours
    onSync: async ({ queue }) => {
      let entry
      while ((entry = await queue.shiftRequest())) {
        try {
          await fetch(entry.request)
          console.log('[SW] Background sync: request replayed successfully')
        } catch (error) {
          await queue.unshiftRequest(entry)
          throw error
        }
      }
    }
  })

  // Intercept failed POST to /api/povprasevanje/public
  self.addEventListener('fetch', (event) => {
    if (
      event.request.url.includes('/api/povprasevanje/public') &&
      event.request.method === 'POST'
    ) {
      const bgSyncLogic = async () => {
        try {
          const response = await fetch(event.request.clone())
          // Online and got response — return it directly
          return response
        } catch (error) {
          // ONLY queue when truly offline (fetch failed)
          await bgSyncQueue.pushRequest({ request: event.request.clone() })
          return new Response(
            JSON.stringify({ 
              success: true, 
              offline: true,
              message: 'Povpraševanje shranjeno. Poslalo se bo samodejno, ko bo vzpostavljena povezava.' 
            }),
            { headers: { 'Content-Type': 'application/json' } }
          )
        }
      }
      event.respondWith(bgSyncLogic())
    }
  })
}

// ─── 5. OFFLINE FALLBACK for page navigation ────────────────────────────────
self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(() =>
        caches.match('/offline.html').then(r => r || new Response('Offline', { status: 503 }))
      )
    )
  }
})

// ─── 6. PRECACHE the offline page (the only one that is read from this cache) ─
self.addEventListener('install', (event) => {
  console.log('[SW] Installing...')
  event.waitUntil(
    caches.open(`liftgo-precache-${CACHE_VERSION}`).then((cache) =>
      cache.add('/offline.html')
    )
  )
  self.skipWaiting()
})

// ─── 7. CLEANUP old cache versions ───────────────────────────────────────────
// Delete every cache that is NOT in CURRENT_CACHES, including old liftgo-v1
// caches from previous deployments. This prevents stale JS bundles from
// poisoning new page loads after a deployment.
self.addEventListener('activate', (event) => {
  console.log('[SW] Activating...')
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (!CURRENT_CACHES.includes(cacheName)) {
            console.log('[SW] Deleting stale cache:', cacheName)
            return caches.delete(cacheName)
          }
        })
      )
    })
  )
  self.clients.claim()
})

// ─── 8. PUSH NOTIFICATIONS ──────────────────────────────────────────────────
self.addEventListener('push', (event) => {
  const data = event.data?.json() || {}
  event.waitUntil(
    self.registration.showNotification(data.title || 'LiftGO obvestilo', {
      body: data.body || '',
      icon: '/icons/icon-192x192.png',
      badge: '/icons/icon-72x72.png',
      data: { url: data.data?.link || data.url || '/' },
      vibrate: [100, 50, 100],
      tag: data.tag || 'liftgo-notification',
      renotify: true
    })
  )
})

// ─── 9. NOTIFICATION CLICK HANDLER ──────────────────────────────────────────
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clientList => {
      const url = event.notification.data?.url || '/'
      for (const client of clientList) {
        if (client.url === url && 'focus' in client) return client.focus()
      }
      if (clients.openWindow) return clients.openWindow(url)
    })
  )
})
