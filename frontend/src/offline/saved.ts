import { useSyncExternalStore } from 'react'
import { getUser } from '../auth'
import { getConnection, untilOnline } from './connection'
import { announceFresh } from './fresh'
import { cachedRead, savedKey, userPrefix, type ReadOptions, type Saved } from './reads'
import { getStore } from './store'
import { STALE_GRACE_MS, WAKE_PATIENCE_MS } from './timing'

/* The saved reads of the signed-in account: the policy in offline/reads.ts wired to the real
   store, clock and connection. Everything is kept under the account's username, so two people on
   one browser never see each other's courses. */

// when this visit last changed something on the server; zero until it does
let writtenAt = 0

/* Every write that the server accepted calls this. A saved copy from before it may no longer be
   what the server would say, so the next read of it waits for the network. */
export function markWritten(): void {
  writtenAt = Date.now()
}

/* The saved copies standing in for a live answer on this screen: when each was saved, and how
   to ask the network for it again. */
const staleReads = new Map<string, { savedAt: number; again: () => Promise<void> }>()
// the oldest of them, or null with none: what the banner reads
let staleSince: number | null = null
const staleListeners = new Set<() => void>()

function publishStale() {
  const next = staleReads.size === 0 ? null : Math.min(...[...staleReads.values()].map(read => read.savedAt))
  if (next === staleSince) return
  staleSince = next
  staleListeners.forEach(listener => listener())
}

function noteStale(key: string, savedAt: number, again: () => Promise<void>) {
  staleReads.set(key, { savedAt, again })
  publishStale()
}

/* another account, or a test, starts with nothing stale */
export function resetStale(): void {
  staleReads.clear()
  publishStale()
}

/* The server can be reached again: every copy standing in for a live answer is asked for once
   more. An answer that differs is announced under its key (offline/fresh.ts); one that fails
   again is noted again. */
export function refreshStale(): void {
  const waiting = [...staleReads.values()]
  resetStale()
  for (const read of waiting) void read.again()
}

export function getStaleSince(): number | null {
  return staleSince
}

export function onStaleChange(listener: () => void): () => void {
  staleListeners.add(listener)
  return () => staleListeners.delete(listener)
}

export function useStaleSince(): number | null {
  return useSyncExternalStore(onStaleChange, getStaleSince)
}

/* A read whose answer is saved under `key` for the signed-in account: `load` fetches it. */
export function read<T>(key: string, load: () => Promise<T>, options?: ReadOptions): Promise<T> {
  return cachedRead(key, load, {
    store: getStore(),
    user: getUser,
    now: Date.now,
    graceMs: STALE_GRACE_MS,
    writtenAt: () => writtenAt,
    untilOnline: () => untilOnline(WAKE_PATIENCE_MS),
    online: () => getConnection() === 'online',
    announce: announceFresh,
    noteStale,
  }, options)
}

/* the saved copy and when it was saved, without asking the network; undefined with none */
export async function savedCopy<T>(key: string): Promise<Saved<T> | undefined> {
  const user = getUser()
  if (user === null) return undefined
  return getStore().get<Saved<T>>(savedKey(user, key))
}

/* Saves `value` as the answer to `key`, as if the server had just said it. For a write the page
   made itself (a quiz run it just changed), so the next read shows it and not the server's older
   copy. Does nothing with nobody signed in. */
export async function saveCopy<T>(key: string, value: T): Promise<void> {
  const user = getUser()
  if (user === null) return
  await getStore().set(savedKey(user, key), { value, savedAt: Date.now() } satisfies Saved<T>)
}

/* Changes the saved answer to `key` in one step, and dates it now: the page knows something the
   copy does not (a topic was just answered), and an older request still on its way must not put
   the old answer back. `change` must be a calculation. With nothing saved, nothing happens. */
export async function changeCopy<T>(key: string, change: (value: T) => T): Promise<void> {
  const user = getUser()
  if (user === null) return
  const storeKey = savedKey(user, key)
  const store = getStore()
  // the read comes first so a key with nothing saved is not created by the update
  if ((await store.get<Saved<T>>(storeKey)) === undefined) return
  const savedAt = Date.now()
  await store.update<Saved<T> | undefined>(storeKey, old => (old ? { value: change(old.value), savedAt } : old))
}

export async function dropCopy(key: string): Promise<void> {
  const user = getUser()
  if (user !== null) await getStore().delete(savedKey(user, key))
}

async function clearWhere(keep: (key: string) => boolean): Promise<void> {
  const store = getStore()
  const keys = await store.keys()
  await Promise.all(keys.filter(key => !keep(key)).map(key => store.delete(key)))
}

/* signing out takes the account's saved reads and its waiting writes off this browser */
export function clearSaved(user: string): Promise<void> {
  const prefix = userPrefix(user)
  return clearWhere(key => !key.startsWith(prefix))
}

/* signing in takes every other account's saved data off this browser */
export function clearOtherAccounts(user: string): Promise<void> {
  const prefix = userPrefix(user)
  return clearWhere(key => key.startsWith(prefix))
}
