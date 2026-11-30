import type { LastMock, Readiness, WeakTopic } from './api'
import { dayLabel } from './dates'
import type { IconName } from './icons'
import { plural } from './plural'

/* How ready the student is for an exam, in words and shares. Calculations only: the server works
   the figure out, and this turns its answer into what the dashboard and the mock exam's result
   say and draw. */

/* What the page knows about a course's readiness: still asking, could not find out, or the
   server's list with one entry per exam ahead. */
export type ReadinessState = 'loading' | 'failed' | readonly Readiness[]

export function forExam(state: ReadinessState | null | undefined, examId: number): Readiness | null {
  if (state == null || state === 'loading' || state === 'failed') return null
  return state.find(entry => entry.examId === examId) ?? null
}

/* "68% ready" */
export const readyLine = (readiness: Readiness) => `${readiness.percent}% ready`

/* how an exam's topics stand, in the order the bar draws them: best first */
export type Part = 'secure' | 'shaky' | 'weak' | 'new'

export interface ReadyPart {
  part: Part
  count: number
  /* "22 secure" */
  label: string
  icon: IconName
}

const WORDS: Record<Part, string> = { secure: 'secure', shaky: 'shaky', weak: 'weak', new: 'not started' }
const ICONS: Record<Part, IconName> = { secure: 'circle-check', shaky: 'circle-dot', weak: 'refresh-cw', new: 'circle-dashed' }

/* the four parts of the bar, each with its count in words and its icon, so the colour is never
   the only thing that tells them apart */
export function parts(readiness: Readiness): ReadyPart[] {
  const counts: Record<Part, number> = {
    secure: readiness.secure, shaky: readiness.shaky, weak: readiness.weak, new: readiness.notStarted,
  }
  return (['secure', 'shaky', 'weak', 'new'] as const).map(part => ({
    part, count: counts[part], label: `${counts[part]} ${WORDS[part]}`, icon: ICONS[part],
  }))
}

/* the two sentences behind "How this is worked out" */
export const HOW_READY = 'A topic is secure once your last two answers on it were right, shaky after one right answer, '
  + 'and weak when the last one was wrong; study answers and mock exam answers both count. '
  + 'The figure is the share of the exam\'s topics that are secure, with a shaky topic counting as half.'

/* the day a mock was finished, on the student's own calendar */
function dayOf(instant: string): string {
  const at = new Date(instant)
  const two = (n: number) => String(n).padStart(2, '0')
  return dayLabel(`${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`)
}

export function lastMockLine(last: LastMock): string {
  return `${last.correct} of ${last.total} right (${last.percent}%) on ${dayOf(last.finishedAt)}`
}

/* what the exam's mock exams add up to, in one line; null before the first */
export function mocksLine(readiness: Readiness): string | null {
  if (readiness.lastMock === null) return null
  const taken = readiness.mocks === 1 ? 'Your mock exam' : `The last of ${plural(readiness.mocks, 'mock exam')}`
  return `${taken}: ${lastMockLine(readiness.lastMock)}.`
}

/* the card of topics to work on is the exam's once there is one ahead, and says whose it is */
export const focusTitle = (examName: string) => `Work on these next for ${examName}`

/* "weak · 1 of 4 right": where a listed topic stands and the answers behind that */
export function topicLine(topic: WeakTopic): string {
  return `${topic.standing === 'WEAK' ? 'weak' : 'shaky'} · ${topic.correct} of ${topic.attempts} right`
}

/* the card lists five at most; the rest of the exam's weak and shaky topics are counted */
export function focusMore(readiness: Readiness): string | null {
  const more = readiness.weak + readiness.shaky - readiness.weakest.length
  return more > 0 ? `${plural(more, 'more topic')} to work on for this exam.` : null
}

/* said where the figure would be when the server could not be asked for it */
export const READY_FAILED = 'Could not work out how ready you are. The rest of this page is as it was.'

/* what the exam's card says with no topic to list */
export function focusEmpty(readiness: Readiness): string {
  if (readiness.topics === 0) return 'This exam\'s lectures have no topics with questions yet.'
  if (readiness.notStarted === readiness.topics) return 'Answer a few questions and the topics to work on for this exam will show up here.'
  return 'Nothing weak or shaky: every topic you have started for this exam is secure.'
}

/* the result of a mock says how the figure moved: "72% ready for Midterm, up from 68%" */
export function readyAfter(after: Readiness, examName: string, before: Readiness | null): string {
  const moved = before === null || before.percent === after.percent ? ''
    : `, ${after.percent > before.percent ? 'up' : 'down'} from ${before.percent}%`
  return `ready for ${examName}${moved}`
}
