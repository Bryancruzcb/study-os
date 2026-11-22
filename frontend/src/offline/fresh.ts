import { useEffect } from 'react'

/* A fresher answer for a saved read. A read that had a saved copy hands the copy to its caller
   after a short wait and lets the network finish in the background (offline/reads.ts); when that
   answer lands and differs, it is announced here under the read's key (offline/keys.ts), and a
   page that listens repaints without a reload. */

type Listener = (value: unknown) => void

const listeners = new Map<string, Set<Listener>>()

export function onFresh<T>(key: string, listener: (value: T) => void): () => void {
  const heard = listener as Listener
  const set = listeners.get(key) ?? new Set<Listener>()
  listeners.set(key, set)
  set.add(heard)
  return () => {
    set.delete(heard)
    if (set.size === 0) listeners.delete(key)
  }
}

export function announceFresh(key: string, value: unknown): void {
  // a copy of the set: a listener that unsubscribes while it is told does not disturb the rest
  for (const listener of [...(listeners.get(key) ?? [])]) listener(value)
}

/* Hands the page the fresher answer for `key` when one lands. Pass a state setter, or another
   function that keeps its identity between renders, so the subscription is made once. */
export function useFresh<T>(key: string, listener: (value: T) => void): void {
  useEffect(() => onFresh<T>(key, listener), [key, listener])
}
