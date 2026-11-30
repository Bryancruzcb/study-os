import { markSignedOut } from '../auth'
import {
  ApiFailure, NEEDS_CONNECTION, NEEDS_SERVER, OFFLINE, SERVER_PROBLEM, WAKING, failureMessage, kindOfStatus,
} from '../errors'
import { getConnection, outcomeOfStatus, reportOutcome } from './connection'
import type { QueuedWrite, SendResult } from './outbox'
import { markWritten } from './saved'
import { AUTH_CHECK_TIMEOUT_MS, READ_TIMEOUT_MS, WRITE_TIMEOUT_MS } from './timing'

/* Every request the app makes goes through request(): api.ts for the pages, and the outbox when
   it sends a write that waited. It adds the CSRF token to a write, gives up after a timeout,
   tells the connection cell how the request ended, and marks the page signed out on a 401. */

const isWrite = (method: string) => method !== 'GET' && method !== 'HEAD'

/* read fresh on every write, because signing in replaces the token; it is never stored */
function csrfToken(): string | null {
  const match = /(?:^|;\s*)XSRF-TOKEN=([^;]*)/.exec(document.cookie)
  return match ? decodeURIComponent(match[1]) : null
}

/* `timeoutMs` null waits for as long as the request takes: an upload, or questions being written.
   Throws an ApiFailure of kind offline (no answer at all) or waking (held past the timeout, or
   the host's 503); any other response is returned for the caller to read. */
export async function request(url: string, init: RequestInit = {}, timeoutMs?: number | null): Promise<Response> {
  const headers = new Headers(init.headers)
  const method = (init.method ?? 'GET').toUpperCase()
  if (isWrite(method)) {
    const token = csrfToken()
    if (token) headers.set('X-XSRF-TOKEN', token)
  }
  const limit = timeoutMs === undefined ? (isWrite(method) ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS) : timeoutMs
  const controller = new AbortController()
  const timer = limit === null ? undefined : setTimeout(() => controller.abort(), limit)
  let res: Response
  try {
    res = await fetch(url, { ...init, headers, signal: controller.signal })
  } catch (cause) {
    if (controller.signal.aborted) {
      console.debug(`${method} ${url} was held past ${limit} ms`)
      reportOutcome('timeout')
      throw new ApiFailure('waking', WAKING)
    }
    // fetch throws only when no answer came back at all: offline, or the server is down
    console.debug(`${method} ${url} got no answer`, cause)
    reportOutcome('unreachable')
    throw new ApiFailure('offline', OFFLINE)
  } finally {
    clearTimeout(timer)
  }
  reportOutcome(outcomeOfStatus(res.status))
  if (res.status === 503) {
    console.debug(`503 ${url}`)
    throw new ApiFailure('waking', WAKING, 503)
  }
  if (res.status === 401) markSignedOut()
  if (res.ok && isWrite(method)) markWritten()
  return res
}

/* A change that cannot wait in the outbox is turned down before it is sent while the app is not
   online: the form keeps what was typed, and the sentence says what is missing. */
export function requireOnline(): void {
  const connection = getConnection()
  if (connection === 'offline') throw new ApiFailure('offline', NEEDS_CONNECTION)
  if (connection === 'waking') throw new ApiFailure('waking', NEEDS_SERVER)
}

/* the sentence the server sent with a refusal, {"error": "..."}, or null */
async function sentenceOf(res: Response): Promise<string | null> {
  try {
    const body: unknown = await res.json()
    if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') return body.error
  } catch {
    // no JSON body, so the status decides
  }
  return null
}

/* A failed response as the Error a page shows. The server turns a request down with
   {"error": "<a sentence for the page>"}, and that sentence wins; a response without one, such as a
   proxy's error page, gets a sentence chosen by its status. The status and URL go to the console. */
export async function failure(res: Response, url: string): Promise<ApiFailure> {
  const sent = await sentenceOf(res)
  console.debug(`${res.status} ${url}`)
  return new ApiFailure(kindOfStatus(res.status), failureMessage(res.status, sent), res.status)
}

// A 200 that is not JSON means the request never reached the backend: the vite dev
// server answers an unproxied /api path with index.html. res.json() would report that
// as "Unexpected token '<'", which says nothing about the cause, so the console names it
// and the page gets the plain sentence.
export async function readJson<T>(res: Response, url: string): Promise<T> {
  const type = res.headers.get('content-type') ?? ''
  if (!type.includes('application/json')) {
    console.debug(
      `${url} answered with ${type || 'no content type'}, not JSON. The backend on :8080 is ` +
      `either down or not proxied — a vite dev server started before the /api proxy was ` +
      `configured serves index.html here and needs a restart.`)
    throw new ApiFailure('server', SERVER_PROBLEM, res.status)
  }
  return res.json()
}

const sendWaiting = (write: QueuedWrite): Promise<Response> => request(write.path, {
  method: write.method,
  ...(write.body === null ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(write.body) }),
})

/* How the outbox sends a write that waited. The token comes from the cookie now, at send time.

   A write that waited can be the first thing a visit sends, and then there is no cookie to read:
   the service worker serves the page from its cache, a hashed file never sets one, and only an
   answer from the server plants it. The server turns such a write down with a 403. Asking who is
   signed in plants the cookie, and the write goes once more. A 401 or an error to that question
   is handed back as the answer, so the write stays in the queue. */
export async function sendQueued(write: QueuedWrite): Promise<SendResult> {
  let res: Response
  try {
    res = await sendWaiting(write)
    if (res.status === 403) {
      const who = await request('/api/auth/me', {}, AUTH_CHECK_TIMEOUT_MS)
      res = who.ok ? await sendWaiting(write) : who
    }
  } catch {
    return { type: 'unreachable' }
  }
  if (!res.ok) {
    const sent = await sentenceOf(res)
    console.debug(`${res.status} ${write.path}`)
    return { type: 'answered', status: res.status, body: null, sentence: failureMessage(res.status, sent) }
  }
  const type = res.headers.get('content-type') ?? ''
  const body: unknown = type.includes('application/json') ? await res.json().catch(() => null) : null
  return { type: 'answered', status: res.status, body, sentence: null }
}
