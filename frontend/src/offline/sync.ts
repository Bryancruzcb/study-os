import { getUser, onAuthChange } from '../auth'
import { clearOtherRuns, clearRuns } from '../mockRun'
import { getConnection, onConnectionChange, watchConnection } from './connection'
import { outbox } from './outbox'
import { clearOtherAccounts, clearSaved, getStaleSince, onStaleChange, refreshStale, resetStale } from './saved'
import { OUTBOX_RETRY_MS, STALE_RETRY_MS } from './timing'

/* What keeps saved data and waiting writes in step with who is signed in and whether the server
   can be reached. App starts it once and stops it on unmount.

   - the connection is watched (browser events, and a ping while not online);
   - an account that signs in clears every other account's saved data, then its own waiting
     writes are loaded and sent;
   - the connection coming back sends what waited, and asks again for every saved copy that was
     standing in for a live answer;
   - writes the server could not take yet are tried again every OUTBOX_RETRY_MS while online, and
     a saved copy shown because the server answered with an error every STALE_RETRY_MS. */
export function startSync(): () => void {
  const stopWatching = watchConnection()
  let retry: ReturnType<typeof setTimeout> | null = null
  let reread: ReturnType<typeof setTimeout> | null = null

  const send = () => {
    if (getUser() !== null && getConnection() === 'online') void outbox.drain()
  }

  const account = () => {
    // what the last account had on screen is not this one's
    resetStale()
    const user = getUser()
    // a mock exam another account left in progress goes with the rest of its saved data
    if (user !== null) clearOtherRuns(user)
    const cleared = user === null ? Promise.resolve() : clearOtherAccounts(user)
    void cleared.catch(() => undefined).then(() => outbox.reload()).then(send)
  }

  const stopAccount = onAuthChange(account)
  const stopConnection = onConnectionChange(() => {
    if (getConnection() !== 'online') return
    refreshStale()
    send()
  })
  const stopOutbox = outbox.subscribe(() => {
    const { stalled, writes } = outbox.getState()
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
    stopWatching()
    stopAccount()
    stopConnection()
    stopOutbox()
    stopStale()
    if (retry !== null) clearTimeout(retry)
    if (reread !== null) clearTimeout(reread)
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
