/* What the service worker decides, as calculations over plain facts, so every decision is tested
   without a browser (routes.test.ts). worker.ts is the part that touches caches and the network.

   The update flow, which keeps a deploy from leaving anyone on a mix of old and new files:

   - a build's worker installs only if every shell file of that build was fetched, into a cache
     named for the build. Until then the old worker and the old cache stay in charge;
   - a page load is answered with the index.html in that same cache, never the server's, so the
     page and the files it asks for always come from one build;
   - a new worker waits. It takes over when no page of the old build is open, or when a page that
     has just loaded asks it to and is the only one open; that page then reloads once, before the
     student has done anything on it. A page that is in use is never switched under them;
   - taking over deletes every cache of another build. */

export type Route =
  /* a page load: the cached index.html */
  | 'shell'
  /* one of this build's shell files other than a page load: from the shell cache */
  | 'precached'
  /* a hashed file under /assets/: the cache first, then the network, which is then cached */
  | 'asset'
  /* not the worker's business: the browser asks the network as if no worker were there */
  | 'network'

export interface Asked {
  method: string
  /* the absolute address */
  url: string
  /* Request.mode: 'navigate' for a page load */
  mode: string
}

/* a page load names a route of the app, never a file */
const FILE = /\.[a-z0-9]+$/i

export function routeFor(asked: Asked, origin: string, precached: ReadonlySet<string>): Route {
  if (asked.method !== 'GET') return 'network'
  const url = new URL(asked.url)
  if (url.origin !== origin) return 'network'
  // the API is never cached here: saved answers are the page's job (offline/reads.ts), and a
  // slide link is a page load of a PDF under /api/
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return 'network'
  if (asked.mode === 'navigate') return FILE.test(url.pathname) ? 'network' : 'shell'
  if (precached.has(url.pathname)) return 'precached'
  if (url.pathname.startsWith('/assets/')) return 'asset'
  return 'network'
}

/* Whether a file fetched for /assets/ may be kept. A deploy removes the old build's files, and
   an error page kept under a script's address would break that script for good. */
export function cacheable(status: number, contentType: string | null): boolean {
  return status === 200 && !(contentType ?? '').includes('text/html')
}

const PREFIX = 'studyos-'

export interface CacheNames { shell: string; assets: string }

export function cacheNames(version: string): CacheNames {
  return { shell: `${PREFIX}shell-${version}`, assets: `${PREFIX}assets-${version}` }
}

/* the caches a worker of this build deletes when it takes over: every one of ours from another build */
export function staleCaches(names: readonly string[], version: string): string[] {
  const mine = cacheNames(version)
  return names.filter(name => name.startsWith(PREFIX) && name !== mine.shell && name !== mine.assets)
}

/* what a page posts to a waiting worker to ask it to take over */
export const TAKE_OVER = 'studyos-take-over'

/* A page that has just loaded asks only when a newer worker is waiting and an older one served
   this page. With no older one the worker is the first ever, and nothing needs switching. */
export function shouldAskTakeOver(waiting: boolean, controlled: boolean): boolean {
  return waiting && controlled
}

/* The waiting worker agrees only when the page that asked is the only one open: any other page
   is running the old build and may be in the middle of something. */
export function mayTakeOver(openPages: number): boolean {
  return openPages <= 1
}
