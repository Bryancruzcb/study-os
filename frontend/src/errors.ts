/* What a student reads when something fails. A page shows a sentence that says what happened and
   what to do next, never a status code, a URL, or an "Error:" prefix; those go to the console for
   whoever is debugging. This lives apart from api.ts because page tests replace that module whole. */

export const OFFLINE = "Can't reach Study OS. Check your connection and try again."
export const SERVER_PROBLEM = 'Study OS hit a problem on the server. Try again in a moment.'
export const SOMETHING_WENT_WRONG = 'Something went wrong. Try again.'
/* a request the host held open, or its 503, while the free service starts again */
export const WAKING = 'The server is still waking up. Try again in a minute.'
/* a change that cannot wait in the outbox, asked for while the app is not online */
export const NEEDS_CONNECTION = "That needs a connection. Try again when you're back online."
export const NEEDS_SERVER = 'That needs the server, which is still waking up. Try again in a minute.'
/* the server's own sentence for a study answer with no pick, no text and no mark; the page says
   the same before it sends or queues one */
export const EMPTY_ANSWER = 'That answer was empty. Pick an option or write an answer.'
/* working without the server, on a course whose questions and answers were never saved here */
export const NOT_SAVED = "This course is not saved on this device yet. Open it once while you're online, and it will work without a connection after that."
/* one question whose answer is not in what was saved */
export const ANSWER_NOT_SAVED = "The answer to this question is not saved on this device. Try again when you're back online."

/* Why a call failed, for code that has to choose what happens next. offline: no answer came back
   at all. waking: the host held the request past its timeout or said 503. server: a 5xx, or an
   answer that was not the JSON it should be. refused: the server turned it down (a 4xx). signed-out:
   a 401. The first three leave saved data standing; a refusal is final. */
export type FailureKind = 'offline' | 'waking' | 'server' | 'refused' | 'signed-out'

/* The Error every failed call throws. Its message is the sentence for the page, as before. */
export class ApiFailure extends Error {
  readonly kind: FailureKind
  readonly status: number | null

  constructor(kind: FailureKind, message: string, status: number | null = null) {
    super(message)
    this.name = 'ApiFailure'
    this.kind = kind
    this.status = status
  }
}

/* null for anything that is not a failed call: a bug, or a page's own Error */
export function failureKind(e: unknown): FailureKind | null {
  return e instanceof ApiFailure ? e.kind : null
}

/* True for the failures that leave saved data worth working from: no answer, a waking server, or
   a server error. A refusal and an ended sign-in are answers, and saved data does not stand in. */
export function cannotReach(e: unknown): boolean {
  const kind = failureKind(e)
  return kind === 'offline' || kind === 'waking' || kind === 'server'
}

export function kindOfStatus(status: number): FailureKind {
  if (status === 401) return 'signed-out'
  if (status === 503) return 'waking'
  return status >= 500 ? 'server' : 'refused'
}

const BY_STATUS: Readonly<Record<number, string>> = {
  400: "That request wasn't valid.",
  // the page also goes back to the sign-in form, so this is what is left on screen behind it
  401: 'Your sign-in ended. Sign in again.',
  403: "You don't have access to that.",
  404: "That isn't there any more. It may have been deleted.",
  409: 'That changed while you were working. Reload and try again.',
  413: 'That file is too big to upload (the limit is 32 MB).',
  429: 'Too many requests. Wait a moment and try again.',
}

/* The sentence for a failed response: the server's own when it sent one, since it knows what went
   wrong ("Pick at least one concept."), otherwise one chosen by the status. */
export function failureMessage(status: number, serverMessage: string | null = null): string {
  const sent = serverMessage?.trim()
  if (sent) return sent
  if (status >= 500) return SERVER_PROBLEM
  return BY_STATUS[status] ?? SOMETHING_WENT_WRONG
}

/* The sentence to show for anything a page caught. String(e) would read "Error: ..." */
export function messageOf(e: unknown): string {
  if (e instanceof Error && e.message.trim()) return e.message
  if (typeof e === 'string' && e.trim()) return e
  return SOMETHING_WENT_WRONG
}
