import { useEffect, useState } from 'react'
import Icon, { type IconName } from '../icons'
import { useConnection, type Connection } from '../offline/connection'
import { outbox, useOutbox } from '../offline/outbox'
import { useStaleSince } from '../offline/saved'
import { BANNER_CLOCK_MS, BANNER_SETTLE_MS } from '../offline/timing'
import { reloadForUpdate, useUpdateReady } from '../offline/update'
import { bannerLine, parkedLine, spokenLine } from '../offline/wording'
import { useNow } from './now'

/* the icon repeats what the words say, so the line never rests on colour or shape alone */
function iconFor(connection: Connection, stale: boolean): IconName {
  if (connection === 'offline') return 'wifi-off'
  if (connection === 'waking') return 'clock'
  return stale ? 'triangle-alert' : 'refresh-cw'
}

/* True once there has been something to say for `ms`, so a request that fails and is answered on
   the next try never flashes the line. It clears at once. */
function useSettled(speaking: boolean, ms: number): boolean {
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    if (!speaking) return
    const timer = setTimeout(() => setSettled(true), ms)
    return () => {
      clearTimeout(timer)
      setSettled(false)
    }
  }, [speaking, ms])
  return settled
}

/* The one place the app says how it stands with the server: offline, waking, answers waiting to
   sync, a saved change the server refused, one it kept failing on, and a newer version of the
   app that this page turned out to need. It sits above every page and the sign-in form.

   The line is drawn twice. The bar is what a sighted student reads, and it takes no room while
   it has nothing to say. The status region is what is read out: it is hidden from sight only,
   so it stays in the accessibility tree while it is empty and its first line is a change to a
   region that was already there. It leaves out the count of waiting answers, which changes with
   every answer given offline and would have the whole line read again each time. */
export default function ConnectionBanner() {
  const connection = useConnection()
  const { answers, stalled, dropped, parked } = useOutbox()
  const staleSince = useStaleSince()
  const now = useNow(BANNER_CLOCK_MS)
  const facts = { connection, answers, stalled, staleSince, now }
  const line = bannerLine(facts)
  const shown = useSettled(line !== null, BANNER_SETTLE_MS)
  const aside = parkedLine(parked)
  const updateReady = useUpdateReady()

  return (
    <div className="banner-slot">
      <p className="visually-hidden" role="status">{shown ? spokenLine(facts) : null}</p>
      <p className="banner">
        {shown && line && <><Icon name={iconFor(connection, staleSince !== null)} size={16} />{line}</>}
      </p>
      {updateReady && (
        <div className="banner banner--flag" role="alert">
          <Icon name="refresh-cw" size={16} />
          <p>A new version of Study OS is ready. Reload to use it.</p>
          <button type="button" className="btn btn--ghost btn--micro" onClick={reloadForUpdate}>Reload</button>
        </div>
      )}
      {aside && (
        <div className="banner banner--flag" role="alert">
          <Icon name="triangle-alert" size={16} />
          <p>{aside}</p>
          <button type="button" className="btn btn--ghost btn--micro" onClick={() => { void outbox.retryParked() }}>Try again</button>
        </div>
      )}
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
