import { useEffect, useState } from 'react'

/* When a skeleton is due. index.html paints one before any script runs, and while that is on
   screen the first page's own skeleton takes over from it at once: hiding it for the usual
   delay would blink the page empty between the two. main.tsx says so once, and the first load
   to finish ends it. */
let carriedOver = false

export function carrySkeletonOver(): void {
  carriedOver = true
}

/* false for the first `delayMs` after mounting, then true; true from the start while the boot
   skeleton is being carried over */
export function useSkeletonDue(delayMs: number): boolean {
  const [due, setDue] = useState(carriedOver)
  useEffect(() => {
    const timer = setTimeout(() => setDue(true), delayMs)
    return () => {
      clearTimeout(timer)
      // this load is over, so the next one is an ordinary wait
      carriedOver = false
    }
  }, [delayMs])
  return due
}
