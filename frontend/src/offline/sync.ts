import { followOtherTabs, getUser, onAuthChange, signOutOwed } from '../auth'
import { clearOtherRuns, clearRuns } from '../mockRun'
import { getConnection, onConnectionChange, watchConnection } from './connection'
import { outbox } from './outbox'
import { getOpenCourse, onOpenCourse, packer, resetPacks } from './pack'
import { clearOtherAccounts, clearSaved, getStaleSince, onStaleChange, refreshStale, resetStale } from './saved'
import { settleSignOut } from './signout'
import { OUTBOX_RETRY_MS, PACK_SETTLE_MS, SIGN_OUT_RETRY_MS, STALE_RETRY_MS } from './timing'

/* What keeps saved data and waiting writes in step with who is signed in and whether the server
   can be reached. App starts it once and stops it on unmount.

   - the connection is watched (browser events, and a ping while not online);
   - an account that signs in or out in another tab is followed here;
   - a sign-out the server has not heard (made offline, or while it was asleep) is sent when
     sync starts, when the connection comes back, and every SIGN_OUT_RETRY_MS while a server
     that can be reached answers it with an error;
   - an account that signs in clears every other account's saved data, then its own waiting
     writes are loaded and sent;
   - the connection coming back sends what waited, and asks again for every saved copy that was
     standing in for a live answer;
   - writes the server could not take yet are tried again every OUTBOX_RETRY_MS while online, and
     a saved copy shown because the server answered with an error every STALE_RETRY_MS;
   - the course on screen is saved for offline use (offline/pack.ts) when its pack is due. That
     is looked at PACK_SETTLE_MS after the course is opened, the account signs in, the connection
     comes back or the last waiting write is sent. */
export function startSync(): () => void {
  const stopWatching = watchConnection()
  let retry: ReturnType<typeof setTimeout> | null = null
  let reread: ReturnType<typeof setTimeout> | null = null
  let packing: ReturnType<typeof setTimeout> | null = null
  let leaving: ReturnType<typeof setTimeout> | null = null
  let stopped = false

  // Sends the sign-out the server is owed. One that got no answer waits for the connection to
  // come back, which calls this again; one the server answered with an error is tried on a timer
  const signOutOnServer = () => {
    if (!signOutOwed()) return
    void settleSignOut().then(paid => {
      if (paid || stopped || leaving !== null || getConnection() !== 'online') return
      leaving = setTimeout(() => {
        leaving = null
        signOutOnServer()
      }, SIGN_OUT_RETRY_MS)
    })
  }

  const send = () => {
    if (getUser() !== null && getConnection() === 'online') void outbox.drain()
  }

  // each cause restarts the wait, so several at once (a sign-in that also brings the connection
  // back) look once, and a course left within the wait is never fetched
  const pack = () => {
    if (packing !== null) clearTimeout(packing)
    packing = setTimeout(() => {
      packing = null
      const course = getOpenCourse()
      if (course !== null && getUser() !== null) void packer.ensure(course)
    }, PACK_SETTLE_MS)
  }

  const account = () => {
    // what the last account had on screen is not this one's
    resetStale()
    resetPacks()
    const user = getUser()
    // a mock exam another account left in progress goes with the rest of its saved data
    if (user !== null) clearOtherRuns(user)
    const cleared = user === null ? Promise.resolve() : clearOtherAccounts(user)
    void cleared.catch(() => undefined).then(() => outbox.reload()).then(send)
    pack()
    signOutOnServer()
  }

  const stopTabs = followOtherTabs()
  const stopAccount = onAuthChange(account)
  const stopConnection = onConnectionChange(() => {
    if (getConnection() !== 'online') return
    signOutOnServer()
    refreshStale()
    send()
    pack()
  })
  const stopCourse = onOpenCourse(pack)
  let waited = outbox.getState().writes > 0
  const stopOutbox = outbox.subscribe(() => {
    const { stalled, writes } = outbox.getState()
    // a pack is put off while writes wait; the last one leaving is its cue
    if (waited && writes === 0) pack()
    waited = writes > 0
    if (stalled && writes > 0 && retry === null) {
      retry = setTimeout(() => {
        retry = null
        send()
      }, OUTBOX_RETRY_MS)
    }
  })
  // offline and waking end with the connection coming back; a server that answers with errors
  // does not, so its saved copies are asked for again on a timer
  const stopStale = onStaleChange(() => {
    if (getStaleSince() === null || reread !== null) return
    reread = setTimeout(() => {
      reread = null
      if (getConnection() === 'online') refreshStale()
    }, STALE_RETRY_MS)
  })
  account()

  return () => {
    stopped = true
    stopWatching()
    stopTabs()
    stopAccount()
    stopConnection()
    stopCourse()
    stopOutbox()
    stopStale()
    if (retry !== null) clearTimeout(retry)
    if (reread !== null) clearTimeout(reread)
    if (packing !== null) clearTimeout(packing)
    if (leaving !== null) clearTimeout(leaving)
  }
}

/* Sign out of this browser: the account's saved reads, its waiting writes and any mock exam it
   left in progress go with it. Call it with the name before the page forgets who was signed in.
   A session the server ended (a 401) does not come through here, so that account's data is still
   there when it signs back in. */
export function forgetAccount(user: string): Promise<void> {
  clearRuns(user)
  return clearSaved(user).catch(cause => console.debug('could not clear saved data', cause))
}
