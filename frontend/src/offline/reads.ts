import { cannotReach as unreachable, failureKind } from '../errors'
import type { Store } from './store'

/* The policy for a read whose answer is saved:

   - nothing saved: wait for the network. If the server is waking, wait for it and ask once more.
   - a saved copy: ask the network, but wait for it only briefly. An answer inside that wait is
     returned and saved. After it, the copy is returned at once, and the answer, when it lands, is
     saved and announced if it differs, so a page that listens can repaint.
   - a saved copy older than this visit's last write: the copy may be out of date because of that
     write, so the network is waited for in full. The same goes for a read that has to come from
     the server (`fromServer`), whose copy another device may have overtaken: a quiz run.
   - either of those while the server is already known not to be answering: the wait would only
     end in the request's timeout, so the copy is returned at once and the answer follows it.
   - the network fails (offline, waking, a server error): the copy is returned, and noted as
     stale so the banner can say when it was saved. The note carries the way to ask again, which
     runs when the server is back and announces the answer like any other fresher one. With no
     copy the failure is thrown.
   - the server refuses (a 4xx): the thing is gone or not this account's, so the copy is dropped
     and the refusal thrown. A 401 is thrown and the copy kept, for when the account signs back in.

   Everything it touches comes in through `deps`, so a test runs it on a map and fake timers. */

export interface Saved<T> {
  value: T
  /* when the request that fetched it was sent, in epoch milliseconds */
  savedAt: number
}

export interface ReadDeps {
  store: Store
  /* whose data this is; null (nobody signed in) turns saving off */
  user: () => string | null
  now: () => number
  graceMs: number
  /* when this visit last wrote to the server; a copy from before then is not trusted while the network can answer */
  writtenAt: () => number
  /* true once the server answers again, false when it has not within the caller's patience */
  untilOnline: () => Promise<boolean>
  /* whether the server is answering as far as the app knows; left out, it is */
  online?: () => boolean
  /* a fresher answer landed after the copy was handed out */
  announce: (key: string, value: unknown) => void
  /* the copy of `key` saved at this time is on screen in place of a live answer; `again` asks
     the network for it once more and announces what comes back */
  noteStale: (key: string, savedAt: number, again: () => Promise<void>) => void
}

/* every key of one account starts with this, so signing out can clear exactly that account */
export const userPrefix = (user: string) => `u:${encodeURIComponent(user)}:`
export const savedKey = (user: string, key: string) => `${userPrefix(user)}read:${key}`

/* answers are JSON, so their text is their identity */
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown }

export interface ReadOptions {
  /* The answer must be the server's whenever the server can be reached, and the copy only when
     it cannot: for something another device may have changed, which this one would then write
     over (a quiz run). */
  fromServer?: boolean
}

export async function cachedRead<T>(key: string, load: () => Promise<T>, deps: ReadDeps, options: ReadOptions = {}): Promise<T> {
  const owner = deps.user()
  if (owner === null) return load()
  const storeKey = savedKey(owner, key)
  // a store that cannot be read is a store with nothing in it
  const copy = await deps.store.get<Saved<T>>(storeKey).catch(() => undefined)

  /* one trip to the network; the answer is saved unless the account changed while it was out,
     or a later request has already saved a newer one */
  const ask = async (): Promise<T> => {
    const sentAt = deps.now()
    const value = await load()
    if (deps.user() === owner) {
      await deps.store
        .update<Saved<T>>(storeKey, old => (old && old.savedAt > sentAt ? old : { value, savedAt: sentAt }))
        .catch(cause => console.debug(`could not save ${key}`, cause))
    }
    return value
  }
  const drop = () => deps.store.delete(storeKey).catch(() => undefined)

  if (copy === undefined) {
    try {
      return await ask()
    } catch (e) {
      // a waking server will answer soon: the page keeps its skeleton, and the banner says why
      if (failureKind(e) !== 'waking' || !(await deps.untilOnline())) throw e
      return ask()
    }
  }

  const trip = (): Promise<Settled<T>> => ask().then(value => ({ ok: true, value }), error => ({ ok: false, error }))

  // what the caller was handed, so an answer is announced only when it differs from that
  let shown = copy.value

  /* The copy is on screen and this trip has still to end. An answer that differs is announced,
     so a page that listens repaints. A trip that fails leaves the copy noted as stale. */
  const follow = (ending: Promise<Settled<T>>): Promise<void> => ending.then(result => {
    if (deps.user() !== owner) return
    if (result.ok) {
      if (!same(result.value, shown)) {
        shown = result.value
        deps.announce(key, result.value)
      }
    } else if (unreachable(result.error)) {
      deps.noteStale(key, copy.savedAt, () => follow(trip()))
    } else if (failureKind(result.error) === 'refused') {
      void drop()
    }
  })

  /* what a failed trip comes to when the caller is still waiting for it */
  const settle = async (e: unknown): Promise<T> => {
    if (unreachable(e)) {
      deps.noteStale(key, copy.savedAt, () => follow(trip()))
      return copy.value
    }
    if (failureKind(e) === 'refused') await drop()
    throw e
  }

  const network = trip()

  if (options.fromServer || copy.savedAt <= deps.writtenAt()) {
    if (deps.online?.() === false) {
      void follow(network)
      return copy.value
    }
    const result = await network
    return result.ok ? result.value : settle(result.error)
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), deps.graceMs) })
  const first = await Promise.race([network, waited])
  clearTimeout(timer)
  if (first !== null) return first.ok ? first.value : settle(first.error)

  // the copy goes out now; the answer is dealt with when it lands
  void follow(network)
  return copy.value
}
