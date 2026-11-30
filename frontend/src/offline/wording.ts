import type { Connection } from './connection'
import { plural } from '../plural'

/* What the banner says. Calculations only: the banner hands in what it read from the cells. */

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/* "today at 2:05 PM" for a time earlier today, "on Tue, Nov 17" for another day. Spelled out by
   hand from the local clock, so it reads the same in every locale. */
export function savedWhen(savedAt: number, now: number): string {
  const saved = new Date(savedAt)
  const today = new Date(now)
  const sameDay = saved.getFullYear() === today.getFullYear()
    && saved.getMonth() === today.getMonth() && saved.getDate() === today.getDate()
  if (!sameDay) return `on ${WEEKDAYS[saved.getDay()]}, ${MONTHS[saved.getMonth()]} ${saved.getDate()}`
  const hour = saved.getHours() % 12 || 12
  const minute = String(saved.getMinutes()).padStart(2, '0')
  return `today at ${hour}:${minute} ${saved.getHours() < 12 ? 'AM' : 'PM'}`
}

/* the quiet line under a course that has been saved for offline use */
export function packLine(savedAt: number, now: number): string {
  return `Saved for offline use ${savedWhen(savedAt, now)}.`
}

/* What signing out would lose, asked before it does: the answers that have not reached the
   server, or, when the waiting writes carry none (a quiz that was cleared), the change itself. */
export function unsyncedAsk(writes: number, answers: number): string | null {
  if (writes === 0) return null
  if (answers === 0) return 'A saved change has not synced yet. Signing out now deletes it from this device.'
  return answers === 1
    ? '1 answer has not synced yet. Signing out now deletes it from this device.'
    : `${answers} answers have not synced yet. Signing out now deletes them from this device.`
}

export interface BannerFacts {
  connection: Connection
  /* answers in writes that have not reached the server */
  answers: number
  /* the last try to send them stopped short */
  stalled: boolean
  /* when the oldest saved copy on screen was saved, or null with none */
  staleSince: number | null
  now: number
}

/* the line, given how it says that answers are waiting; null when there is nothing to say */
function lineWith({ connection, answers, stalled, staleSince, now }: BannerFacts, waitingSays: (answers: number) => string): string | null {
  const waiting = answers > 0 ? waitingSays(answers) : null
  const saved = staleSince === null ? null : `Showing what was saved ${savedWhen(staleSince, now)}.`
  const parts = connection === 'online'
    // the server is answering: a saved copy is on screen only because an answer was an error
    ? [saved && 'Study OS hit a problem on the server.', saved, stalled ? waiting : null]
    : [connection === 'offline' ? "You're offline." : 'Waking the server. This can take a minute.', saved, waiting]
  const said = parts.filter(part => part !== null)
  return said.length === 0 ? null : said.join(' ')
}

/* The line on the bar. null when there is nothing to say: online, with every answer live and
   nothing stuck. */
export function bannerLine(facts: BannerFacts): string | null {
  return lineWith(facts, answers => `${plural(answers, 'answer')} waiting to sync.`)
}

/* The same line as it is read out. A status region is read again, whole, whenever its text
   changes, so this one leaves the count to the bar: it says that answers are waiting when the
   first one starts to, and is not said again for the second. */
export function spokenLine(facts: BannerFacts): string | null {
  return lineWith(facts, () => 'Answers waiting to sync.')
}

/* What the banner says about writes the outbox set aside because the server kept failing on
   them; null with none. */
export function parkedLine(parked: readonly { what: string }[]): string | null {
  if (parked.length === 0) return null
  return parked.length === 1
    ? `Study OS could not sync ${parked[0].what}. The server kept failing on it, so it is kept on this device.`
    : `Study OS could not sync ${parked.length} saved changes. The server kept failing on them, so they are kept on this device.`
}
