import { useEffect, useState } from 'react'

/* The time, read when the component mounts and on a slow tick after, so rendering never reads
   the clock and a line that says "today" stays true past midnight. */
export function useNow(tickMs: number): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), tickMs)
    return () => clearInterval(timer)
  }, [tickMs])
  return now
}
