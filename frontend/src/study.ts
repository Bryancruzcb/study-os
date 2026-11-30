import type { AnsweredAttempt, Attempt, QuestionReview, StudyAnswer, StudyQuestion, StudyQueue } from './api'

/* The study visit as plain data, and what an answer comes to when the page marks it without the
   server. Calculations only: the page holds the state and api.ts does the sending. */

/* An answer marked on this device that the server has not taken yet. It has a verdict, and no
   attempt id to change that verdict by. */
export interface UnsentAttempt {
  id: null
  verdict: 'CORRECT' | 'INCORRECT'
  score: number
  feedback: null
}

/* how an answered question stands: as the server saved it, or as this device marked it */
export type Mark = Attempt | UnsentAttempt

/* a question as this visit met it: what was asked and, once answered, how it went */
export interface Card {
  question: StudyQuestion
  attempt: Mark | null
  // the key the answer came back with, which stands in when the review fails to load
  answerKey: string | null
  // the option clicked, marked "Your answer" among the options
  picked: number | null
  // the short answer as it was sent
  submitted: string
  // a written answer whose model answer is showing, waiting for the student's own mark
  marking: boolean
  // the id an answer went into the outbox under, by which its settling is heard; null for one the server marked itself
  clientId: string | null
  // why the server turned a queued answer down, once it has
  refused: string | null
}

export type AnsweredCard = Card & { attempt: Mark }

/* The visit so far, for one course: the questions answered and moved on from, oldest
   first, then the one on the table, or none once the queue has run out. */
export interface Visit {
  courseId: number
  answered: AnsweredCard[]
  live: Card | null
  done: boolean
  // the question on the table, or the empty queue, came from what this device has saved
  fromSaved: boolean
}

export const unanswered = (question: StudyQuestion): Card =>
  ({ question, attempt: null, answerKey: null, picked: null, submitted: '', marking: false, clientId: null, refused: null })

/* the visit with one card's attempt replaced: an answered card's, or the question on the
   table's when `card` is null */
export function withAttempt(visit: Visit, card: number | null, attempt: Mark): Visit {
  if (card === null) return visit.live ? { ...visit, live: { ...visit.live, attempt } } : visit
  return { ...visit, answered: visit.answered.map((c, i) => (i === card ? { ...c, attempt } : c)) }
}

/* Whether an answered card's verdict can still change. The backend only overrides or
   self-grades a concept's most recent attempt, the only one whose schedule change it can
   still undo, so answering the same concept again later in the visit makes this one final. */
export function stillOpen(visit: Visit, card: number): boolean {
  const concept = visit.answered[card].question.conceptId
  const answeredAgain = visit.answered.slice(card + 1).some(c => c.question.conceptId === concept)
    || (visit.live?.attempt != null && visit.live.question.conceptId === concept)
  return !answeredAgain
}

/* The most characters of a written answer the server keeps. The answer boxes stop there, and
   what is sent is cut there too, so nothing is written that the server can only fail on. */
export const ANSWER_MAX_CHARS = 8000

export function heldToLimit(text: string): string {
  return text.length > ANSWER_MAX_CHARS ? text.slice(0, ANSWER_MAX_CHARS) : text
}

/* Whether an answer says anything: an option picked, the student's own mark, or some text. The
   server turns down one that carries none of these, so it is never sent and never queued. */
export function carriesAnswer(answer: StudyAnswer): boolean {
  return answer.answerIndex != null || answer.selfCorrect != null || (answer.answerText ?? '').trim() !== ''
}

/* a written answer the model has to grade, which is the one kind of answer that takes long */
export function needsGrader(answer: StudyAnswer): boolean {
  return answer.answerIndex == null && answer.selfCorrect == null
}

/* How this device marks an answer: a pick against the saved key, a written answer by the
   student's own mark. null for a written answer that has no mark yet, which nothing here can
   mark: the model answer is shown and the student says. */
export function markedHere(answer: StudyAnswer, review: QuestionReview): boolean | null {
  if (answer.answerIndex != null) return review.correctIndex === answer.answerIndex
  return answer.selfCorrect ?? null
}

export const unsent = (correct: boolean): UnsentAttempt =>
  ({ id: null, verdict: correct ? 'CORRECT' : 'INCORRECT', score: correct ? 1 : 0, feedback: null })

/* How a queued answer ended once the server answered for it: taken, with the attempt it saved,
   or turned down, with the reason. */
export type AnswerOutcome =
  | { sent: true; attempt: AnsweredAttempt | null }
  | { sent: false; reason: string }

function settledCard<C extends Card>(card: C, clientId: string, outcome: AnswerOutcome): C {
  if (card.clientId !== clientId) return card
  if (!outcome.sent) return { ...card, refused: outcome.reason }
  // the server's attempt takes the place of this device's mark: it has the id a change needs
  if (outcome.attempt === null) return card
  const { answerKey, ...attempt } = outcome.attempt
  return { ...card, attempt, answerKey: answerKey ?? card.answerKey }
}

/* the visit once the server has answered for the answer queued under `clientId` */
export function withSettled(visit: Visit, clientId: string, outcome: AnswerOutcome): Visit {
  return {
    ...visit,
    answered: visit.answered.map(card => settledCard(card, clientId, outcome)),
    live: visit.live && settledCard(visit.live, clientId, outcome),
  }
}

/* the saved queue without the topics already answered */
export function withoutTopics(queue: StudyQueue, conceptIds: ReadonlySet<number>): StudyQueue {
  if (conceptIds.size === 0) return queue
  return { ...queue, questions: queue.questions.filter(q => !conceptIds.has(q.conceptId)) }
}
