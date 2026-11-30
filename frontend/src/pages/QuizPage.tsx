import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { api, type Exam, type QuestionReview, type QuizQuestion } from '../api'
import { ANSWER_NOT_SAVED, cannotReach, messageOf } from '../errors'
import Icon from '../icons'
import { lectureNames, lectureOf, type LectureFor } from '../lectures'
import { letter } from '../letter'
import { getConnection, useConnection } from '../offline/connection'
import { useFresh } from '../offline/fresh'
import { readKeys } from '../offline/keys'
import { leadExam } from '../plan'
import { plural } from '../plural'
import { asked, buildQuiz, byLecture, clearLocalRun, keyText, quizLectures, shuffle, takeLocalRun, tally, topicRows, type QuizAnswer, type QuizRun } from '../quiz'
import type { CourseContext } from '../shell/CourseLayout'
import Loading, { SkBlock, SkLine } from '../shell/Loading'
import { citation, slideHref } from '../source'
import { ANSWER_MAX_CHARS } from '../study'
import { McReview, Why } from './AnswerReview'
import { Rail, RailTopics } from './QuizRail'
import { LectureScores, MissedQuestions } from './QuizResults'
import { useSavedReviews } from './savedReviews'

// the shorter quizzes on offer, each shown only when the chosen lectures hold more questions than it asks
const LENGTHS = [50, 25, 10]

/* Quiz mode: every question in the course, from every topic, shuffled into one quiz. After each
   answer the page shows why every option is right or wrong, drawn from the slides, with a diagram
   where one helps. A quiz is practice: nothing here records an attempt or moves a review date. The
   run is saved on the account, so another browser or device picks the quiz up where it stopped.
   While it runs, a side panel keeps the nearest exam, the score so far and every topic in view.
   With no connection the quiz still starts and goes on: the questions and the run come from what
   this device has saved, each answer is marked from the course's saved reviews, and the run
   waits in the outbox. */
export default function QuizPage() {
  const { course } = useOutletContext<CourseContext>()
  const [questions, setQuestions] = useState<QuizQuestion[] | null>(null)
  const [run, setRun] = useState<QuizRun | null>(null)
  // the side panel's exam line; a course with none, or a failed load, simply leaves it out
  const [exams, setExams] = useState<Exam[]>([])
  // the question just taken out of the bank, until Undo or the next move
  const [reported, setReported] = useState<QuizQuestion | null>(null)
  const [reviews, setReviews] = useState<Record<number, QuestionReview>>({})
  // the missed questions whose review could not be had, so each says so instead of loading for ever
  const [unavailable, setUnavailable] = useState<ReadonlySet<number>>(new Set())
  // taking a question out of the bank is a change the server has to make now
  const online = useConnection() === 'online'
  const savedReview = useSavedReviews(course.id)
  // the answered question kept on screen until Next question; null shows the next unanswered one
  const [showing, setShowing] = useState<number | null>(null)
  // the short answer whose key is showing, waiting to be marked right or wrong
  const [revealed, setRevealed] = useState<number | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // a ref, not the state: two clicks in one tick both read the pre-render value of `busy`
  const inFlight = useRef(false)
  // one-shot commands, as on the study page: the caret goes to the answer's band once it renders,
  // or to the new question's prompt (or the setup and results headings) once that renders
  const band = useRef<HTMLDivElement>(null)
  const wantBand = useRef(false)
  const landing = useRef<HTMLElement | null>(null)
  const wantLanding = useRef(false)
  const takeLanding = useCallback((el: HTMLElement | null) => { landing.current = el }, [])
  // the run on screen has been changed here since it was loaded, so it is this page's to keep
  const touched = useRef(false)

  useEffect(() => {
    let current = true
    touched.current = false
    Promise.all([api.quiz(course.id), api.quizProgress(course.id)])
      .then(async ([loaded, progress]) => {
        if (!current) return
        let next = progress
        if (next) {
          clearLocalRun(course.id)
        } else {
          // one-time lift of a run left in this browser before progress lived on the account
          const local = takeLocalRun(course.id)
          if (local) {
            next = local
            try { await api.saveQuizProgress(course.id, local) } catch { /* still usable this visit */ }
          }
        }
        if (!current) return
        setQuestions(loaded)
        setRun(next)
      })
      .catch(e => { if (current) setError(messageOf(e)) })
    api.exams(course.id)
      .then(loaded => { if (current) setExams(loaded) })
      .catch(() => { /* the exam line is a convenience: without it the quiz still runs */ })
    return () => { current = false }
  }, [course.id])

  // What the page opened on may be this device's saved copy, with the server's still on its way.
  // The questions and the exam line take the fresher list. The run does too, until an answer
  // has been given on top of the one loaded: after that this page holds the newest run, and one
  // that lands late would only undo it
  useFresh(readKeys.quiz(course.id), setQuestions)
  useFresh(readKeys.exams(course.id), setExams)
  const takeRun = useCallback((fresher: QuizRun | null) => { if (!touched.current) setRun(fresher) }, [])
  useFresh(readKeys.quizProgress(course.id), takeRun)

  useLayoutEffect(() => {
    if (busy) return
    if (wantBand.current && band.current) {
      wantBand.current = false
      band.current.focus()
    } else if (wantLanding.current && landing.current) {
      wantLanding.current = false
      landing.current.focus()
    }
  })

  const byId = useMemo(() => new Map((questions ?? []).map(q => [q.id, q])), [questions])
  // every lecture by its name, from every question in the course, so the setup, the side panel,
  // each question's source and the results all call a lecture the same thing
  const names = useMemo(() => lectureNames(questions ?? [], course.name), [questions, course.name])
  const lectureFor = (row: { lecture: string | null; lectureTitle?: string | null }) => lectureOf(row, names, course.name)
  const quiz = run && questions ? asked(run, byId) : []
  const current = run ? quiz.find(q => !run.answers[q.id]) ?? null : null
  const onScreen = showing !== null ? byId.get(showing) ?? null : current
  const source = onScreen && citation(lectureFor(onScreen), onScreen.sourcePages)

  async function keep(next: QuizRun | null) {
    touched.current = true
    setRun(next)
    if (next) await api.saveQuizProgress(course.id, next)
    else await api.clearQuizProgress(course.id)
  }

  async function work(task: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await task()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  // A question's review: the server's while it can be asked, the course's saved reviews when it
  // cannot be reached. While the app is not online the server is not tried at all, so an answer
  // is never held up by a request that will not be answered
  const fetchReview = useCallback(async (id: number): Promise<QuestionReview> => {
    let failed: unknown = new Error(ANSWER_NOT_SAVED)
    if (getConnection() === 'online') {
      try {
        return await api.review(id)
      } catch (e) {
        if (!cannotReach(e)) throw e
        failed = e
      }
    }
    const kept = await savedReview(id)
    if (!kept) throw failed
    return kept
  }, [savedReview])

  async function reviewOf(id: number): Promise<QuestionReview> {
    const cached = reviews[id]
    if (cached) return cached
    const review = await fetchReview(id)
    setReviews(r => ({ ...r, [id]: review }))
    return review
  }

  // the results page opens missed questions one at a time, and none of them should wait on another
  const loadReview = useCallback((id: number) => {
    fetchReview(id)
      .then(review => setReviews(r => ({ ...r, [id]: review })))
      .catch(e => {
        setError(messageOf(e))
        setUnavailable(gone => new Set(gone).add(id))
      })
  }, [fetchReview])

  function answered(q: QuizQuestion, answer: QuizAnswer): QuizRun | null {
    return run && { ...run, answers: { ...run.answers, [q.id]: answer } }
  }

  function start(order: number[]) {
    work(async () => {
      await keep({ order, answers: {}, finished: false })
      setShowing(null)
      setRevealed(null)
      setText('')
      setReported(null)
      wantLanding.current = true
    })
  }

  function answerMc(q: QuizQuestion, picked: number) {
    work(async () => {
      const review = await reviewOf(q.id)
      await keep(answered(q, { picked, text: '', correct: review.correctIndex === picked }))
      setShowing(q.id)
      setReported(null)
      wantBand.current = true
    })
  }

  // A bad question (a wrong key, nothing in the slides, two right answers) comes out of the bank
  // the way Retire takes it out there, and out of this quiz and its score. Undo puts it back;
  // the Bank can too, later.
  function report(q: QuizQuestion) {
    work(async () => {
      await api.retire(q.id)
      setQuestions(all => all && all.filter(x => x.id !== q.id))
      setReported(q)
      setShowing(null)
      setRevealed(null)
      setText('')
      wantLanding.current = true
    })
  }

  function undoReport() {
    const q = reported
    if (!q) return
    work(async () => {
      await api.restore(q.id)
      setQuestions(all => all && (all.some(x => x.id === q.id) ? all : [...all, q]))
      setReported(null)
      wantLanding.current = true
    })
  }

  function reveal(q: QuizQuestion) {
    work(async () => {
      await reviewOf(q.id)
      setRevealed(q.id)
      wantBand.current = true
    })
  }

  function mark(q: QuizQuestion, correct: boolean) {
    const next = answered(q, { picked: null, text: text.trim(), correct })
    if (!next) return
    const done = asked(next, byId).every(x => next.answers[x.id])
    work(async () => {
      await keep(done ? { ...next, finished: true } : next)
      setRevealed(null)
      setText('')
      wantLanding.current = true
    })
  }

  function nextQuestion() {
    work(async () => {
      if (run && current === null) await keep({ ...run, finished: true })
      setShowing(null)
      setReported(null)
      wantLanding.current = true
    })
  }

  function end() {
    work(async () => {
      if (run) await keep({ ...run, finished: true })
      setShowing(null)
      setRevealed(null)
      setReported(null)
      wantLanding.current = true
    })
  }

  function newQuiz() {
    work(async () => {
      await keep(null)
      wantLanding.current = true
    })
  }

  const { right, answered: count } = run ? tally(run, quiz) : { right: 0, answered: 0 }
  const running = run !== null && quiz.length > 0 && !run.finished && onScreen !== null
  const results = run !== null && quiz.length > 0 && !running
  const mcAnswered = onScreen !== null && onScreen.type === 'MC' && run !== null
    && Boolean(run.answers[onScreen.id]) && Boolean(reviews[onScreen.id])
  const slide = onScreen ? slideHref(onScreen.lectureId, onScreen.sourcePages) : null

  // Keys for a quiz in progress: 1 to 9 pick an option, Enter goes on once the answer is marked,
  // and O opens the cited slide. Typing in the short-answer box, or with a modifier held, is left
  // alone. The window listener is attached once and always calls the latest handler.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {})
  useEffect(() => {
    onKey.current = e => {
      if (!running || !onScreen || busy || e.altKey || e.ctrlKey || e.metaKey) return
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if ((e.key === 'o' || e.key === 'O') && slide) {
        e.preventDefault()
        window.open(slide, '_blank', 'noopener')
      } else if (onScreen.type === 'MC' && run && !run.answers[onScreen.id] && /^[1-9]$/.test(e.key)) {
        const i = Number(e.key) - 1
        if (i < onScreen.options.length) answerMc(onScreen, i)
      } else if (e.key === 'Enter' && mcAnswered && !target?.closest('button, a')) {
        e.preventDefault()
        nextQuestion()
      }
    }
  })
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey.current(e)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [])

  return (
    <div className={running ? 'quiz quiz--desk' : 'quiz'}>
      {error && <p className="alert" role="alert">{error}</p>}
      {reported && (
        <p className="quiz-reported" role="status">
          <span>Took “{reported.prompt}” out of your bank, so it won’t come up again.</span>
          <button className="btn btn--ghost btn--micro" disabled={busy || !online} onClick={undoReport}>Undo</button>
        </p>
      )}
      {questions === null && !error && (
        <Loading what="the quiz">
          <div className="sk-stack">
            <SkLine w="mid" tall />
            <SkLine w="long" />
            <SkBlock h="lg" />
          </div>
        </Loading>
      )}

      {questions !== null && !running && !results && (
        <Setup courseName={course.name} questions={questions} landing={takeLanding} onStart={start} />
      )}

      {running && run && onScreen && (
        <div className="quiz-desk">
          {/* the quiz at a glance, beside the question: the nearest exam, the score so far, and
              every topic the quiz covers with its lecture, its slides and how it has gone */}
          <Rail title="This quiz" exam={leadExam(exams)}
            line={`${right} right · ${count - right} missed · ${quiz.length - count} to go`}
            bar={[
              { className: 'is-right', share: right / quiz.length },
              { className: 'is-missed', share: (count - right) / quiz.length },
            ]}>
            <RailTopics rows={topicRows(run, quiz, onScreen.id)} lectureFor={lectureFor} />
            {slide !== null && <p className="quiz-hint">Press <kbd>O</kbd> to open the slide</p>}
          </Rail>

          <div className="quiz-main">
            <div className="quiz-top">
              <span className="quiz-count" aria-live="polite">Question {quiz.indexOf(onScreen) + 1} of {quiz.length}</span>
              <div className="bar" role="progressbar" aria-label="Questions answered"
                aria-valuemin={0} aria-valuemax={quiz.length} aria-valuenow={count}>
                <span style={{ width: `${Math.round((count / quiz.length) * 100)}%` }} />
              </div>
              <button className="btn btn--ghost btn--micro" disabled={busy} onClick={end}>End quiz</button>
            </div>

            <article className="quiz-question">
              <p className="quiz-meta">
                {onScreen.topic && <span>{onScreen.topic}</span>}
                {source && <span>{source}</span>}
                <span>{onScreen.type === 'MC' ? 'Multiple choice' : 'Short answer'}</span>
              </p>
              <p className="prompt" tabIndex={-1} ref={takeLanding}>{onScreen.prompt}</p>
              {onScreen.type === 'MC' ? (
                mcAnswered ? (
                  <McReview question={onScreen} lecture={lectureFor(onScreen)} picked={run.answers[onScreen.id].picked} correct={run.answers[onScreen.id].correct}
                    review={reviews[onScreen.id]} band={band} />
                ) : (
                  <div className="opts">
                    {onScreen.options.map((option, i) => (
                      <button className="opt" key={i} disabled={busy} onClick={() => answerMc(onScreen, i)}>
                        <span className="letter" aria-hidden="true">{letter(i)}</span>{option}
                      </button>
                    ))}
                  </div>
                )
              ) : revealed === onScreen.id && reviews[onScreen.id] ? (
                <>
                  {text.trim() && <p className="your-answer">{text.trim()}</p>}
                  <div ref={band} tabIndex={-1} className="quiz-key">
                    <p className="answer-key"><span>Model answer</span>{keyText(onScreen, reviews[onScreen.id])}</p>
                    {reviews[onScreen.id].rubric && (
                      <div className="answer-key">
                        <span>What a right answer needs</span>
                        <p className="quiz-rubric">{reviews[onScreen.id].rubric}</p>
                      </div>
                    )}
                    <Why question={onScreen} lecture={lectureFor(onScreen)} review={reviews[onScreen.id]} />
                    <div className="actions">
                      <button className="btn btn--secondary" onClick={() => mark(onScreen, true)}>I got it right</button>
                      <button className="btn btn--secondary" onClick={() => mark(onScreen, false)}>I got it wrong</button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="short-answer">
                  <textarea className="textarea" aria-label="Your answer" value={text} maxLength={ANSWER_MAX_CHARS}
                    disabled={busy} onChange={e => setText(e.target.value)} />
                  <button className="btn" disabled={busy} onClick={() => reveal(onScreen)}>Show the answer</button>
                </div>
              )}
            </article>

            <div className="quiz-actions">
              <button className="btn btn--secondary" disabled={busy || !online}
                aria-describedby={online ? undefined : 'quiz-report-why'} onClick={() => report(onScreen)}>
                <Icon name="flag" size={16} />Report question
              </button>
              {mcAnswered && (
                <button className="btn" disabled={busy} onClick={nextQuestion}>{current === null ? 'See results' : 'Next question'}</button>
              )}
            </div>
            {!online && <p className="quiz-needs" id="quiz-report-why">Reporting a question needs a connection.</p>}
          </div>
        </div>
      )}

      {results && run && (
        <Summary run={run} quiz={quiz} lectureFor={lectureFor} reviews={reviews} unavailable={unavailable} loadReview={loadReview} landing={takeLanding}
          onRetake={ids => start(shuffle(ids))} onNew={newQuiz} />
      )}
    </div>
  )
}

/* Picks what the quiz covers: the lectures, all of them to start with, and how many questions. */
function Setup({ courseName, questions, landing, onStart }: {
  courseName: string
  questions: QuizQuestion[]
  landing: (el: HTMLElement | null) => void
  onStart: (order: number[]) => void
}) {
  const lectures = useMemo(() => quizLectures(questions, courseName), [questions, courseName])
  const [picked, setPicked] = useState(() => new Set(lectures.map(l => l.id)))
  const [length, setLength] = useState<number | null>(null)
  const pool = lectures.filter(l => picked.has(l.id)).reduce((sum, l) => sum + l.questions, 0)
  const lengths = LENGTHS.filter(n => n < pool)
  const chosen = length !== null && lengths.includes(length) ? length : null

  function toggle(id: number) {
    setPicked(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <section className="dash-card quiz-setup" aria-labelledby="quiz-title">
      <h2 id="quiz-title" className="dash-title" tabIndex={-1} ref={landing}>Quiz</h2>
      {questions.length === 0 ? (
        <>
          <p className="empty">This course has no questions yet. Upload a lecture in the bank and its questions join the quiz.</p>
          <Link className="btn btn--ghost" to="../bank">Open the bank</Link>
        </>
      ) : (
        <>
          <p className="lede">Nothing here changes your study schedule.</p>
          <fieldset className="quiz-fieldset">
            <legend className="field-label">Lectures</legend>
            {/* the exam form's checkbox rows, so picking lectures looks the same wherever it happens */}
            <div className="quiz-lectures">
              {lectures.map(lecture => (
                <label key={lecture.id} className="quiz-lecture">
                  <input type="checkbox" checked={picked.has(lecture.id)} onChange={() => toggle(lecture.id)} />
                  <span className="quiz-lecture-name">{lecture.name}</span>
                  <span className="count">{plural(lecture.questions, 'question')}</span>
                </label>
              ))}
            </div>
            <div className="quiz-fieldset-actions">
              <button type="button" className="btn btn--ghost btn--micro"
                onClick={() => setPicked(new Set(lectures.map(l => l.id)))}>All lectures</button>
              <button type="button" className="btn btn--ghost btn--micro" onClick={() => setPicked(new Set())}>None</button>
            </div>
          </fieldset>
          {pool > LENGTHS[LENGTHS.length - 1] && (
            <fieldset className="quiz-fieldset">
              <legend className="field-label">Length</legend>
              <div className="chips">
                <label className="toggle">
                  <input type="radio" name="quiz-length" className="visually-hidden" checked={chosen === null}
                    onChange={() => setLength(null)} />
                  <span>All {pool}</span>
                </label>
                {lengths.map(n => (
                  <label key={n} className="toggle">
                    <input type="radio" name="quiz-length" className="visually-hidden" checked={chosen === n}
                      onChange={() => setLength(n)} />
                    <span>{n}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <p className="quiz-available" aria-live="polite">
            {plural(pool, 'question')} available for this selection.
          </p>
          <div className="actions">
            <button className="btn" disabled={pool === 0} onClick={() => onStart(buildQuiz(questions, picked, chosen))}>
              Start the quiz · {plural(chosen ?? pool, 'question')}
            </button>
          </div>
          {pool > 0 && (
            <p className="quiz-more">
              <Link className="quiz-more-link" to={`../bank?concepts=${conceptIdsFor(questions, picked)}`}>
                Need more? Generate in Bank
              </Link>
            </p>
          )}
        </>
      )}
    </section>
  )
}

/* concept ids covered by the lectures currently checked on the setup */
function conceptIdsFor(questions: readonly QuizQuestion[], picked: Set<number>): string {
  const ids = new Set<number>()
  for (const q of questions) {
    if (picked.has(q.lectureId)) ids.add(q.conceptId)
  }
  return [...ids].sort((a, b) => a - b).join(',')
}

/* How the quiz went: the score, each lecture weakest first, and the missed questions to look back
   on, with a way to retake just those. */
function Summary({ run, quiz, lectureFor, reviews, unavailable, loadReview, landing, onRetake, onNew }: {
  run: QuizRun
  quiz: QuizQuestion[]
  lectureFor: LectureFor
  reviews: Record<number, QuestionReview>
  /* the questions whose review could not be had */
  unavailable: ReadonlySet<number>
  loadReview: (id: number) => void
  landing: (el: HTMLElement | null) => void
  onRetake: (ids: number[]) => void
  onNew: () => void
}) {
  const { right, answered } = tally(run, quiz)
  const left = quiz.length - answered
  const lectures = byLecture(run, quiz)
  const missed = quiz.filter(q => run.answers[q.id] && !run.answers[q.id].correct)
  const pct = answered === 0 ? 0 : Math.round((right / answered) * 100)

  return (
    <section className="dash-card quiz-summary" aria-labelledby="quiz-summary-title">
      <h2 id="quiz-summary-title" className="dash-title" tabIndex={-1} ref={landing}>
        {left === 0 ? 'Quiz finished' : 'Quiz ended'}
      </h2>
      <div className="figures">
        <div className="figure-tile"><b>{right} / {answered}</b><span>right</span></div>
        <div className="figure-tile"><b>{pct}%</b><span>score</span></div>
      </div>
      {left > 0 && <p className="empty">Ended with {plural(left, 'question')} unanswered, which the score leaves out.</p>}
      <LectureScores scores={lectures} lectureFor={lectureFor} />
      <MissedQuestions missed={missed} answers={run.answers} lectureFor={lectureFor}
        reviewOf={id => reviews[id] ?? (unavailable.has(id) ? null : undefined)} loadReview={loadReview} />
      <div className="actions">
        {missed.length > 0 && (
          <button className="btn" onClick={() => onRetake(missed.map(q => q.id))}>
            Retake the {plural(missed.length, 'missed question')}
          </button>
        )}
        <button className={missed.length > 0 ? 'btn btn--secondary' : 'btn'} onClick={onNew}>New quiz</button>
      </div>
    </section>
  )
}
