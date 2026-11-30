/// <reference lib="webworker" />
import { LATEST, cacheNames, cacheable, isOfBuild, mayTakeOver, routeFor, shellFor, staleCaches, takeOverFiles } from './routes'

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

/* the version of the newest build installed in this browser, or null when none is noted */
async function latestBuild(): Promise<string | null> {
  const noted = await (await caches.open(LATEST.cache)).match(LATEST.key)
  return noted ? (await noted.text()) || null : null
}

/* All of the shell or none of it: one file that cannot be fetched fails the install, and the
   worker and cache of the build before stay in charge. A hashed file never changes, so the
   browser's own copy will do; the rest are checked with the server. With every file in, the
   build is noted as the newest, and page loads are answered from it from then on. */
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(names.shell)
    await cache.addAll(__SHELL_FILES__.map(file =>
      new Request(file, { cache: file.startsWith('/assets/') ? 'default' : 'no-cache' })))
    await (await caches.open(LATEST.cache)).put(LATEST.key, new Response(__SHELL_VERSION__))
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const stale = staleCaches(await caches.keys(), __SHELL_VERSION__, (await latestBuild()) ?? __SHELL_VERSION__)
    await Promise.all(stale.map(name => caches.delete(name)))
    // The page that registered the first worker gets it now, and so does the one page that
    // asked this worker to take over. Neither reloads: each already runs a build this worker serves
    await self.clients.claim()
  })())
})

self.addEventListener('message', event => {
  const files = takeOverFiles(event.data)
  if (files === null) return
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(pages => {
    if (mayTakeOver(pages.length, isOfBuild(files, __SHELL_FILES__))) return self.skipWaiting()
  }))
})

/* A page load: the index.html of the newest build installed, which is this worker's own unless a
   newer build is waiting. The network only if the caches were cleared under the worker. */
async function shell(request: Request): Promise<Response> {
  const newest = shellFor(await latestBuild(), __SHELL_VERSION__, await caches.keys())
  const page = await (await caches.open(newest)).match('/index.html')
    ?? await (await caches.open(names.shell)).match('/index.html')
  return page ?? fetch(request)
}

async function fromShell(request: Request): Promise<Response> {
  const cache = await caches.open(names.shell)
  return (await cache.match(request, { ignoreSearch: true })) ?? fetch(request)
}

/* A hashed file: whichever cache has it, else the network, and kept for the next time. Every
   cache is looked in because the page asking may be a newer build than this worker, whose files
   are in that build's own shell cache. */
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
