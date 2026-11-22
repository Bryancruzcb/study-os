import { useSyncExternalStore } from 'react'
import { PING_RETRY_MS, PING_TIMEOUT_MS } from './timing'

/* Whether the server can be reached, as one cell the whole app reads. online: the last request
   was answered. offline: a request got no answer at all, or the browser says it has no network.
   waking: the host held a request past its timeout or answered 503, which is what the free
   service does for a minute or two while it starts again.

   Three things feed it: how every request ends (offline/transport.ts), the browser's online and
   offline events, and a poll of /api/ping that runs only while the cell is not online. */
export type Connection = 'online' | 'offline' | 'waking'

/* how one request ended, as far as the connection is concerned */
export type Outcome = 'answered' | 'waking' | 'timeout' | 'unreachable'

export type ConnectionEvent =
  | { type: 'request'; outcome: Outcome }
  | { type: 'browser'; online: boolean }

/* The cell's next value. The browser coming back online proves nothing about the server, so it
   changes nothing by itself: the ping it sets off decides. */
export function nextConnection(current: Connection, event: ConnectionEvent): Connection {
  if (event.type === 'browser') return event.online ? current : 'offline'
  switch (event.outcome) {
    case 'answered': return 'online'
    case 'waking':
    case 'timeout': return 'waking'
    case 'unreachable': return 'offline'
  }
}

/* a 503 is the host saying the service is starting; any other status is the server itself answering */
export function outcomeOfStatus(status: number): Outcome {
  return status === 503 ? 'waking' : 'answered'
}

let connection: Connection = typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'online'
// how many times the connection has come back, for pages that load again when it does
let reconnects = 0
const listeners = new Set<() => void>()

function apply(event: ConnectionEvent) {
  const next = nextConnection(connection, event)
  if (next === connection) return
  connection = next
  if (next === 'online') reconnects += 1
  listeners.forEach(listener => listener())
}

export function getConnection(): Connection {
  return connection
}

export function getReconnects(): number {
  return reconnects
}

export function onConnectionChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/* every request reports how it ended; a test uses the same call to put the cell where it wants it */
export function reportOutcome(outcome: Outcome): void {
  apply({ type: 'request', outcome })
}

export function useConnection(): Connection {
  return useSyncExternalStore(onConnectionChange, getConnection)
}

/* A number that goes up each time the connection comes back. A page puts it in the dependencies
   of the effect that loads its data, so the load runs again once the server can answer. */
export function useReconnects(): number {
  return useSyncExternalStore(onConnectionChange, getReconnects)
}

/* true once the cell is online, false when it is still not after `patienceMs` */
export function untilOnline(patienceMs: number): Promise<boolean> {
  if (connection === 'online') return Promise.resolve(true)
  return new Promise(resolve => {
    const done = (online: boolean) => {
      clearTimeout(timer)
      stop()
      resolve(online)
    }
    const stop = onConnectionChange(() => { if (connection === 'online') done(true) })
    const timer = setTimeout(() => done(false), patienceMs)
  })
}

/* GET /api/ping: public and database-free, so it answers as soon as the service is up. Anything
   but a 2xx here means the service is not serving yet. */
export async function pingServer(): Promise<Outcome> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS)
  try {
    const res = await fetch('/api/ping', { signal: controller.signal, cache: 'no-store' })
    return res.ok ? 'answered' : 'waking'
  } catch {
    return controller.signal.aborted ? 'timeout' : 'unreachable'
  } finally {
    clearTimeout(timer)
  }
}

/* Keeps the cell honest for as long as the app is mounted: listens for the browser's online and
   offline events, and while the cell is not online asks /api/ping, at once and then every
   PING_RETRY_MS after the last try ended. Returns the teardown. */
export function watchConnection(ping: () => Promise<Outcome> = pingServer): () => void {
  let stopped = false
  let asking = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const ask = async () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    if (stopped || asking) return
    asking = true
    const outcome = await ping()
    asking = false
    if (stopped) return
    reportOutcome(outcome)
    if (connection !== 'online') timer = setTimeout(ask, PING_RETRY_MS)
  }

  let wasOnline = connection === 'online'
  const stopListening = onConnectionChange(() => {
    const online = connection === 'online'
    // leaving online starts the poll; moving between offline and waking leaves it running
    if (wasOnline && !online) void ask()
    if (online && timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    wasOnline = online
  })
  const onOnline = () => void ask()
  const onOffline = () => apply({ type: 'browser', online: false })
  window.addEventListener('online', onOnline)
  window.addEventListener('offline', onOffline)
  // a visit that starts offline has no failed request to start the poll
  if (!wasOnline) void ask()

  return () => {
    stopped = true
    if (timer !== null) clearTimeout(timer)
    stopListening()
    window.removeEventListener('online', onOnline)
    window.removeEventListener('offline', onOffline)
  }
}
