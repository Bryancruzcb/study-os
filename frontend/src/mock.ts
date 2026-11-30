import type { Connection } from './offline/connection'
import type { Exam, MockInput, MockSaveOutcome, QuestionReview, QuizQuestion } from './api'
import { leadExam } from './plan'
import { plural } from './plural'
import { buildQuiz, byLecture, tally, type LectureScore, type QuizAnswer, type QuizRun } from './quiz'
import { heldToLimit } from './study'

/* A timed mock exam, worked out in the browser. Calculations only: the page hands in the
   questions, the clock's reading and what the student did, and draws what comes back. The run
   itself is plain data, so the page can keep it in storage and pick it up after a reload. */

export const DEFAULT_QUESTIONS = 20
export const MINUTES_PER_QUESTION = 1.5
/* the most the server takes in one mock */
export const MAX_QUESTIONS = 200
export const MAX_MINUTES = 600
/* the clock is read out when this much time is left, and at no other moment */
const FIVE_MINUTES_MS = 5 * 60_000
const ONE_MINUTE_MS = 60_000
/* how often the page reads the time while an exam is being sat; the clock shows whole seconds,
   so twice a second keeps it from skipping one */
export const CLOCK_TICK_MS = 500

/* what the student has put down for one question: an option, or text, or neither yet */
export interface MockAnswer {
  picked: number | null
  text: string
}

/* A mock exam in progress. id is the UUID the result is saved under, chosen when the exam
   starts. Times are epoch milliseconds. finishedAt is null while the exam is being sat; once it
   is set the answers are closed and the written ones are being marked. */
export interface MockRun {
  id: string
  examId: number
  startedAt: number
  /* the time limit; the deadline is startedAt plus this */
  minutes: number
  /* question ids in exam order */
  order: number[]
  answers: Record<number, MockAnswer>
  /* the index in order of the question on screen */
  at: number
  finishedAt: number | null
  /* the student's own mark for each written answer */
  marks: Record<number, boolean>
}

/* ---- setup ---- */

/* The exam a mock is for: the one the address asks for when it is still ahead, then one with a
   sitting already in progress, then the nearest exam ahead. null with no exam ahead. */
export function chosenExam(exams: readonly Exam[], asked: string | null, inProgress: readonly number[] = []): Exam | null {
  const ahead = exams.filter(exam => exam.status !== 'past')
  return ahead.find(exam => String(exam.id) === asked)
    ?? ahead.find(exam => inProgress.includes(exam.id))
    ?? leadExam(ahead)
}

/* the questions an exam can ask: the ones from its lectures */
export function examPool(questions: readonly QuizQuestion[], lectureIds: readonly number[]): QuizQuestion[] {
  const covered = new Set(lectureIds)
  return questions.filter(q => covered.has(q.lectureId))
}

/* how many questions a mock asks: what was asked for, held between one and the pool (or the
   server's limit); anything that is not a number is the default */
export function questionCount(asked: number, pool: number): number {
  const most = Math.min(pool, MAX_QUESTIONS)
  const wanted = Number.isFinite(asked) ? Math.round(asked) : DEFAULT_QUESTIONS
  return Math.max(Math.min(wanted, most), Math.min(1, most))
}

/* a minute and a half a question, rounded up */
export function defaultMinutes(count: number): number {
  return Math.min(MAX_MINUTES, Math.max(1, Math.ceil(count * MINUTES_PER_QUESTION)))
}

/* a typed time limit held to what the server takes; anything else is the default for the count */
export function minutesFor(asked: number, count: number): number {
  if (!Number.isFinite(asked)) return defaultMinutes(count)
  return Math.min(MAX_MINUTES, Math.max(1, Math.round(asked)))
}

/* What the setup starts with: the exam's last mock when there is one, so the next sitting matches
   the last, and otherwise twenty questions at a minute and a half each. */
export function setupDefaults(pool: number, last: { total: number; minutes: number } | null): { count: number; minutes: number } {
  const count = questionCount(last?.total ?? DEFAULT_QUESTIONS, pool)
  return { count, minutes: last && last.total === count ? last.minutes : defaultMinutes(count) }
}

/* The question ids a mock asks, in exam order: only the exam's lectures, dealt from every topic
   in turn, so no topic gets a second question before every topic has one. The quiz deals the
   same way, so this is its draw with the exam's lectures and the mock's cap. */
export function drawMock(
  questions: readonly QuizQuestion[],
  lectureIds: readonly number[],
  count: number,
  random: () => number = Math.random,
): number[] {
  const pool = examPool(questions, lectureIds)
  if (pool.length === 0) return []
  return buildQuiz(pool, new Set(lectureIds), questionCount(count, pool.length), random)
}

export function newRun(id: string, examId: number, order: readonly number[], minutes: number, now: number): MockRun {
  return { id, examId, startedAt: now, minutes, order: [...order], answers: {}, at: 0, finishedAt: null, marks: {} }
}

/* ---- the clock ---- */

export function deadlineOf(run: Pick<MockRun, 'startedAt' | 'minutes'>): number {
  return run.startedAt + run.minutes * 60_000
}

/* milliseconds left before the deadline, and never less than none */
export function timeLeft(deadline: number, now: number): number {
  return Math.max(0, deadline - now)
}

/* "27:40", or "1:05:09" with an hour or more left. A started second counts as a whole one, so
   the clock opens on the full limit and reads 0:00 only when the time is gone. */
export function clock(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

/* the clock in words, for a screen reader that is asked for it: "27 minutes 40 seconds left" */
export function spokenTime(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const said = [
    hours > 0 ? plural(hours, 'hour') : null,
    minutes > 0 ? plural(minutes, 'minute') : null,
    // an hour or more away, the seconds are noise
    hours === 0 && (seconds > 0 || minutes === 0) ? plural(seconds, 'second') : null,
  ].filter((part): part is string => part !== null)
  return `${said.join(' ')} left`
}

/* What a screen reader hears about the time: nothing until five minutes are left, then that, then
   one minute. An exam shorter than a mark never says it, since it was never above it. */
export function timeWarning(left: number, limit: number): string {
  if (left <= ONE_MINUTE_MS && limit > ONE_MINUTE_MS) return 'One minute left.'
  if (left <= FIVE_MINUTES_MS && limit > FIVE_MINUTES_MS) return 'Five minutes left.'
  return ''
}

export const TIME_RAN_OUT = 'Time ran out, so the exam finished by itself.'

/* What the page's one status region says as the exam goes: the time marks while it is being sat,
   and, once the clock has ended it, that it did. The region outlives the sitting, so the last
   line is a change to a region already on the page, which is what a screen reader reads out. */
export function said(run: MockRun | null, left: number): string {
  if (run === null) return ''
  if (run.finishedAt === null) return timeWarning(left, run.minutes * 60_000)
  return ranOut(run) ? TIME_RAN_OUT : ''
}

/* "27 min 40 s" between two instants */
export function timeUsed(startedAt: number, finishedAt: number): string {
  const total = Math.max(0, Math.round((finishedAt - startedAt) / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return `${hours} h ${minutes} min`
  return minutes > 0 ? `${minutes} min ${seconds} s` : `${seconds} s`
}

/* ---- sitting ---- */

export function isAnswered(answer: MockAnswer | undefined): boolean {
  return answer !== undefined && (answer.picked !== null || answer.text.trim() !== '')
}

export function withAnswer(run: MockRun, questionId: number, answer: MockAnswer): MockRun {
  return { ...run, answers: { ...run.answers, [questionId]: answer } }
}

/* the run with another question on screen; an index off either end stays on the nearest one */
export function movedTo(run: MockRun, index: number): MockRun {
  return { ...run, at: Math.max(0, Math.min(index, run.order.length - 1)) }
}

/* The run closed at `now`. Time past the deadline is not the student's, so a sitting that ran out
   while the tab was shut ends at its deadline. */
export function finishedRun(run: MockRun, now: number): MockRun {
  return { ...run, finishedAt: Math.max(run.startedAt, Math.min(now, deadlineOf(run))) }
}

/* A run as it stands at `now`: one still being sat whose deadline has passed is over, which is
   how a sitting ends at zero and how one left in a closed tab is found on the next visit. */
export function caughtUp(run: MockRun, now: number): MockRun {
  return run.finishedAt === null && timeLeft(deadlineOf(run), now) === 0 ? finishedRun(run, now) : run
}

/* the sitting ended because the time ran out, not because the student finished */
export function ranOut(run: MockRun): boolean {
  return run.finishedAt !== null && run.finishedAt >= deadlineOf(run)
}

export function withMark(run: MockRun, questionId: number, correct: boolean): MockRun {
  return { ...run, marks: { ...run.marks, [questionId]: correct } }
}

/* one question in the navigator */
export interface NavRow {
  id: number
  /* its number in the exam, from one */
  n: number
  answered: boolean
  current: boolean
}

export function navRows(run: MockRun, questions: readonly QuizQuestion[]): NavRow[] {
  return questions.map((q, i) => ({ id: q.id, n: i + 1, answered: isAnswered(run.answers[q.id]), current: i === run.at }))
}

export function unanswered(run: MockRun, questions: readonly QuizQuestion[]): QuizQuestion[] {
  return questions.filter(q => !isAnswered(run.answers[q.id]))
}

/* what Finish exam asks before it closes an exam with questions left */
export function unansweredLine(count: number): string {
  return `${plural(count, 'question')} ${count === 1 ? 'is' : 'are'} unanswered. An unanswered question is marked wrong.`
}

/* ---- marking ---- */

/* the course's reviews by question, which is how marking looks a key up */
export function byQuestion(reviews: readonly QuestionReview[]): ReadonlyMap<number, QuestionReview> {
  return new Map(reviews.map(review => [review.id, review]))
}

/* the written answers, which only the student can mark; a blank one is wrong without asking */
export function written(run: MockRun, questions: readonly QuizQuestion[]): QuizQuestion[] {
  return questions.filter(q => q.type === 'SHORT_ANSWER' && isAnswered(run.answers[q.id]))
}

export function unmarked(run: MockRun, questions: readonly QuizQuestion[]): QuizQuestion[] {
  return written(run, questions).filter(q => run.marks[q.id] === undefined)
}

/* The exam marked, as a finished quiz run, so the quiz's own score and per-lecture breakdown
   read it. Every question gets an answer: an unanswered one is wrong. Multiple choice is right
   when the pick is the key; a written answer is right when the student marked it so. */
export function markMock(
  run: MockRun,
  questions: readonly QuizQuestion[],
  reviews: ReadonlyMap<number, QuestionReview>,
): QuizRun {
  const answers: Record<number, QuizAnswer> = {}
  for (const q of questions) {
    const answer = run.answers[q.id] ?? { picked: null, text: '' }
    const text = answer.text.trim()
    const correct = q.type === 'MC'
      ? answer.picked !== null && reviews.get(q.id)?.correctIndex === answer.picked
      : text !== '' && run.marks[q.id] === true
    answers[q.id] = { picked: q.type === 'MC' ? answer.picked : null, text: q.type === 'MC' ? '' : text, correct }
  }
  return { order: questions.map(q => q.id), answers, finished: true }
}

export interface MockScore {
  right: number
  total: number
  /* a half rounds up, as the server's does */
  percent: number
}

export function score(marked: QuizRun, questions: readonly QuizQuestion[]): MockScore {
  const { right } = tally(marked, questions)
  const total = questions.length
  return { right, total, percent: total === 0 ? 0 : Math.round((100 * right) / total) }
}

/* each lecture's share right, weakest first: the quiz's breakdown over the marked exam */
export function breakdown(marked: QuizRun, questions: readonly QuizQuestion[]): LectureScore[] {
  return byLecture(marked, questions)
}

/* the result as the server takes it, answers in exam order. The server marks multiple choice
   itself, so only a written answer carries a mark, and a blank one carries none. A written
   answer is cut to what the server keeps: one over the limit would have the whole mock refused. */
export function toSave(run: MockRun, questions: readonly QuizQuestion[], marked: QuizRun): MockInput {
  return {
    startedAt: new Date(run.startedAt).toISOString(),
    finishedAt: new Date(run.finishedAt ?? run.startedAt).toISOString(),
    minutes: run.minutes,
    answers: questions.map(q => {
      const answer = marked.answers[q.id]
      const blank = q.type === 'SHORT_ANSWER' && answer.text === ''
      return {
        questionId: q.id,
        picked: answer.picked,
        text: answer.text === '' ? null : heldToLimit(answer.text),
        correct: q.type === 'SHORT_ANSWER' && !blank ? answer.correct : null,
      }
    }),
  }
}

/* ---- saving ---- */

/* Where a finished mock's result stands. sending: on its way. waiting: kept in this browser
   until the server can be reached. aside: the server kept failing on it, so the outbox set it
   aside, still kept in this browser. saved and refused are the server's answer. */
export type SaveState = 'sending' | 'waiting' | 'aside' | 'saved' | 'refused'

export function saveState(outcome: MockSaveOutcome | null, connection: Connection, stalled: boolean, aside = false): SaveState {
  if (outcome) return outcome.saved ? 'saved' : 'refused'
  if (aside) return 'aside'
  return connection === 'online' && !stalled ? 'sending' : 'waiting'
}

export function saveLine(state: SaveState, outcome: MockSaveOutcome | null): string {
  switch (state) {
    case 'saved': return 'Saved to your account.'
    case 'refused': return `Study OS could not save this mock exam. ${outcome && !outcome.saved ? outcome.reason : ''}`.trim()
    case 'sending': return 'Saving to your account…'
    case 'waiting': return 'Saved on this device. It will sync when Study OS can reach the server.'
    case 'aside': return 'Saved on this device. The server kept failing on it, so it has not synced.'
  }
}

/* ---- wording ---- */

/* "20 questions · 30 minutes" */
export function sittingLine(count: number, minutes: number): string {
  return `${plural(count, 'question')} · ${plural(minutes, 'minute')}`
}

/* "Question 3, answered", the name of a navigator button */
export function navLabel(row: NavRow): string {
  return `Question ${row.n}, ${row.answered ? 'answered' : 'not answered'}`
}
