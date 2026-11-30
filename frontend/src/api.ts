import { announceFresh } from './offline/fresh'
import { mockWrite, readKeys } from './offline/keys'
import { outbox, type QueuedWrite } from './offline/outbox'
import { dropCopy, read, saveCopy } from './offline/saved'
import { AUTH_CHECK_TIMEOUT_MS, GRADE_TIMEOUT_MS } from './offline/timing'
import { failure, readJson, request, requireOnline } from './offline/transport'
import { ApiFailure } from './errors'

export interface Course { id: number; name: string; term: string }
export interface CourseOverview {
  id: number
  name: string
  term: string
  concepts: number
  questions: number
  dueToday: number
  // off the home grid and out of the due totals, listed under Archived instead
  archived: boolean
}
export interface Question {
  id: number
  type: 'MC' | 'SHORT_ANSWER'
  prompt: string
  optionsJson: string | null
  correctIndex: number | null
  sourcePages: string | null
  status: 'ACTIVE' | 'RETIRED'
  labelAnswerable: boolean | null
  labelCorrectAnswer: boolean | null
  labelUnambiguous: boolean | null
}
export interface ConceptWithQuestions {
  id: number
  name: string
  summary: string
  sourcePages: string | null
  // the lecture file the concept was drawn from, and that lecture's subject when extraction named it
  lecture: string | null
  lectureTitle?: string | null
  questions: Question[]
}
export interface Material {
  id: number
  filename: string
  status: 'PENDING' | 'INGESTED' | 'FAILED'
  errorMessage: string | null
}
/* the lecture id is null only for a question whose concept lost its lecture; it opens the cited slide.
   lectureTitle is the lecture's subject, null for a lecture ingested before titles existed. */
export interface StudyQuestion { id: number; conceptId: number; topic: string | null; lecture: string | null; lectureTitle?: string | null; lectureId: number | null; type: 'MC' | 'SHORT_ANSWER'; prompt: string; options: string[]; sourcePages: string | null }
/* a question in the quiz, with the id of the lecture it came from, which the quiz narrows by */
export interface QuizQuestion extends StudyQuestion { lectureId: number }
export interface QuizAnswer {
  picked: number | null
  text: string
  correct: boolean
}
/* A quiz as the page keeps it between visits. Persisted per course on the server. */
export interface QuizRun {
  order: number[]
  answers: Record<number, QuizAnswer>
  finished: boolean
}
/* What the quiz reveals once a question is answered: the key, and why each answer is right or
   wrong according to the slides. optionExplanations runs in option order and is empty for a short
   answer; explanation and diagram (Mermaid source) are null on a question nobody has explained yet. */
export interface QuestionReview {
  id: number
  correctIndex: number | null
  modelAnswer: string | null
  rubric: string | null
  explanation: string | null
  optionExplanations: string[]
  diagram: string | null
}
export interface Attempt { id: number; verdict: 'CORRECT' | 'INCORRECT' | 'PENDING'; score: number | null; feedback: string | null }
export interface AnsweredAttempt extends Attempt { answerKey: string | null }
export interface ConceptStats { conceptId: number; name: string; lecture: string | null; lectureTitle?: string | null; sourcePages: string | null; streak: number; attempts: number; correct: number; dueDate: string; neverAttempted: boolean }
export interface Dashboard { dueToday: number; concepts: ConceptStats[] }
/* a lecture the course has ingested, for picking what an exam covers: its subject when extraction
   named it, and its concepts' names in order, which name it when neither title nor filename can */
export interface Lecture { id: number; filename: string; lectureTitle: string | null; concepts: number; topics: string[] }
/* where an exam's plan stands today, worked out again by the server every day */
export interface ExamPlan { daysLeft: number; reviewDays: number; lastNewDay: string; topics: number; topicsLeft: number; newToday: number; reviewsToday: number }
export interface Exam { id: number; name: string; date: string; lectureIds: number[]; status: 'upcoming' | 'today' | 'past'; plan: ExamPlan | null }
export interface ExamInput { name: string; date: string; lectureIds: number[] }
/* a topic an exam's readiness lists to work on: weak when its last answer was wrong, shaky after
   one right answer. attempts and correct count study answers and mock exam answers together */
export interface WeakTopic { conceptId: number; name: string; lectureId: number; lecture: string; lectureTitle: string | null; sourcePages: string | null; standing: 'WEAK' | 'SHAKY'; attempts: number; correct: number }
export interface LastMock { id: string; finishedAt: string; correct: number; total: number; percent: number }
/* How ready the student is for one exam that is today or later. topics is the sum of the four
   standings, and percent counts a secure topic whole and a shaky one as half. */
export interface Readiness {
  examId: number
  percent: number
  topics: number
  secure: number
  shaky: number
  weak: number
  notStarted: number
  /* at most five, weakest first */
  weakest: WeakTopic[]
  mocks: number
  lastMock: LastMock | null
}
/* one answer of a mock exam as it is saved: the option picked or the text written, and for a
   written answer the student's own mark. The server marks multiple choice itself. */
export interface MockAnswerInput { questionId: number; picked: number | null; text: string | null; correct: boolean | null }
/* a finished mock exam, answers in exam order; the times are ISO instants */
export interface MockInput { startedAt: string; finishedAt: string; minutes: number; answers: MockAnswerInput[] }
/* a mock exam as the server keeps it; minutes is the time limit, not the time used */
export interface MockExam { id: string; examId: number; startedAt: string; finishedAt: string; minutes: number; total: number; correct: number; percent: number }
/* How saving a mock exam ended. saved: the server has it, with the exam's readiness read again
   afterwards (null when that read failed). Not saved: the server refused it, and why. */
export type MockSaveOutcome =
  | { saved: true; mock: MockExam | null; readiness: Readiness[] | null }
  | { saved: false; reason: string }
/* a mock exam that is kept in this browser; `settled` resolves when the server has answered for
   it, which is at once online and after the connection returns offline. It never rejects. */
export interface MockSaving { settled: Promise<MockSaveOutcome> }

/* A read asks the server and waits READ_TIMEOUT_MS at most. */
async function get<T>(url: string, timeoutMs?: number | null): Promise<T> {
  const res = await request(url, {}, timeoutMs)
  if (!res.ok) throw await failure(res, url)
  return readJson<T>(res, url)
}

/* A read whose answer is saved for the signed-in account (offline/reads.ts has the policy): shown
   from the saved copy when the network is slow or gone, and announced under its address when a
   fresher answer lands. To save another read, give its address a name in offline/keys.ts and
   fetch it through here. */
function cached<T>(url: string): Promise<T> {
  return read<T>(url, () => get<T>(url))
}

/* A change the server has to take now. It is turned down before it is sent while the app is not
   online, because sending it twice is not safe and nothing replays it; a change that can wait
   goes through the outbox instead (offline/outbox.ts). `timeoutMs` null waits as long as it takes. */
async function write(url: string, init: RequestInit, timeoutMs?: number | null): Promise<Response> {
  requireOnline()
  const res = await request(url, init, timeoutMs)
  if (!res.ok) throw await failure(res, url)
  return res
}

const json = (method: 'POST' | 'PUT', body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

async function account(url: string, body: unknown): Promise<string> {
  const res = await write(url, json('POST', body))
  return (await readJson<{ username: string }>(res, url)).username
}

async function post<T = unknown>(url: string, body: unknown, timeoutMs?: number | null): Promise<T> {
  return readJson<T>(await write(url, json('POST', body), timeoutMs), url)
}

async function put<T = unknown>(url: string, body: unknown): Promise<T> {
  return readJson<T>(await write(url, json('PUT', body)), url)
}

/* a PUT that answers 204 with no body */
async function putEmpty(url: string, body: unknown): Promise<void> {
  await write(url, json('PUT', body))
}

/* a delete answers 204 with no body, so there is nothing to read */
async function remove(url: string): Promise<void> {
  await write(url, { method: 'DELETE' })
}

/* an upload is as slow as the file is big, so it has no timeout */
async function uploadFile<T = unknown>(url: string, file: File): Promise<T> {
  const form = new FormData()
  form.append('file', file)
  return readJson<T>(await write(url, { method: 'POST', body: form }, null), url)
}

/* The quiz run is the one write that waits today. It is a PUT of the whole run, so sending it
   twice is harmless and the newest queued copy replaces an older one. Ending a run is the DELETE
   of the same row and waits in the same place, so the two always reach the server in order. A
   later write registers itself the same way: a kind here, then outbox.enqueue where it is made. */
const QUIZ_PROGRESS = 'quiz-progress'
outbox.register(QUIZ_PROGRESS, {
  what: 'your quiz progress',
  answers: queued => (queued.method === 'PUT' ? Object.keys((queued.body as QuizRun).answers).length : 0),
  // the run the page saved was refused, so it must not come back as the saved copy
  onDropped: queued => { void dropCopy(queued.path) },
})

/* the page's copy first, so the next read of the run is this one and not the server's older
   one, then the outbox */
async function queueQuizProgress(courseId: number, run: QuizRun | null): Promise<void> {
  const url = readKeys.quizProgress(courseId)
  await saveCopy(url, run)
  await outbox.enqueue({ kind: QUIZ_PROGRESS, method: run ? 'PUT' : 'DELETE', path: url, body: run, replaceKey: url })
}

/* A mock exam result waits the same way. It is a PUT under an id the browser chose, so sending it
   twice saves it once. A page that is still open when the server answers hears how it ended. */
const MOCK_RESULT = 'mock-result'
const settling = new Map<string, (outcome: MockSaveOutcome) => void>()

function settle(queued: QueuedWrite, outcome: MockSaveOutcome): void {
  const mockId = mockWrite.parse(queued.replaceKey)?.mockId
  if (mockId === undefined) return
  settling.get(mockId)?.(outcome)
  settling.delete(mockId)
}

/* asks the server again for a saved read, keeps the answer and tells the pages showing it; null
   when the server could not be asked, which leaves the saved copy as it was */
async function readAgain<T>(url: string): Promise<T | null> {
  try {
    const value = await get<T>(url)
    await saveCopy(url, value)
    announceFresh(url, value)
    return value
  } catch (cause) {
    console.debug(`could not read ${url} again`, cause)
    return null
  }
}

/* a saved mock moves the exam's readiness and its list of mocks, so both are read again */
async function mockSent(queued: QueuedWrite, mock: MockExam | null): Promise<void> {
  const where = mockWrite.parse(queued.replaceKey)
  if (where === null) return
  const [readiness] = await Promise.all([
    readAgain<Readiness[]>(readKeys.readiness(where.courseId)),
    readAgain<MockExam[]>(readKeys.mocks(where.examId)),
  ])
  settle(queued, { saved: true, mock, readiness })
}

outbox.register(MOCK_RESULT, {
  what: 'a mock exam',
  answers: queued => (queued.body as MockInput).answers.length,
  onSent: (queued, body) => { void mockSent(queued, body as MockExam | null) },
  onDropped: (queued, sentence) => settle(queued, { saved: false, reason: sentence }),
})

export const api = {
  auth: {
    config: () => get<{ inviteRequired: boolean }>('/api/auth/config'),
    /* who this session belongs to, or null when nobody is signed in. Only a 401 is null: no
       answer, a timeout or a server error throws, and the gate keeps a remembered account open */
    me: async (): Promise<string | null> => {
      const res = await request('/api/auth/me', {}, AUTH_CHECK_TIMEOUT_MS)
      if (res.status === 401) return null
      if (!res.ok) throw await failure(res, '/api/auth/me')
      return (await readJson<{ username: string }>(res, '/api/auth/me')).username
    },
    login: (username: string, password: string) => account('/api/auth/login', { username, password }),
    signup: (username: string, password: string, inviteCode: string) =>
      account('/api/auth/signup', { username, password, inviteCode }),
    /* starts a reset: returns the one-time token the set-new-password step sends back */
    forgotPassword: async (username: string, inviteCode: string): Promise<string> => {
      const res = await write('/api/auth/forgot-password', json('POST', { username, inviteCode }))
      return (await readJson<{ resetToken: string }>(res, '/api/auth/forgot-password')).resetToken
    },
    resetPassword: (token: string, password: string) =>
      account('/api/auth/reset-password', { token, password }),
    /* always sent, even when the app thinks it is offline: a sign-out that never reaches the
       server leaves the session alive there, so it gets every chance to */
    logout: async (): Promise<void> => {
      const res = await request('/api/auth/logout', { method: 'POST' })
      if (!res.ok) throw await failure(res, '/api/auth/logout')
    },
  },
  overview: () => cached<CourseOverview[]>(readKeys.overview()),
  createCourse: (name: string, term: string) => post<Course>('/api/courses', { name, term }),
  setArchived: (courseId: number, archived: boolean) => putEmpty(`/api/courses/${courseId}/archived`, { archived }),
  /* a new name and term; the server trims both and turns down a blank one */
  updateCourse: (courseId: number, name: string, term: string) => putEmpty(`/api/courses/${courseId}`, { name, term }),
  /* the course and everything in it: lectures, questions, attempts, exams, the saved quiz */
  deleteCourse: (courseId: number) => remove(`/api/courses/${courseId}`),
  bank: (courseId: number) => cached<ConceptWithQuestions[]>(readKeys.bank(courseId)),
  /* more questions for selected concepts, written from those lectures' slides only */
  generateMore: (courseId: number, body: { conceptIds: number[]; count: number; types: 'MC' | 'SHORT_ANSWER' | 'BOTH' }) =>
    post<Question[]>(`/api/courses/${courseId}/bank/generate`, body, null),
  upload: (courseId: number, file: File) => uploadFile<Material>(`/api/courses/${courseId}/materials`, file),
  material: (id: number) => get<Material>(`/api/materials/${id}`),
  retire: (questionId: number) => post(`/api/questions/${questionId}/retire`, {}),
  restore: (questionId: number) => post(`/api/questions/${questionId}/restore`, {}),
  next: async (courseId: number): Promise<StudyQuestion | null> => {
    const res = await request(`/api/study/next?courseId=${courseId}`)
    if (res.status === 204) return null
    if (!res.ok) throw await failure(res, '/api/study/next')
    return readJson<StudyQuestion>(res, '/api/study/next')
  },
  answer: (body: { questionId: number; answerIndex?: number; answerText?: string }) =>
    post<AnsweredAttempt>('/api/study/answer', body, GRADE_TIMEOUT_MS),
  override: (attemptId: number) => post<Attempt>(`/api/study/attempts/${attemptId}/override`, {}),
  selfGrade: (attemptId: number, correct: boolean) => post<Attempt>(`/api/study/attempts/${attemptId}/self-grade`, { correct }),
  quiz: (courseId: number) => cached<QuizQuestion[]>(readKeys.quiz(courseId)),
  /* the saved quiz run for this course, or null when none has been started yet. A run still
     waiting in the outbox is newer than anything the server holds, so it is the answer */
  quizProgress: async (courseId: number): Promise<QuizRun | null> => {
    const url = readKeys.quizProgress(courseId)
    const waiting = await outbox.waiting(url)
    if (waiting) return waiting.body as QuizRun | null
    return read<QuizRun | null>(url, async () => {
      const res = await request(url)
      if (res.status === 204) return null
      if (!res.ok) throw await failure(res, url)
      return readJson<QuizRun>(res, url)
    })
  },
  /* both resolve once the change is safe in this browser; the outbox sends it, now when the
     server can be reached and later when it cannot */
  saveQuizProgress: async (courseId: number, run: QuizRun): Promise<QuizRun> => {
    await queueQuizProgress(courseId, run)
    return run
  },
  clearQuizProgress: (courseId: number) => queueQuizProgress(courseId, null),
  review: (questionId: number) => get<QuestionReview>(`/api/questions/${questionId}/review`),
  /* every question's review in one answer, saved so a mock exam can be marked with no connection */
  reviews: (courseId: number) => cached<QuestionReview[]>(readKeys.reviews(courseId)),
  /* one entry per exam that is today or later, nearest first; empty with no exam ahead */
  readiness: (courseId: number) => cached<Readiness[]>(readKeys.readiness(courseId)),
  mocks: (examId: number) => cached<MockExam[]>(readKeys.mocks(examId)),
  /* Resolves once the result is safe in this browser; the outbox sends it, now when the server
     can be reached and later when it cannot. mockId is a UUID the page chose when the exam
     started, so the same result sent twice is saved once. */
  saveMock: async (courseId: number, examId: number, mockId: string, body: MockInput): Promise<MockSaving> => {
    const settled = new Promise<MockSaveOutcome>(resolve => { settling.set(mockId, resolve) })
    try {
      await outbox.enqueue({
        kind: MOCK_RESULT, method: 'PUT', path: `${readKeys.mocks(examId)}/${mockId}`, body,
        replaceKey: mockWrite.key(courseId, examId, mockId),
      })
    } catch (e) {
      settling.delete(mockId)
      throw e
    }
    return { settled }
  },
  dashboard: (courseId: number) => cached<Dashboard>(readKeys.dashboard(courseId)),
  lectures: (courseId: number) => cached<Lecture[]>(readKeys.lectures(courseId)),
  exams: (courseId: number) => cached<Exam[]>(readKeys.exams(courseId)),
  createExam: (courseId: number, body: ExamInput) => post<Exam>(`/api/courses/${courseId}/exams`, body),
  updateExam: (examId: number, body: ExamInput) => put<Exam>(`/api/exams/${examId}`, body),
  deleteExam: (examId: number) => remove(`/api/exams/${examId}`),
  deleteLecture: (materialId: number) => remove(`/api/materials/${materialId}`),
  /* two to fifty photos as one lecture, page N from the Nth photo; the name becomes the
     lecture's filename with .pdf added, and an existing lecture of that name is replaced */
  uploadPhotos: (courseId: number, name: string, photos: readonly File[]) => uploadPhotoSet(courseId, name, photos),
}

/* The server's 400 for this endpoint carries no reason, so the queue checks the count and the
   name before it sends (photos.ts); a 413 is the one refusal it cannot rule out ahead of time. */
async function uploadPhotoSet(courseId: number, name: string, photos: readonly File[]): Promise<Material> {
  const url = `/api/courses/${courseId}/materials/combined`
  const form = new FormData()
  form.append('name', name)
  for (const photo of photos) form.append('files', photo, photo.name)
  // as with one file, no timeout: fifty photos take as long as they take
  requireOnline()
  const res = await request(url, { method: 'POST', body: form }, null)
  if (res.status === 413) throw new ApiFailure('refused', 'The photos are too big to send together. Send them as two smaller sets.', 413)
  if (!res.ok) throw await failure(res, url)
  return readJson<Material>(res, url)
}
