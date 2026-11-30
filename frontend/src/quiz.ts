import type { QuestionReview, QuizQuestion, QuizAnswer, QuizRun } from './api'
import { lectureNames } from './lectures'
import { letter } from './letter'

export type { QuizAnswer, QuizRun }

/* a lecture as a quiz or a mock exam lists it: its name and how many questions it holds */
export interface QuizLecture {
  id: number
  name: string
  questions: number
}

/* the lectures a set of questions comes from, in the order the questions first reach each */
export function quizLectures(questions: readonly QuizQuestion[], courseName: string): QuizLecture[] {
  const names = lectureNames(questions, courseName)
  const lectures = new Map<number, QuizLecture>()
  for (const q of questions) {
    const name = (q.lecture && names.get(q.lecture)) || `Lecture ${q.lectureId}`
    const lecture = lectures.get(q.lectureId) ?? { id: q.lectureId, name, questions: 0 }
    lectures.set(q.lectureId, { ...lecture, questions: lecture.questions + 1 })
  }
  return [...lectures.values()]
}

/* the right answer in words: the keyed option with its letter, or the model answer */
export function keyText(question: QuizQuestion, review: QuestionReview): string {
  if (question.type === 'SHORT_ANSWER') return review.modelAnswer ?? 'No model answer.'
  const i = review.correctIndex
  return i != null && question.options[i] != null ? `${letter(i)}: ${question.options[i]}` : 'No answer key.'
}

export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/* The question ids a new quiz asks, in asking order. Everything in the chosen lectures,
   shuffled so the topics mix. A shorter quiz deals from every topic in turn, so ten
   questions cover ten topics before any topic gets a second question. */
export function buildQuiz(
  questions: readonly QuizQuestion[],
  lectureIds: ReadonlySet<number>,
  length: number | null,
  random: () => number = Math.random,
): number[] {
  const pool = questions.filter(q => lectureIds.has(q.lectureId))
  if (length === null || length >= pool.length) return shuffle(pool, random).map(q => q.id)

  const byTopic = new Map<number, QuizQuestion[]>()
  for (const q of shuffle(pool, random)) byTopic.set(q.conceptId, [...(byTopic.get(q.conceptId) ?? []), q])
  const topics = shuffle([...byTopic.values()], random)
  const picked: number[] = []
  for (let round = 0; picked.length < length; round++) {
    for (const topic of topics) {
      if (picked.length === length) break
      if (round < topic.length) picked.push(topic[round].id)
    }
  }
  return shuffle(picked, random)
}

/* the questions still on the run, in asking order: ones retired since it began drop out. A mock
   exam's run lists its questions the same way, so only the order is asked of it */
export function asked(run: { order: readonly number[] }, questions: ReadonlyMap<number, QuizQuestion>): QuizQuestion[] {
  return run.order.flatMap(id => questions.get(id) ?? [])
}

export interface Tally {
  right: number
  answered: number
}

export function tally(run: QuizRun, questions: readonly QuizQuestion[]): Tally {
  const answers = questions.flatMap(q => run.answers[q.id] ?? [])
  return { right: answers.filter(a => a.correct).length, answered: answers.length }
}

export interface LectureScore extends Tally {
  /* the lecture's file, which the page turns into its name; null for questions with no lecture */
  lecture: string | null
}

/* how each lecture went, weakest first, so the end of a quiz says what to study next */
export function byLecture(run: QuizRun, questions: readonly QuizQuestion[]): LectureScore[] {
  const scores = new Map<string | null, LectureScore>()
  for (const q of questions) {
    const answer = run.answers[q.id]
    if (!answer) continue
    const lecture = q.lecture ?? null
    const score = scores.get(lecture) ?? { lecture, right: 0, answered: 0 }
    score.answered++
    if (answer.correct) score.right++
    scores.set(lecture, score)
  }
  return [...scores.values()].sort((a, b) =>
    a.right / a.answered - b.right / b.answered || b.answered - a.answered
      || (a.lecture ?? '').localeCompare(b.lecture ?? ''))
}

/* one topic in the quiz, as the side panel lists it */
export interface TopicRow {
  conceptId: number
  topic: string
  lecture: string | null
  /* every slide its questions in this quiz cite, in slide order, joined with commas */
  pages: string | null
  /* its questions in this quiz, how many are answered, and how many of those were right */
  asked: number
  answered: number
  right: number
  /* the question on screen is one of its */
  current: boolean
}

/* The topics a quiz covers, in the order the quiz first reaches each, with how each is going.
   A topic is a concept: its questions are spread through the shuffle, so the panel gathers them. */
export function topicRows(run: QuizRun, quiz: readonly QuizQuestion[], onScreen: number | null): TopicRow[] {
  const rows = new Map<number, TopicRow>()
  const slides = new Map<number, Set<number>>()
  for (const q of quiz) {
    const row = rows.get(q.conceptId) ?? {
      conceptId: q.conceptId, topic: q.topic ?? 'Untitled topic', lecture: q.lecture,
      pages: null, asked: 0, answered: 0, right: 0, current: false,
    }
    const answer = run.answers[q.id]
    rows.set(q.conceptId, {
      ...row,
      asked: row.asked + 1,
      answered: row.answered + (answer ? 1 : 0),
      right: row.right + (answer?.correct ? 1 : 0),
      current: row.current || q.id === onScreen,
    })
    const cited = slides.get(q.conceptId) ?? new Set<number>()
    for (const page of (q.sourcePages ?? '').split(',')) {
      if (/^\s*\d+\s*$/.test(page)) cited.add(Number(page))
    }
    slides.set(q.conceptId, cited)
  }
  return [...rows.values()].map(row => {
    const cited = [...(slides.get(row.conceptId) ?? [])].sort((a, b) => a - b)
    return { ...row, pages: cited.length > 0 ? cited.join(',') : null }
  })
}

const key = (courseId: number) => `studyos.quiz.${courseId}`

function isRun(value: unknown): value is QuizRun {
  if (typeof value !== 'object' || value === null) return false
  const run = value as Partial<QuizRun>
  return Array.isArray(run.order) && run.order.every(Number.isInteger)
    && typeof run.answers === 'object' && run.answers !== null && typeof run.finished === 'boolean'
}

/* Leftover from when the run lived only in this browser. Read once to migrate onto the
   account, then clear so the next visit trusts the server. Storage can throw or hold
   something else under the key; either way there is no leftover to migrate. */
export function takeLocalRun(courseId: number): QuizRun | null {
  try {
    const raw = localStorage.getItem(key(courseId))
    localStorage.removeItem(key(courseId))
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return isRun(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function clearLocalRun(courseId: number) {
  try {
    localStorage.removeItem(key(courseId))
  } catch {
    // nothing to clear
  }
}
