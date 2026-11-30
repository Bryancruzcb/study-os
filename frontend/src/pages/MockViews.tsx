import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { Exam, QuestionReview, QuizQuestion, Readiness } from '../api'
import { dayLabel } from '../dates'
import Icon, { type IconName } from '../icons'
import type { LectureFor } from '../lectures'
import { letter } from '../letter'
import {
  breakdown, clock, defaultMinutes, isAnswered, markMock, minutesFor, navLabel, navRows, questionCount, ranOut, score,
  setupDefaults, sittingLine, spokenTime, timeUsed, unanswered, unansweredLine, written, TIME_RAN_OUT,
  type MockAnswer, type MockRun, type SaveState,
} from '../mock'
import { when } from '../plan'
import { plural } from '../plural'
import { keyText, quizLectures } from '../quiz'
import { readyAfter } from '../readiness'
import { ANSWER_MAX_CHARS } from '../study'
import { SkBlock, SkLine } from '../shell/Loading'
import { Rail } from './QuizRail'
import { LectureScores, MissedQuestions } from './QuizResults'
import { ReadinessMeter } from './Readiness'

/* The four screens of a mock exam, in the order a student meets them: the setup, the sitting,
   marking the written answers, and the result. Each draws what the page hands it and reports
   what the student did; the run, the clock and the saving are the page's (MockPage.tsx). */

type Landing = (el: HTMLElement | null) => void

/* ---- setup ---- */

/* Picks the exam when more than one is ahead, says what it covers, and takes the two numbers.
   last is the exam's most recent mock (null with none, undefined while that is still loading). */
export function MockSetup({ exam, ahead, pool, courseName, last, round, busy, landing, onPick, onStart }: {
  exam: Exam
  ahead: readonly Exam[]
  /* the questions the exam can ask */
  pool: readonly QuizQuestion[]
  courseName: string
  last: { total: number; minutes: number } | null | undefined
  /* goes up with each new mock, so the numbers start over from the last one's */
  round: number
  busy: boolean
  landing: Landing
  onPick: (examId: number) => void
  onStart: (count: number, minutes: number) => void
}) {
  const lectures = quizLectures(pool, courseName)
  return (
    <section className="dash-card quiz-setup" aria-labelledby="mock-title">
      <h2 id="mock-title" className="dash-title" tabIndex={-1} ref={landing}>Mock exam</h2>
      {/* the mode's own line above already says timed, and no feedback until the end */}
      <p className="lede">It counts toward how ready you are, not toward your study schedule.</p>
      {ahead.length > 1 ? (
        <fieldset className="quiz-fieldset">
          <legend className="field-label">Exam</legend>
          <div className="chips">
            {ahead.map(option => (
              <label key={option.id} className="toggle">
                <input type="radio" name="mock-exam" className="visually-hidden" checked={option.id === exam.id}
                  disabled={busy} onChange={() => onPick(option.id)} />
                <span>{option.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <p className="mock-exam-line">
        <Icon name="calendar" size={16} />
        <b>{exam.name}</b>
        <span>{dayLabel(exam.date)} · {when(exam)}</span>
      </p>
      {pool.length === 0 ? (
        <>
          <p className="empty">This exam's lectures have no questions yet. Upload a lecture in the bank, or edit the exam so it covers one that has some.</p>
          <Link className="btn btn--ghost" to="../bank">Open the bank</Link>
        </>
      ) : (
        <>
          <div className="mock-covers">
            <p className="field-label">It covers {plural(lectures.length, 'lecture')}, {plural(pool.length, 'question')}</p>
            <ul className="quiz-lectures">
              {lectures.map(lecture => (
                <li key={lecture.id} className="mock-lecture">
                  <span className="quiz-lecture-name">{lecture.name}</span>
                  <span className="count">{plural(lecture.questions, 'question')}</span>
                </li>
              ))}
            </ul>
          </div>
          {last === undefined ? (
            <div className="sk-stack" aria-busy="true">
              <span className="visually-hidden">Loading your last mock exam…</span>
              <SkLine w="mid" tall />
              <SkBlock h="sm" />
            </div>
          ) : (
            <SetupNumbers key={`${exam.id}:${round}`} pool={pool.length} last={last} busy={busy} onStart={onStart} />
          )}
        </>
      )}
    </section>
  )
}

/* How many questions and how long. Both open on the exam's last mock when there is one, and on
   twenty questions at a minute and a half each otherwise. Until the minutes are typed they
   follow the count. */
function SetupNumbers({ pool, last, busy, onStart }: {
  pool: number
  last: { total: number; minutes: number } | null
  busy: boolean
  onStart: (count: number, minutes: number) => void
}) {
  const [opening] = useState(() => setupDefaults(pool, last))
  const [count, setCount] = useState(String(opening.count))
  // null follows the count; the last mock's limit counts as typed, so the sitting matches it
  const [minutes, setMinutes] = useState<string | null>(
    opening.minutes === defaultMinutes(opening.count) ? null : String(opening.minutes))
  const typed = (text: string) => (text.trim() === '' ? Number.NaN : Number(text))
  const questions = questionCount(typed(count), pool)
  const limit = minutes === null ? defaultMinutes(questions) : minutesFor(typed(minutes), questions)

  // noValidate: a number typed past the limit is held to it, and the button already says what
  // will start. The browser's own check would refuse the very exam the button names
  return (
    <form className="mock-numbers" noValidate onSubmit={e => { e.preventDefault(); if (!busy) onStart(questions, limit) }}>
      <div className="mock-fields">
        <label className="field">
          <span className="field-label">Questions, of {pool}</span>
          <input className="input" type="number" inputMode="numeric" min={1} max={pool} value={count}
            disabled={busy} onChange={e => setCount(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">Minutes</span>
          <input className="input" type="number" inputMode="numeric" min={1} max={600}
            value={minutes ?? String(defaultMinutes(questions))} disabled={busy} onChange={e => setMinutes(e.target.value)} />
        </label>
      </div>
      <div className="actions">
        <button className="btn" type="submit" disabled={busy}>Start the exam · {sittingLine(questions, limit)}</button>
      </div>
    </form>
  )
}

/* ---- the sitting ---- */

/* One question at a time, under exam conditions: no topic, no slide and no verdict. The timer
   sits in the top bar; a screen reader can read it when asked and is told only at five minutes
   and at one. 1 to 9 pick an option and Enter goes to the next question. */
export function MockSitting({ exam, run, quiz, at, left, asking, landing, onAnswer, onGo, onFinish, onFinishAnyway, onKeepGoing }: {
  exam: Exam
  run: MockRun
  quiz: readonly QuizQuestion[]
  /* the index of the question on screen */
  at: number
  /* milliseconds on the clock */
  left: number
  /* Finish exam is waiting to hear whether the unanswered questions may stay unanswered */
  asking: boolean
  landing: Landing
  onAnswer: (question: QuizQuestion, answer: MockAnswer) => void
  onGo: (index: number) => void
  onFinish: () => void
  onFinishAnyway: () => void
  onKeepGoing: () => void
}) {
  const question = quiz[at]
  const answer: MockAnswer = run.answers[question.id] ?? { picked: null, text: '' }
  const done = quiz.filter(q => isAnswered(run.answers[q.id])).length
  const blank = unanswered(run, quiz).length
  // the confirmation is not a dialog, so the last blank question can be answered under it, and
  // then there is nothing left to confirm
  const confirming = asking && blank > 0
  const last = at === quiz.length - 1
  const prompt = useRef<HTMLElement | null>(null)
  const confirm = useRef<HTMLDivElement>(null)
  const questions = useRef<HTMLElement>(null)

  // The question asked by Finish exam takes the caret, and gives it back to the prompt when one
  // of its own buttons closed it. Closed by an answer, the caret is on that answer and stays
  const wasConfirming = useRef(confirming)
  useLayoutEffect(() => {
    if (wasConfirming.current === confirming) return
    wasConfirming.current = confirming
    if (confirming) confirm.current?.focus()
    else if (document.activeElement === null || document.activeElement === document.body) prompt.current?.focus()
  }, [confirming])

  // The window listener is attached once and always calls the latest handler, as the quiz's
  // does. Typing in the answer box, or with a modifier held, is left alone.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {})
  useEffect(() => {
    onKey.current = e => {
      if (confirming || e.altKey || e.ctrlKey || e.metaKey) return
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (question.type === 'MC' && /^[1-9]$/.test(e.key)) {
        const i = Number(e.key) - 1
        if (i < question.options.length) onAnswer(question, { picked: i, text: '' })
      } else if (e.key === 'Enter' && !last && !target?.closest('button, a, summary')) {
        e.preventDefault()
        onGo(at + 1)
      }
    }
  })
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey.current(e)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [])

  return (
    <div className="quiz-desk">
      <Rail title="This mock exam" exam={exam} line={`${done} answered · ${quiz.length - done} to go`}
        bar={[{ className: 'is-answered', share: done / quiz.length }]}>
        {/* every question by number; the name of each button says whether it is answered */}
        <nav className="mock-nav" aria-label="Questions" tabIndex={-1} ref={questions}>
          <ol className="mock-nav-list">
            {navRows(run, quiz).map(row => (
              <li key={row.id}>
                <button type="button" aria-label={navLabel(row)} aria-current={row.n - 1 === at ? 'step' : undefined}
                  className={`mock-nav-q${row.answered ? ' is-answered' : ''}${row.n - 1 === at ? ' is-current' : ''}`}
                  onClick={() => onGo(row.n - 1)}>
                  {row.n}
                  {row.answered && <Icon name="check" size={12} />}
                </button>
              </li>
            ))}
          </ol>
        </nav>
        <p className="quiz-hint mock-keys"><kbd>1</kbd> to <kbd>9</kbd> pick an option, <kbd>Enter</kbd> goes to the next question</p>
      </Rail>

      <div className="quiz-main">
        <div className="quiz-top mock-top">
          <span className="quiz-count" aria-live="polite"><span className="mock-word">Question </span>{at + 1} of {quiz.length}</span>
          {/* a timer is silent by default: its words are read when the reader is taken to it */}
          <span className="mock-clock" role="timer" aria-label={spokenTime(left)}>
            <Icon name="clock" size={16} />{clock(left)}
          </span>
          <div className="bar" role="progressbar" aria-label="Questions answered"
            aria-valuemin={0} aria-valuemax={quiz.length} aria-valuenow={done}>
            <span style={{ width: `${Math.round((done / quiz.length) * 100)}%` }} />
          </div>
          {/* on a phone the navigator sits under the question, one press away */}
          <button type="button" className="btn btn--ghost btn--micro mock-jump" aria-label="All questions"
            onClick={() => questions.current?.focus()}>
            <Icon name="list-ordered" size={18} />
          </button>
          <button type="button" className="btn btn--ghost btn--micro" onClick={onFinish}>Finish exam</button>
        </div>

        {confirming && (
          <div className="alert mock-confirm" role="group" aria-labelledby="mock-confirm-line" tabIndex={-1} ref={confirm}>
            <p id="mock-confirm-line">{unansweredLine(blank)}</p>
            <div className="actions">
              <button type="button" className="btn btn--secondary btn--micro" onClick={onFinishAnyway}>Finish anyway</button>
              <button type="button" className="btn btn--secondary btn--micro" onClick={onKeepGoing}>Keep going</button>
            </div>
          </div>
        )}

        <article className="quiz-question">
          <p className="quiz-meta"><span>{question.type === 'MC' ? 'Multiple choice' : 'Short answer'}</span></p>
          <p className="prompt" tabIndex={-1} ref={el => { prompt.current = el; landing(el) }}>{question.prompt}</p>
          {question.type === 'MC' ? (
            <div className="opts" role="group" aria-label="Options">
              {question.options.map((option, i) => (
                // pressing the picked option again takes the pick back, so a question can be left blank
                <button type="button" key={i} aria-pressed={answer.picked === i}
                  className={`opt${answer.picked === i ? ' is-picked' : ''}`}
                  onClick={() => onAnswer(question, { picked: answer.picked === i ? null : i, text: '' })}>
                  <span className="letter" aria-hidden="true">{letter(i)}</span>{option}
                </button>
              ))}
            </div>
          ) : (
            <div className="short-answer">
              <textarea className="textarea" aria-label="Your answer" value={answer.text} maxLength={ANSWER_MAX_CHARS}
                onChange={e => onAnswer(question, { picked: null, text: e.target.value })} />
            </div>
          )}
        </article>

        <div className="quiz-actions">
          <button type="button" className="btn btn--secondary" disabled={at === 0} onClick={() => onGo(at - 1)}>Previous</button>
          {last
            ? <button type="button" className="btn" onClick={onFinish}>Finish exam</button>
            : <button type="button" className="btn" onClick={() => onGo(at + 1)}>Next question</button>}
        </div>
      </div>
    </div>
  )
}

/* ---- marking ---- */

/* The written answers, one at a time, beside the model answer and what a right answer needs.
   The student says how each went; nothing is sent to a grader, so this works with no connection. */
export function MockMarking({ run, quiz, question, review, landing, onMark }: {
  run: MockRun
  quiz: readonly QuizQuestion[]
  /* the written answer being marked now */
  question: QuizQuestion
  review: QuestionReview | undefined
  landing: Landing
  onMark: (question: QuizQuestion, correct: boolean) => void
}) {
  const all = written(run, quiz)
  return (
    <section className="dash-card quiz-summary" aria-labelledby="mock-mark-title">
      <h2 id="mock-mark-title" className="dash-title">Mark your written answers</h2>
      {ranOut(run) && <p className="empty">{TIME_RAN_OUT}</p>}
      <p className="quiz-count" tabIndex={-1} ref={landing}>Written answer {all.indexOf(question) + 1} of {all.length}</p>
      <p className="mock-mark-prompt">{question.prompt}</p>
      <p className="your-answer">{run.answers[question.id].text.trim()}</p>
      <div className="quiz-key">
        <p className="answer-key"><span>Model answer</span>{review ? keyText(question, review) : 'No model answer.'}</p>
        {review?.rubric && (
          <div className="answer-key">
            <span>What a right answer needs</span>
            <p className="quiz-rubric">{review.rubric}</p>
          </div>
        )}
        <div className="actions">
          <button type="button" className="btn btn--secondary" onClick={() => onMark(question, true)}>I got it right</button>
          <button type="button" className="btn btn--secondary" onClick={() => onMark(question, false)}>I got it wrong</button>
        </div>
      </div>
    </section>
  )
}

/* ---- the result ---- */

const SAVE_ICONS: Record<SaveState, IconName> = {
  saved: 'circle-check', sending: 'refresh-cw', waiting: 'wifi-off', aside: 'triangle-alert', refused: 'triangle-alert',
}

/* How the mock went: the score, the time used, where the result is on its way to the account,
   the exam's readiness once the server has counted the mock, each lecture weakest first, and
   every missed question with its explanation. */
export function MockResult({ exam, run, quiz, reviews, lectureFor, status, after, before, landing, onAgain }: {
  exam: Exam
  run: MockRun
  quiz: readonly QuizQuestion[]
  reviews: ReadonlyMap<number, QuestionReview>
  lectureFor: LectureFor
  /* where the save stands, in a word and a sentence; retry is there when this browser could not
     keep it, or the server kept failing on it */
  status: { state: SaveState; line: string; retry?: () => void }
  /* the exam's readiness with this mock counted, once the server has said; null until then */
  after: Readiness | null
  before: Readiness | null
  landing: Landing
  onAgain: () => void
}) {
  const marked = markMock(run, quiz, reviews)
  const { right, total, percent } = score(marked, quiz)
  const missed = quiz.filter(q => !marked.answers[q.id].correct)
  const blank = new Set(unanswered(run, quiz).map(q => q.id))

  return (
    <section className="dash-card quiz-summary" aria-labelledby="mock-result-title">
      <h2 id="mock-result-title" className="dash-title" tabIndex={-1} ref={landing}>Mock exam result</h2>
      {ranOut(run) && <p className="empty">{TIME_RAN_OUT}</p>}
      <div className="figures">
        <div className="figure-tile"><b>{right} / {total}</b><span>right</span></div>
        <div className="figure-tile"><b>{percent}%</b><span>score</span></div>
        <div className="figure-tile"><b>{timeUsed(run.startedAt, run.finishedAt ?? run.startedAt)}</b><span>of {plural(run.minutes, 'minute')} used</span></div>
      </div>
      {blank.size > 0 && <p className="empty">{plural(blank.size, 'question')} left unanswered, marked wrong.</p>}
      <p className={`mock-save is-${status.state}`} role="status">
        <Icon name={SAVE_ICONS[status.state]} size={16} />
        <span>{status.line}</span>
        {status.retry && <button type="button" className="btn btn--ghost btn--micro" onClick={status.retry}>Try again</button>}
      </p>
      {after && <ReadinessMeter readiness={after} label={readyAfter(after, exam.name, before)} />}
      <LectureScores scores={breakdown(marked, quiz)} lectureFor={lectureFor} />
      <MissedQuestions missed={missed} answers={marked.answers} lectureFor={lectureFor}
        reviewOf={id => reviews.get(id) ?? null} loadReview={alreadyLoaded} blank={blank} />
      <div className="actions">
        <button type="button" className="btn" onClick={onAgain}>New mock exam</button>
        <Link className="btn btn--ghost" to="../dashboard">Back to the dashboard</Link>
      </div>
    </section>
  )
}

/* A mock holds every question's review from the moment it starts, so a missed question never
   has one to fetch. One the saved reviews do not hold cannot be had, and its row says so. */
function alreadyLoaded() {}
