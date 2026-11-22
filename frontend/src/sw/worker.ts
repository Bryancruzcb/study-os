/// <reference lib="webworker" />
import { TAKE_OVER, cacheNames, cacheable, mayTakeOver, routeFor, staleCaches } from './routes'

/* The service worker: the app shell from a cache, so the app opens at once and with no network.
   Every decision it makes is a calculation in routes.ts, where the update flow is written down.
   The Vite plugin in build/serviceWorker.ts builds this file to /sw.js and fills in the two
   values below from the build it belongs to. */

declare const self: ServiceWorkerGlobalScope
/* the shell files of this build, as addresses */
declare const __SHELL_FILES__: string[]
/* changes whenever one of them does */
declare const __SHELL_VERSION__: string

const names = cacheNames(__SHELL_VERSION__)
const precached: ReadonlySet<string> = new Set(__SHELL_FILES__)

/* All of the shell or none of it: one file that cannot be fetched fails the install, and the
   worker and cache of the build before stay in charge. A hashed file never changes, so the
   browser's own copy will do; the rest are checked with the server. */
self.addEventListener('install', event => {
  event.waitUntil(caches.open(names.shell).then(cache =>
    cache.addAll(__SHELL_FILES__.map(file =>
      new Request(file, { cache: file.startsWith('/assets/') ? 'default' : 'no-cache' })))))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const stale = staleCaches(await caches.keys(), __SHELL_VERSION__)
    await Promise.all(stale.map(name => caches.delete(name)))
    // the page that registered the first worker gets it now, without a reload
    await self.clients.claim()
  })())
})

self.addEventListener('message', event => {
  if (event.data !== TAKE_OVER) return
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(pages => {
    if (mayTakeOver(pages.length)) return self.skipWaiting()
  }))
})

/* a page load: this build's index.html; the network only if the cache was cleared under the worker */
async function shell(request: Request): Promise<Response> {
  const cache = await caches.open(names.shell)
  return (await cache.match('/index.html')) ?? fetch(request)
}

async function fromShell(request: Request): Promise<Response> {
  const cache = await caches.open(names.shell)
  return (await cache.match(request, { ignoreSearch: true })) ?? fetch(request)
}

/* a hashed file: whichever cache has it, else the network, and kept for the next time */
async function asset(request: Request): Promise<Response> {
  const kept = await caches.match(request)
  if (kept) return kept
  const response = await fetch(request)
  if (cacheable(response.status, response.headers.get('content-type'))) {
    const copy = response.clone()
    void caches.open(names.assets).then(cache => cache.put(request, copy)).catch(() => undefined)
  }
  return response
}

self.addEventListener('fetch', event => {
  const { request } = event
  const route = routeFor({ method: request.method, url: request.url, mode: request.mode }, self.location.origin, precached)
  // no respondWith: the browser carries on as if there were no worker
  if (route === 'network') return
  event.respondWith(route === 'shell' ? shell(request) : route === 'asset' ? asset(request) : fromShell(request))
})
