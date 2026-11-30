import { useSyncExternalStore } from 'react'
import { LATEST, afterMissingFile, cacheNames, isOfBuild, shouldAskTakeOver, takeOverAsk } from '../sw/routes'
import { UPDATE_CHECK_MS } from './timing'

/* Registers the service worker (src/sw/worker.ts, built to /sw.js) and is the page's part of the
   update flow that sw/routes.ts writes down. The page never reloads itself:

   - a newer worker that has finished installing is told which files this page loaded. It takes
     over only if they are its own build's, which they are on the first page load after it was
     installed, since that load was already answered with the new build. A page still on the old
     build is refused, keeps its own worker and its own files, and carries on;
   - a tab left open asks the server for a newer build when it comes back into view, at most
     every UPDATE_CHECK_MS. What it finds is the next page load's;
   - when a file this page loads on demand cannot be had, it looks for a newer build, and once
     one is installed it says so (the banner offers a Reload, which is that next page load).

   main.tsx calls registerServiceWorker in production builds only. */

/* the scripts and stylesheets this page loaded, as paths: what says which build it is */
function pageFiles(): string[] {
  const sources = [...document.querySelectorAll<HTMLScriptElement>('script[src]')].map(script => script.src)
  const sheets = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href]')].map(link => link.href)
  return [...sources, ...sheets].map(address => new URL(address, window.location.href).pathname)
}

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return
  const workers = navigator.serviceWorker
  // nothing here listens for the worker in charge changing: a page that reloaded on that would
  // reload whenever the browser got round to the handover, which can be half a minute into use
  workers.register('/sw.js').then(registration => {
    const ask = (worker: ServiceWorker) => {
      if (shouldAskTakeOver(true, workers.controller !== null)) worker.postMessage(takeOverAsk(pageFiles()))
    }
    const askOnceInstalled = (worker: ServiceWorker | null) => {
      worker?.addEventListener('statechange', () => { if (worker.state === 'installed') ask(worker) })
    }
    if (registration.waiting) ask(registration.waiting)
    askOnceInstalled(registration.installing)
    registration.addEventListener('updatefound', () => askOnceInstalled(registration.installing))

    let checkedAt = Date.now()
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || Date.now() - checkedAt < UPDATE_CHECK_MS) return
      checkedAt = Date.now()
      registration.update().catch(() => undefined)
    })
  }).catch(cause => console.debug('the service worker was not registered', cause))
}

/* ---- the cell: a newer build is installed, and this page needs it ---- */

let ready = false
const listeners = new Set<() => void>()

export function isUpdateReady(): boolean {
  return ready
}

export function onUpdateReady(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useUpdateReady(): boolean {
  return useSyncExternalStore(onUpdateReady, isUpdateReady)
}

/* a test starts with nothing offered */
export function resetUpdate(): void {
  ready = false
}

/* the student asked for the new version: the next page load is answered with it */
export function reloadForUpdate(): void {
  window.location.reload()
}

/* true once the worker has every file of its build; false when its install failed */
function installed(worker: ServiceWorker): Promise<boolean> {
  return new Promise(resolve => {
    const look = () => {
      if (worker.state === 'installing') return
      worker.removeEventListener('statechange', look)
      resolve(worker.state !== 'redundant')
    }
    worker.addEventListener('statechange', look)
    look()
  })
}

/* Whether a build newer than this page's is in this browser. One still installing is on its
   way. Otherwise the build noted as the newest installed decides: it is newer when its files
   are not the ones this page loaded. */
async function newerBuild(registration: ServiceWorkerRegistration): Promise<'installed' | 'installing' | null> {
  if (registration.installing) return 'installing'
  const noted = await (await caches.open(LATEST.cache)).match(LATEST.key)
  const latest = noted ? await noted.text() : ''
  if (!latest) return null
  const files = (await (await caches.open(cacheNames(latest).shell)).keys()).map(request => new URL(request.url).pathname)
  return files.length > 0 && !isOfBuild(pageFiles(), files) ? 'installed' : null
}

/* A file this page loads on demand (the diagram library, the photo converter) could not be had.
   After a deploy that is because the server no longer has this build's files. The server is
   asked for a newer build, and once one is installed the cell says a new version is ready. With
   none (no connection, or a file missing for another reason) nothing is said: a reload would
   not bring the file. Never rejects. */
export async function reportMissingFile(): Promise<void> {
  if (ready || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    if (!registration) return
    await registration.update().catch(() => undefined)
    let step = afterMissingFile(await newerBuild(registration))
    if (step === 'wait' && registration.installing) {
      if (!(await installed(registration.installing))) return
      step = afterMissingFile(await newerBuild(registration))
    }
    if (step !== 'offer' || ready) return
    ready = true
    listeners.forEach(listener => listener())
  } catch (cause) {
    console.debug('could not look for a newer build', cause)
  }
}
