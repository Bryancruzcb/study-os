/* What the service worker decides, as calculations over plain facts, so every decision is tested
   without a browser (routes.test.ts). worker.ts is the part that touches caches and the network.

   The update flow, which keeps a deploy from leaving anyone on a mix of old and new files, and
   never reloads a page under the student:

   - a build's worker installs only if every shell file of that build was fetched, into a cache
     named for the build. Its last step is to note itself as the newest build installed here;
   - a page load is answered with the index.html of the newest build installed, from that
     build's cache, whichever worker is in charge at that moment. The page and its hashed files
     so always come from one build, and the next page load after a deploy is the new build:
     the next visit, a reload, or the Reload the student presses. No page is reloaded for them;
   - a page that is open keeps the build it loaded for as long as it stays open. A file it loads
     on demand that the new server no longer has cannot be had; the page then says a new version
     is ready and offers to reload (offline/update.ts);
   - a new worker waits. It takes over when no page is open, or when a page that already runs
     its build asks it to and is the only one open, so the page and its worker are one build and
     nothing has to reload. A page of the old build is never handed to it;
   - taking over deletes every cache of a build that is neither its own nor the newest. */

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

/* Where the newest build installed in this browser is noted: one entry, whose body is the
   build's version. A worker writes it when its install has fetched every shell file, and every
   worker reads it to answer a page load. It is a cache because that is the one store a page, a
   waiting worker and the worker in charge all share. */
export const LATEST = { cache: `${PREFIX}latest`, key: '/latest-build' }

/* The shell cache that answers a page load: the newest installed build's while its files are
   there, and otherwise this worker's own. */
export function shellFor(latest: string | null, mine: string, have: readonly string[]): string {
  const newest = latest ? cacheNames(latest).shell : null
  return newest !== null && have.includes(newest) ? newest : cacheNames(mine).shell
}

/* The caches a worker of this build deletes when it takes over: every one of ours that belongs
   to neither this build nor the newest one installed, which page loads are answered from. */
export function staleCaches(names: readonly string[], version: string, latest: string = version): string[] {
  const kept = new Set([...Object.values(cacheNames(version)), ...Object.values(cacheNames(latest)), LATEST.cache])
  return names.filter(name => name.startsWith(PREFIX) && !kept.has(name))
}

/* what a page posts to a waiting worker to ask it to take over */
export const TAKE_OVER = 'studyos-take-over'

/* the ask itself: the files the page loaded say which build it runs */
export interface TakeOverAsk { type: typeof TAKE_OVER; files: string[] }

export function takeOverAsk(files: readonly string[]): TakeOverAsk {
  return { type: TAKE_OVER, files: [...files] }
}

/* the files named in an ask, or null for anything else a worker is sent */
export function takeOverFiles(message: unknown): string[] | null {
  if (typeof message !== 'object' || message === null) return null
  const { type, files } = message as { type?: unknown; files?: unknown }
  if (type !== TAKE_OVER || !Array.isArray(files) || !files.every(file => typeof file === 'string')) return null
  return files
}

/* A page asks only when a newer worker has finished installing and an older one serves this
   page. With no older one the worker is the first ever, and nothing needs switching. */
export function shouldAskTakeOver(waiting: boolean, controlled: boolean): boolean {
  return waiting && controlled
}

/* Whether a page runs this build: it loaded scripts, and every one is one of this build's
   hashed files. A stylesheet or a font says nothing, since one that did not change keeps its
   name from build to build. */
export function isOfBuild(pageFiles: readonly string[], shellFiles: readonly string[]): boolean {
  const scripts = pageFiles.filter(file => file.startsWith('/assets/') && file.endsWith('.js'))
  return scripts.length > 0 && scripts.every(script => shellFiles.includes(script))
}

/* The waiting worker agrees only when the page that asked is the only one open and already runs
   its build. Any other page may be the old build in the middle of something, and the old
   build's page would lose its cached files to a worker that is not its own. */
export function mayTakeOver(openPages: number, pageOfThisBuild: boolean): boolean {
  return pageOfThisBuild && openPages <= 1
}

/* What a page does when a file it loads on demand (the diagram library, the photo converter)
   cannot be had. After a deploy the server no longer has the old build's files, and a newer
   build is what brings them back: once one is installed the page offers to reload into it.
   With none, reloading would change nothing, so nothing is offered. */
export type AfterMissing = 'offer' | 'wait' | 'nothing'

export function afterMissingFile(newer: 'installed' | 'installing' | null): AfterMissing {
  if (newer === 'installed') return 'offer'
  return newer === 'installing' ? 'wait' : 'nothing'
}
