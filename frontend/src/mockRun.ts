import type { MockRun } from './mock'

/* Where a mock exam in progress is kept: this browser's localStorage, one run per account and
   exam, so a reload or a closed tab picks the sitting up with the clock still running. It is
   cleared when the result is handed to the outbox, and with the account's other saved data on
   sign-out. Storage can throw (a private window, blocked site data) or hold something else under
   the key; either way there is then no run to pick up, and the sitting lasts this visit. */

const PREFIX = 'studyos.mock.'

/* every run of one account starts with this; an encoded name holds no colon, so one account's
   prefix never matches another's */
const accountPrefix = (user: string) => `${PREFIX}${encodeURIComponent(user)}:`

export const mockRunKey = (user: string, examId: number) => `${accountPrefix(user)}${examId}`

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/* what came out of storage, checked field by field before the page trusts it */
function isRun(value: unknown): value is MockRun {
  if (!isRecord(value)) return false
  return typeof value.id === 'string' && isCount(value.examId) && isCount(value.startedAt)
    && isCount(value.minutes) && isCount(value.at)
    && Array.isArray(value.order) && value.order.every(Number.isInteger)
    && (value.finishedAt === null || isCount(value.finishedAt))
    && isRecord(value.answers) && Object.values(value.answers).every(answer =>
      isRecord(answer) && (answer.picked === null || isCount(answer.picked)) && typeof answer.text === 'string')
    && isRecord(value.marks) && Object.values(value.marks).every(mark => typeof mark === 'boolean')
}

export function loadRun(user: string | null, examId: number): MockRun | null {
  if (user === null) return null
  try {
    const raw = localStorage.getItem(mockRunKey(user, examId))
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return isRun(parsed) && parsed.examId === examId ? parsed : null
  } catch {
    return null
  }
}

export function saveRun(user: string | null, run: MockRun): void {
  if (user === null) return
  try {
    localStorage.setItem(mockRunKey(user, run.examId), JSON.stringify(run))
  } catch {
    // kept in the page for this visit only
  }
}

export function clearRun(user: string | null, examId: number): void {
  if (user === null) return
  try {
    localStorage.removeItem(mockRunKey(user, examId))
  } catch {
    // nothing was stored
  }
}

function clearWhere(gone: (key: string) => boolean): void {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
    for (const key of keys) {
      if (key !== null && key.startsWith(PREFIX) && gone(key)) localStorage.removeItem(key)
    }
  } catch {
    // nothing can be read, so nothing is there to clear
  }
}

/* signing out takes the account's mock exams in progress off this browser */
export function clearRuns(user: string): void {
  clearWhere(key => key.startsWith(accountPrefix(user)))
}

/* signing in takes every other account's off it */
export function clearOtherRuns(user: string): void {
  clearWhere(key => !key.startsWith(accountPrefix(user)))
}
