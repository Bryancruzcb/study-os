import { useEffect, useState } from 'react'
import Icon, { type IconName } from '../icons'
import { useConnection, type Connection } from '../offline/connection'
import { outbox, useOutbox } from '../offline/outbox'
import { useStaleSince } from '../offline/saved'
import { BANNER_CLOCK_MS, BANNER_SETTLE_MS } from '../offline/timing'
import { bannerLine } from '../offline/wording'

/* the icon repeats what the words say, so the line never rests on colour or shape alone */
function iconFor(connection: Connection, stale: boolean): IconName {
  if (connection === 'offline') return 'wifi-off'
  if (connection === 'waking') return 'clock'
  return stale ? 'triangle-alert' : 'refresh-cw'
}

/* the time, read when the banner mounts and on a slow tick after, so rendering never reads the clock */
function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), BANNER_CLOCK_MS)
    return () => clearInterval(timer)
  }, [])
  return now
}

/* The line stays hidden until it has had something to say for `ms`, so a request that fails and
   is answered on the next try never flashes it. It clears at once. */
function useSettled(line: string | null, ms: number): string | null {
  const [settled, setSettled] = useState(false)
  const speaking = line !== null
  useEffect(() => {
    if (!speaking) return
    const timer = setTimeout(() => setSettled(true), ms)
    return () => {
      clearTimeout(timer)
      setSettled(false)
    }
  }, [speaking, ms])
  return settled ? line : null
}

/* The one place the app says how it stands with the server: offline, waking, answers waiting to
   sync, and a saved change the server refused. It sits above every page and the sign-in form.
   The status region is always in the tree, so the first line it gets is read out, and it takes
   no room while it has nothing to say. */
export default function ConnectionBanner() {
  const connection = useConnection()
  const { answers, stalled, dropped } = useOutbox()
  const staleSince = useStaleSince()
  const now = useNow()
  const line = useSettled(bannerLine({ connection, answers, stalled, staleSince, now }), BANNER_SETTLE_MS)

  return (
    <div className="banner-slot">
      <p className="banner" role="status">
        {line && <><Icon name={iconFor(connection, staleSince !== null)} size={16} />{line}</>}
      </p>
      {dropped.length > 0 && (
        <div className="banner banner--flag" role="alert">
          <Icon name="triangle-alert" size={16} />
          <p>{dropped.join('\n')}</p>
          <button type="button" className="btn btn--ghost btn--micro" onClick={() => outbox.dismissDropped()}>Dismiss</button>
        </div>
      )}
    </div>
  )
}
