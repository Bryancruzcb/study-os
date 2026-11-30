import { signOutOwed, signOutPaid } from '../auth'
import { AUTH_CHECK_TIMEOUT_MS } from './timing'
import { request } from './transport'

/* Sends the sign-out the server is owed (auth.ts). Sign out asks once; whoever keeps the app in
   step with the connection (offline/sync.ts) asks again until it is paid, and a sign-in asks
   before it starts a session the late sign-out would otherwise end. */

/* Whether the server's answer to a sign-out means the session is over: it took it, or the
   session was already gone. Anything else leaves it owed: a 403 is the server's filter turning
   the request down before it reached the sign-out, and a 5xx is the server failing. */
export function sessionEnded(status: number): boolean {
  return (status >= 200 && status < 300) || status === 401
}

async function endSession(): Promise<boolean> {
  let res = await request('/api/auth/logout', { method: 'POST' })
  if (res.status === 403) {
    // A page served from the service worker's cache has no CSRF cookie until the server has
    // answered something. Asking who is signed in plants it, and the sign-out goes once more.
    // The name in that answer is not used: the account stays signed out here.
    const who = await request('/api/auth/me', {}, AUTH_CHECK_TIMEOUT_MS)
    if (who.status === 401) return true
    res = await request('/api/auth/logout', { method: 'POST' })
  }
  return sessionEnded(res.status)
}

let sending: Promise<boolean> | null = null

/* True when nothing is owed any more: nothing was, or the server has now ended the session.
   False when it could not be told this time. Never rejects, and callers that overlap share one
   request. */
export function settleSignOut(): Promise<boolean> {
  if (!signOutOwed()) return Promise.resolve(true)
  sending ??= endSession()
    .then(ended => {
      if (ended) signOutPaid()
      return ended
    }, cause => {
      console.debug('the sign-out did not reach the server', cause)
      return false
    })
    .finally(() => { sending = null })
  return sending
}
