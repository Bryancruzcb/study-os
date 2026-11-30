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

export interface RequestOptions {
  /* A background read with a long limit (a course's pack): being held past it says the answer is
     big or the line is slow, not that the server is asleep, so the connection cell is not told. */
  quiet?: boolean
}

/* statuses whose answer has no body, which a Response cannot be built with one for */
const NO_BODY: ReadonlySet<number> = new Set([204, 205, 304])

const isWrite = (method: string) => method !== 'GET' && method !== 'HEAD'

/* read fresh on every write, because signing in replaces the token; it is never stored */
function csrfToken(): string | null {
  const match = /(?:^|;\s*)XSRF-TOKEN=([^;]*)/.exec(document.cookie)
  return match ? decodeURIComponent(match[1]) : null
}

/* `timeoutMs` null waits for as long as the request takes: an upload, or questions being written.
   Throws an ApiFailure of kind offline (no answer at all) or waking (held past the timeout, or
   the host's 503); any other response is returned for the caller to read.

   The limit covers the whole answer, body included. The body is read here, before the timer is
   stopped, and handed on in a Response that already holds it: an answer that stalls after its
   headers is given up on like one that never started, and no caller waits on it for ever. */
export async function request(
  url: string, init: RequestInit = {}, timeoutMs?: number | null, options: RequestOptions = {},
): Promise<Response> {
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
    const answer = await fetch(url, { ...init, headers, signal: controller.signal })
    const body = await answer.arrayBuffer()
    res = new Response(NO_BODY.has(answer.status) || body.byteLength === 0 ? null : body,
      { status: answer.status, statusText: answer.statusText, headers: answer.headers })
  } catch (cause) {
    if (controller.signal.aborted) {
      console.debug(`${method} ${url} was held past ${limit} ms`)
      if (!options.quiet) reportOutcome('timeout')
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

/* Whether a 2xx is the answer a queued write expects from the server. Every one of them answers
   with JSON, except a delete, which answers 204 with nothing. Anything else with a 2xx (a page
   of HTML from a dev server without its proxy, an empty 204 to a POST) did not come from the
   backend, and the write was not taken. */
export function isExpectedAnswer(method: string, status: number, contentType: string | null): boolean {
  if (status === 204) return method === 'DELETE'
  return (contentType ?? '').includes('application/json')
}

/* Whether the server is answering other requests properly right now: the outbox asks before it
   sets a write aside for failing, so that an outage sets nothing aside. "Who is signed in" goes
   through the session and the database, as a write does. */
export async function serverAnswering(): Promise<boolean> {
  try {
    return (await request('/api/auth/me', {}, AUTH_CHECK_TIMEOUT_MS)).ok
  } catch {
    return false
  }
}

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
  const type = res.headers.get('content-type')
  if (!isExpectedAnswer(write.method, res.status, type)) {
    console.debug(`${write.method} ${write.path} answered ${res.status} with ${type ?? 'no content type'}, which is not the server's answer to it`)
    return { type: 'unreachable' }
  }
  if (res.status === 204) return { type: 'answered', status: res.status, body: null, sentence: null }
  try {
    return { type: 'answered', status: res.status, body: await res.json() as unknown, sentence: null }
  } catch {
    // an answer cut short: the write may have been taken, and sending it again is safe
    return { type: 'unreachable' }
  }
}
