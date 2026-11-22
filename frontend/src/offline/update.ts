import { TAKE_OVER, shouldAskTakeOver } from '../sw/routes'
import { UPDATE_CHECK_MS } from './timing'

/* Registers the service worker (src/sw/worker.ts, built to /sw.js) and moves this browser to a
   newer build when that is safe. sw/routes.ts has the whole update flow; the page's part is:

   - a newer worker that finished installing on an earlier visit is asked to take over now, as
     the page loads. It agrees only if this is the only page open, and the page then reloads
     once into the new build;
   - a tab left open asks the server for a newer build when it comes back into view, at most
     every UPDATE_CHECK_MS. What it finds waits for the next visit: a page in use is not switched.

   main.tsx calls this in production builds only. */
export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return
  const workers = navigator.serviceWorker
  let asked = false
  // the first worker ever also takes control, and that is no reason to reload
  workers.addEventListener('controllerchange', () => {
    if (asked) window.location.reload()
  })
  workers.register('/sw.js').then(registration => {
    const waiting = registration.waiting
    if (waiting && shouldAskTakeOver(true, workers.controller !== null)) {
      asked = true
      waiting.postMessage(TAKE_OVER)
    }
    let checkedAt = Date.now()
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || Date.now() - checkedAt < UPDATE_CHECK_MS) return
      checkedAt = Date.now()
      registration.update().catch(() => undefined)
    })
  }).catch(cause => console.debug('the service worker was not registered', cause))
}
