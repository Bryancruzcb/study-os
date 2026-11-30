import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Link, useOutletContext, useSearchParams } from 'react-router-dom'
import { api, type Exam, type MockExam, type MockSaveOutcome, type QuestionReview, type QuizQuestion } from '../api'
import { getUser, onAuthChange } from '../auth'
import { NOT_SAVED, messageOf } from '../errors'
import { lectureNames, lectureOf, type LectureFor } from '../lectures'
import {
  byQuestion, caughtUp, chosenExam, CLOCK_TICK_MS, deadlineOf, drawMock, examPool, finishedRun, markMock, movedTo,
  newRun, said, saveLine, saveState, timeLeft, toSave, unanswered, unmarked, withAnswer, withMark, type MockRun,
} from '../mock'
import { clearRun, loadRun, saveRun } from '../mockRun'
import { useConnection } from '../offline/connection'
import { useFresh } from '../offline/fresh'
import { mockWrite, readKeys } from '../offline/keys'
import { outbox as waitingWrites, useOutbox } from '../offline/outbox'
import { asked } from '../quiz'
import { forExam, type ReadinessState } from '../readiness'
import type { CourseContext } from '../shell/CourseLayout'
import Loading, { SkBlock, SkLine } from '../shell/Loading'
import { MockMarking, MockResult, MockSetup, MockSitting } from './MockViews'

/* Where a finished mock's result is on its way to the account. none: not handed over yet.
   failed: this browser could not keep it. kept: it is in the outbox, and outcome is the server's
   answer once there is one. */
type Handover =
  | { step: 'none' }
  | { step: 'failed'; reason: string }
  | { step: 'kept'; outcome: MockSaveOutcome | null }

const NOT_HANDED: Handover = { step: 'none' }

/* Mock exam mode: a timed sitting on what one exam covers. One question at a time with no
   feedback, a countdown that runs from a stored deadline, and a numbered navigator. At the end
   the student marks the written answers against the model answers, and the result goes to the
   account through the outbox, so the whole sitting works with no connection once the course's
   questions and reviews have been loaded once. A mock records no study attempt and moves no
   review date; it feeds the exam's readiness. */
export default function MockPage() {
  const { course } = useOutletContext<CourseContext>()
  const [questions, setQuestions] = useState<QuizQuestion[] | null>(null)
  const [exams, setExams] = useState<Exam[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    const failed = (e: unknown) => { if (current) setError(messageOf(e)) }
    api.quiz(course.id).then(list => { if (current) setQuestions(list) }, failed)
    api.exams(course.id).then(list => { if (current) setExams(list) }, failed)
    return () => { current = false }
  }, [course.id])
  // Either list may be this device's saved copy, with the server's still on its way. The fresher
  // one is taken when it lands, as a reload would take it: a question that has left the bank
  // leaves the exam too, which the server would refuse the whole result over
  useFresh(readKeys.quiz(course.id), setQuestions)
  useFresh(readKeys.exams(course.id), setExams)

  if (error) return <div className="quiz"><p className="alert" role="alert">{error}</p></div>
  if (!questions || !exams) {
    return (
      <div className="quiz">
        <Loading what="the mock exam">
          <div className="sk-stack">
            <SkLine w="mid" tall />
            <SkLine w="long" />
            <SkBlock h="lg" />
          </div>
        </Loading>
      </div>
    )
  }
  return <MockDesk courseId={course.id} courseName={course.name} questions={questions} exams={exams} />
}

/* the page once the course's questions and exams are in */
function MockDesk({ courseId, courseName, questions, exams }: {
  courseId: number
  courseName: string
  questions: QuizQuestion[]
  exams: Exam[]
}) {
  const user = useSyncExternalStore(onAuthChange, getUser)
  const [params, setParams] = useSearchParams()
  const asks = params.get('exam')
  // A sitting kept in this browser is picked up, with the clock where it would be by now: the
  // exam the address names first, then any other exam ahead that has one.
  const [run, setRun] = useState<MockRun | null>(() => {
    const ahead = exams.filter(exam => exam.status !== 'past')
    const exam = chosenExam(exams, asks, ahead.filter(e => loadRun(user, e.id) !== null).map(e => e.id))
    const kept = exam && loadRun(user, exam.id)
    return kept ? caughtUp(kept, Date.now()) : null
  })
  // the answer keys, held in memory only: nothing on the page shows one before the exam is over
  const [reviews, setReviews] = useState<ReadonlyMap<number, QuestionReview> | null>(null)
  const [keysError, setKeysError] = useState<string | null>(null)
  const [keysAsked, setKeysAsked] = useState(0)
  // the exam's earlier mocks, which pre-fill the setup, tagged with the exam they belong to
  const [mocks, setMocks] = useState<{ examId: number; list: MockExam[] } | null>(null)
  // The mock just sat on this page, which is the exam's last mock whatever the list above says:
  // that list was read before it, and the next read may land late or, with no connection, never
  const [sat, setSat] = useState<{ examId: number; total: number; minutes: number } | null>(null)
  // the course's readiness as it stood before this mock, for "up from 68%"
  const [before, setBefore] = useState<ReadinessState>('loading')
  // bumped by New mock exam, so the figures above are read again
  const [round, setRound] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  // Finish exam was pressed with questions unanswered, and is waiting for a yes or a no
  const [asking, setAsking] = useState(false)
  const [handover, setHandover] = useState<Handover>(NOT_HANDED)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const starting = useRef(false)
  // the id of the mock already handed to the outbox, so a re-render never hands it over twice
  const sent = useRef<string | null>(null)

  const byId = useMemo(() => new Map(questions.map(q => [q.id, q])), [questions])
  const names = useMemo(() => lectureNames(questions, courseName), [questions, courseName])
  const lectureFor: LectureFor = row => lectureOf(row, names, courseName)
  const quiz = useMemo(() => (run ? asked(run, byId) : []), [run, byId])
  // a run whose questions have all left the bank is no exam at all, so the setup shows again
  const active = run !== null && quiz.length > 0 ? run : null
  // while a mock is open the page is its exam's; otherwise the address picks, then the nearest
  const exam = (active && exams.find(e => e.id === active.examId)) || chosenExam(exams, asks)
  const examId = exam?.id ?? null
  const toMark = active && active.finishedAt !== null ? unmarked(active, quiz) : []
  const phase = !active ? 'setup' : active.finishedAt === null ? 'sitting' : toMark.length > 0 ? 'marking' : 'result'
  const sitting = phase === 'sitting'
  const at = active ? Math.min(active.at, quiz.length - 1) : 0

  const connection = useConnection()
  const outbox = useOutbox()

  // the run follows every change into storage, and leaves it once the outbox holds the result
  useEffect(() => {
    if (run === null) return
    if (handover.step === 'kept') clearRun(user, run.examId)
    else saveRun(user, run)
  }, [run, handover.step, user])

  // One interval while the exam is being sat. Each tick reads the time, and a run whose deadline
  // has passed is closed there and then, so the exam finishes by itself at zero.
  useEffect(() => {
    if (!sitting) return
    const timer = setInterval(() => {
      const tick = Date.now()
      setNow(tick)
      setRun(current => current && caughtUp(current, tick))
    }, CLOCK_TICK_MS)
    return () => clearInterval(timer)
  }, [sitting])

  // a sitting picked up after a reload needs the keys again; they come from the saved copy
  const needKeys = run !== null && reviews === null
  useEffect(() => {
    if (!needKeys) return
    let current = true
    api.reviews(courseId)
      .then(list => { if (current) setReviews(byQuestion(list)) })
      .catch(e => { if (current) setKeysError(messageOf(e)) })
    return () => { current = false }
  }, [needKeys, courseId, keysAsked])

  useEffect(() => {
    if (examId === null) return
    let current = true
    api.mocks(examId)
      .then(list => { if (current) setMocks({ examId, list }) })
      // without them the setup opens on its own defaults
      .catch(() => { if (current) setMocks({ examId, list: [] }) })
    return () => { current = false }
  }, [examId, round])

  useEffect(() => {
    let current = true
    api.readiness(courseId)
      .then(list => { if (current) setBefore(list) })
      .catch(() => { if (current) setBefore('failed') })
    return () => { current = false }
  }, [courseId, round])

  // Once every written answer is marked the result is handed to the outbox, whichever way the
  // exam ended: the button, the clock, or a deadline that passed while the tab was shut.
  useEffect(() => {
    if (phase !== 'result' || !active || !reviews || handover.step !== 'none' || sent.current === active.id) return
    const id = active.id
    sent.current = id
    api.saveMock(courseId, active.examId, id, toSave(active, quiz, markMock(active, quiz, reviews)))
      .then(saving => {
        setHandover({ step: 'kept', outcome: null })
        // New mock exam may have started another by the time the server answers for this one
        void saving.settled.then(outcome => { if (sent.current === id) setHandover({ step: 'kept', outcome }) })
      })
      .catch(e => setHandover({ step: 'failed', reason: messageOf(e) }))
  }, [phase, active, reviews, quiz, handover.step, courseId])

  // The caret follows the exam: to the new question's prompt after a move, to the marking and to
  // the result when the exam gets there, also when the clock is what got it there. Not on the
  // first render, which would take the caret from wherever the page was opened.
  const landing = useRef<HTMLElement | null>(null)
  const takeLanding = useCallback((el: HTMLElement | null) => { landing.current = el }, [])
  const place = `${phase}:${sitting ? at : ''}:${toMark[0]?.id ?? ''}:${!sitting && phase !== 'setup' && reviews !== null}`
  const placed = useRef(place)
  useLayoutEffect(() => {
    if (placed.current === place) return
    placed.current = place
    const el = landing.current
    if (!el) return
    const had = document.activeElement === el
    el.focus()
    // focus() scrolls only when the caret moves. The prompt is one element for every question, so
    // a move made with the caret already on it (Enter on a phone) is brought into view here
    if (had) el.scrollIntoView?.({ block: 'nearest' })
  }, [place])

  function start(count: number, minutes: number) {
    if (starting.current || !exam) return
    starting.current = true
    setBusy(true)
    setError(null)
    // the keys are fetched before the clock starts, so an exam never begins that cannot be marked
    api.reviews(courseId)
      .then(list => {
        const keys = byQuestion(list)
        // The questions and their keys can have been saved at different times. A question whose
        // key is not in hand could not be marked, so the exam does not ask it
        const order = drawMock(questions.filter(q => keys.has(q.id)), exam.lectureIds, count)
        if (order.length === 0) throw new Error(NOT_SAVED)
        const begun = Date.now()
        sent.current = null
        setReviews(keys)
        setKeysError(null)
        setHandover(NOT_HANDED)
        setAsking(false)
        setNow(begun)
        setRun(newRun(crypto.randomUUID(), exam.id, order, minutes, begun))
      })
      .catch(e => setError(messageOf(e)))
      .finally(() => {
        starting.current = false
        setBusy(false)
      })
  }

  // every change to a sitting goes through here, and none lands once the answers are closed
  function change(next: (open: MockRun) => MockRun) {
    setRun(current => (current && current.finishedAt === null ? next(current) : current))
  }

  function finish(sure: boolean) {
    if (!active) return
    if (!sure && unanswered(active, quiz).length > 0) {
      setAsking(true)
      return
    }
    setAsking(false)
    const ended = Date.now()
    change(open => finishedRun(open, ended))
  }

  function pickExam(id: number) {
    setParams({ exam: String(id) }, { replace: true })
    // an exam that already has a sitting in this browser opens on it, with the clock where it
    // stands now: nothing has read the time while the setup was on screen
    const kept = loadRun(user, id)
    if (kept) {
      const opened = Date.now()
      setHandover(NOT_HANDED)
      setNow(opened)
      setRun(caughtUp(kept, opened))
    }
  }

  function again() {
    if (active) setSat({ examId: active.examId, total: quiz.length, minutes: active.minutes })
    sent.current = null
    setRun(null)
    setHandover(NOT_HANDED)
    setAsking(false)
    setRound(r => r + 1)
  }

  function retrySave() {
    sent.current = null
    setHandover(NOT_HANDED)
  }

  if (!exam) return <NoExam passed={exams.length > 0} />

  const pool = examPool(questions, exam.lectureIds)
  const last = sat?.examId === exam.id ? sat : mocks?.examId === exam.id ? mocks.list[0] ?? null : undefined
  const keys = keysError
    ? (
      <div className="alert" role="alert">
        <p>{keysError}</p>
        <button type="button" className="btn btn--ghost btn--micro"
          onClick={() => { setKeysError(null); setKeysAsked(n => n + 1) }}>Try again</button>
      </div>
    )
    : <Loading what="the answers" />
  const outcome = handover.step === 'kept' ? handover.outcome : null
  // the outbox set this mock's result aside after the server kept failing on it
  const aside = active !== null && outbox.parked.some(write => mockWrite.parse(write.replaceKey)?.mockId === active.id)
  const saving = saveState(outcome, connection, outbox.stalled, aside)

  return (
    <div className={sitting ? 'quiz quiz--desk' : 'quiz'}>
      {error && <p className="alert" role="alert">{error}</p>}
      {/* one region for the whole exam, kept through every screen, so what it says last (that the
          time ran out) is read out even though the caret has moved on to the marking */}
      <p className="mock-said visually-hidden" role="status">{said(active, timeLeft(active ? deadlineOf(active) : 0, now))}</p>

      {phase === 'setup' && (
        <MockSetup exam={exam} ahead={exams.filter(e => e.status !== 'past')} pool={pool} courseName={courseName}
          last={last} round={round} busy={busy} landing={takeLanding} onPick={pickExam} onStart={start} />
      )}

      {phase === 'sitting' && active && (
        <MockSitting exam={exam} run={active} quiz={quiz} at={at} left={timeLeft(deadlineOf(active), now)}
          asking={asking} landing={takeLanding}
          onAnswer={(q, answer) => {
            // an answer that leaves nothing blank answers Finish exam's question too
            if (unanswered(withAnswer(active, q.id, answer), quiz).length === 0) setAsking(false)
            change(open => withAnswer(open, q.id, answer))
          }}
          onGo={index => change(open => movedTo(open, index))}
          onFinish={() => finish(false)} onFinishAnyway={() => finish(true)} onKeepGoing={() => setAsking(false)} />
      )}

      {phase === 'marking' && active && (reviews ? (
        <MockMarking run={active} quiz={quiz} question={toMark[0]} review={reviews.get(toMark[0].id)} landing={takeLanding}
          onMark={(q, correct) => setRun(current => current && withMark(current, q.id, correct))} />
      ) : keys)}

      {phase === 'result' && active && (reviews ? (
        <MockResult exam={exam} run={active} quiz={quiz} reviews={reviews} lectureFor={lectureFor}
          status={handover.step === 'failed'
            ? { state: 'refused', line: `Study OS could not keep this mock exam. ${handover.reason}`, retry: retrySave }
            : { state: saving, line: saveLine(saving, outcome), retry: saving === 'aside' ? () => { void waitingWrites.retryParked() } : undefined }}
          after={outcome?.saved && outcome.readiness ? forExam(outcome.readiness, exam.id) : null}
          before={forExam(before, exam.id)} landing={takeLanding} onAgain={again} />
      ) : keys)}
    </div>
  )
}

/* a mock exam is timed against an exam, so with none ahead there is nothing to sit */
function NoExam({ passed }: { passed: boolean }) {
  return (
    <div className="quiz">
      <section className="dash-card quiz-setup" aria-labelledby="mock-title">
        <h2 id="mock-title" className="dash-title">Mock exam</h2>
        <p className="empty">
          {passed ? 'Every exam in this course has passed.' : 'This course has no exam yet.'}
          {' '}Add one on the dashboard, and a mock exam asks what it covers against the clock.
        </p>
        <Link className="btn btn--ghost" to="../dashboard">Add an exam</Link>
      </section>
    </div>
  )
}
