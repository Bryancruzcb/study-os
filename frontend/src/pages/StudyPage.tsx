import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { Link, useOutletContext } from 'react-router-dom'
import { api, type AnsweredAttempt, type Attempt, type Lecture, type QuestionReview, type StudyAnswer, type StudyQuestion } from '../api'
import { ANSWER_NOT_SAVED, NOT_SAVED, cannotReach, messageOf } from '../errors'
import Icon from '../icons'
import { lectureOf, listedLectureNames } from '../lectures'
import { letter } from '../letter'
import { useConnection } from '../offline/connection'
import { useFresh } from '../offline/fresh'
import { answerWrite, readKeys } from '../offline/keys'
import { useOutbox } from '../offline/outbox'
import type { CourseContext } from '../shell/CourseLayout'
import Loading, { SkBlock, SkLine } from '../shell/Loading'
import { ANSWER_MAX_CHARS, markedHere, stillOpen, unanswered, unsent, withAttempt, withSettled, type AnsweredCard, type Card, type Mark, type Visit } from '../study'
import { McReview, Verdict, Why } from './AnswerReview'
import QuestionHead from './QuestionHead'
import { useSavedReviews } from './savedReviews'

/* what an answer comes to: what it changes on the card, and whether the server has it yet */
interface Settled {
  change: Partial<Card>
  reached: boolean
}

/* the next question and, when it came from what is saved, how many are left there */
interface Asked {
  question: StudyQuestion | null
  savedLeft: number | null
}

export default function StudyPage() {
  const { course, refresh, slot } = useOutletContext<CourseContext>()
  const [visit, setVisit] = useState<Visit>({ courseId: course.id, answered: [], live: null, done: false, fromSaved: false })
  // the answered card on screen while looking back; null is the question on the table
  const [back, setBack] = useState<number | null>(null)
  const [text, setText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // why each answered question's answer is what it is, by question id: fetched once, on the
  // answer, and kept for a look back
  const [reviews, setReviews] = useState<Readonly<Record<number, QuestionReview>>>({})
  // a ref, not the state: two clicks in one tick both read the pre-render value of `submitting`
  const inFlight = useRef(false)
  // the course's lectures by name, so a question cites its lecture as the dashboard and the bank
  // name it. Until they load, or if they fail to, a question names its lecture from its own title
  // or its cleaned filename, which is good enough not to stop the visit over
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map())
  const nameLectures = useCallback((lectures: Lecture[]) => setNames(listedLectureNames(lectures, course.name)), [course.name])
  useEffect(() => {
    let current = true
    api.lectures(course.id)
      .then(lectures => { if (current) nameLectures(lectures) })
      .catch(() => {})
    return () => { current = false }
  }, [course.id, nameLectures])
  // the list read above may be this device's saved copy; the server's, when it lands, renames
  useFresh(readKeys.lectures(course.id), nameLectures)
  const lectureFor = (q: StudyQuestion) => lectureOf(q, names, course.name)
  // Without the server, and while answers given without it are still on their way there, the
  // page works from what this device has saved: the next question comes from the saved queue,
  // and every answer is marked here and goes through the outbox. The server asked now would
  // hand back topics it does not know were answered
  const connection = useConnection()
  const unsynced = useOutbox().kinds[answerWrite.kind] ?? 0
  const saved = connection !== 'online' || unsynced > 0
  // the same fact for a call that started before the render that changed it
  const savedNow = useRef(saved)
  useEffect(() => { savedNow.current = saved }, [saved])
  const savedReview = useSavedReviews(course.id)
  // how many questions the saved queue still holds, for the head's figure while the overview cannot move
  const [savedLeft, setSavedLeft] = useState<number | null>(null)
  // what was due when the visit started, so the bar has a whole to fill against
  const [startOfVisit] = useState(course.dueToday)
  // grading unmounts the control the caret sat on; the verdict line takes it, so the next Tab
  // goes on down through the answer to its buttons rather than starting over from the top
  const band = useRef<HTMLDivElement>(null)
  // a one-shot command, set by every saved verdict, to put the caret on the verdict once it
  // renders: on the question on the table, or on a card looked back on. A step through the
  // visit changes which attempt is on screen too, and must not take the caret with it
  const wantBand = useRef(false)
  // a ref, not state: a one-shot command to put the caret on the next card once it renders.
  // Next question sets it, and so does a step back or forward that disables its own button;
  // the mount load never does. The caret lands on the prompt, not on the first option: Enter
  // activates a button on keydown and repeats while held, so a held or stuttered Enter on
  // Next question would answer A the moment the card arrived, and a screen reader would hear
  // "1, button" with no question. From the prompt one Tab reaches the first option, the
  // textarea, or the empty queue's way to the bank
  const wantFirst = useRef(false)
  const landing = useRef<HTMLElement | null>(null)
  const takeLanding = useCallback((el: HTMLElement | null) => { landing.current = el }, [])

  const live = visit.live
  const attempt = live?.attempt ?? null

  useLayoutEffect(() => {
    if (!wantBand.current) return
    const el = band.current
    if (!el) return
    wantBand.current = false
    el.focus()
  })

  // after every render: waits for the load's finally so the caret lands on the card that
  // arrived, not on the one on its way out. A failed load leaves the command standing for
  // the question that does arrive
  useLayoutEffect(() => {
    if (!wantFirst.current || submitting) return
    const el = landing.current
    if (!el) return
    wantFirst.current = false
    el.focus()
  })

  // every call that talks to the API goes through here, so only one is ever in flight
  const run = useCallback(async (work: () => Promise<void>) => {
    if (inFlight.current) return
    inFlight.current = true
    setSubmitting(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      inFlight.current = false
      setSubmitting(false)
    }
  }, [])

  // The saved queue's next question that this device can also mark. A course that was never
  // saved, or whose answers were not, has nothing to work from
  const askSaved = useCallback(async (): Promise<Asked> => {
    const queue = await api.studyQueue(course.id)
    if (queue === null) throw new Error(NOT_SAVED)
    for (const question of queue.questions) {
      if (await savedReview(question.id)) return { question, savedLeft: queue.questions.length }
    }
    if (queue.questions.length > 0) throw new Error(NOT_SAVED)
    return { question: null, savedLeft: 0 }
  }, [course.id, savedReview])

  const ask = useCallback(async (): Promise<Asked> => {
    if (savedNow.current) return askSaved()
    try {
      return { question: await api.next(course.id), savedLeft: null }
    } catch (e) {
      // the server could not be reached for this one: the saved queue stands in, and with
      // nothing saved the failure is what the page says
      if (!cannotReach(e)) throw e
      return askSaved().catch(() => { throw e })
    }
  }, [course.id, askSaved])

  const load = useCallback(() => run(async () => {
    const { question: q, savedLeft: left } = await ask()
    setSavedLeft(left)
    // the question just left joins what can be looked back on, unless the visit belongs to
    // another course: this page stays mounted when the history moves between two courses
    setVisit(v => ({
      courseId: course.id,
      answered: v.courseId !== course.id ? []
        : v.live?.attempt ? [...v.answered, { ...v.live, attempt: v.live.attempt }]
        : v.answered,
      live: q ? unanswered(q) : null,
      done: q === null,
      fromSaved: left !== null,
    }))
    setBack(null)
  }), [run, course.id, ask])

  useEffect(() => {
    // the mount load goes through run() on purpose, to share the single-flight guard with
    // Next question; the setSubmitting(true) it triggers is one extra render before any
    // control exists, which is all the rule below is warning about
    // oxlint-disable-next-line react/set-state-in-effect
    load()
  }, [load])

  // The page moves between the server and what is saved without losing its place: a question
  // on the table stays there, and so does everything answered. With no question on the table it
  // asks again where it now can, except that an empty queue the server reported stays empty
  const hasLive = visit.live !== null
  const emptied = visit.done && !visit.fromSaved
  const wasSaved = useRef(saved)
  useEffect(() => {
    if (wasSaved.current === saved) return
    wasSaved.current = saved
    if (saved) {
      void api.studyQueue(course.id).then(queue => setSavedLeft(queue ? queue.questions.length : null), () => undefined)
    } else {
      // every answer has reached the server, so the head's figure is the server's again
      void refresh()
    }
    // the connection is the outside system this follows; load() shares run()'s single-flight
    // guard with every other call, as the mount load does
    // oxlint-disable-next-line react/set-state-in-effect
    if (!hasLive && !(saved && emptied)) load()
  }, [saved, hasLive, emptied, course.id, refresh, load])

  function next() {
    wantFirst.current = true
    return load()
  }

  // the answer, the pick and the key only ever arrive on the question on the table
  function updateLive(change: Partial<Card>) {
    setVisit(v => (v.live ? { ...v, live: { ...v.live, ...change } } : v))
  }

  // every verdict moves the concept out of today's queue, so the head figure is stale after
  // one. `card` is the answered card being changed, or null for the question on the table
  function saveAttempt(call: () => Promise<Attempt>, card: number | null = null) {
    const concept = (card === null ? visit.live : visit.answered[card])?.question.conceptId
    return run(async () => {
      const changed = await call()
      setVisit(v => withAttempt(v, card, changed))
      wantBand.current = true
      // a pending answer that just got its grade has now moved its topic's review date
      if (concept !== undefined && changed.verdict !== 'PENDING') await api.leaveQueue(course.id, concept)
      await refresh()
    })
  }

  // The review is extra: when it fails the attempt is still saved, the verdict and the key the
  // answer came back with still show, and the alert says what went wrong. Runs inside run(),
  // after it has cleared the last error, so the alert stays up
  async function loadReview(id: number) {
    if (reviews[id]) return
    try {
      const review = await api.review(id)
      setReviews(r => ({ ...r, [id]: review }))
    } catch (e) {
      setError(messageOf(e))
    }
  }

  // An answer the server marks. The review is fetched before the verdict shows, so the answer
  // arrives whole rather than growing its options and its explanation a moment later under
  // the caret
  async function markOnServer(question: StudyQuestion, result: AnsweredAttempt, card: Partial<Card>): Promise<Settled> {
    // the saved queue lets the topic go too, so it is still true the next time there is no connection
    if (result.verdict !== 'PENDING') await api.leaveQueue(course.id, question.conceptId)
    await loadReview(question.id)
    return { change: { ...card, attempt: result, answerKey: result.answerKey, marking: false }, reached: true }
  }

  // An answer this device marks: a pick against the saved key, a written answer by the student's
  // own mark once the model answer has been shown. It goes into the outbox, and the card hears
  // when the server has taken it
  async function markHere(question: StudyQuestion, body: StudyAnswer, card: Partial<Card>): Promise<Settled> {
    const review = await savedReview(question.id)
    if (!review) throw new Error(ANSWER_NOT_SAVED)
    setReviews(r => ({ ...r, [question.id]: review }))
    const correct = markedHere(body, review)
    if (correct === null) return { change: { ...card, marking: true }, reached: false }
    const queued = await api.queueAnswer(course.id, question.conceptId, body)
    void queued.settled.then(outcome => setVisit(v => withSettled(v, queued.clientId, outcome)))
    setSavedLeft(left => (left === null ? null : Math.max(0, left - 1)))
    return { change: { ...card, attempt: unsent(correct), clientId: queued.clientId, marking: false }, reached: false }
  }

  // One answer to the question on the table, sent to the server when it can be reached. A POST
  // that gets no answer may still have been recorded, so the same answer is then marked here
  // and queued: api.ts sends it under the id the POST carried, and the server keeps one of them
  async function answer(question: StudyQuestion, body: StudyAnswer, card: Partial<Card>): Promise<Settled> {
    if (savedNow.current) return markHere(question, body, card)
    let result: AnsweredAttempt
    try {
      result = await api.answer(body)
    } catch (e) {
      if (!cannotReach(e)) throw e
      // with nothing saved to mark it by, the failure is what the page says
      return markHere(question, body, card).catch(() => { throw e })
    }
    return markOnServer(question, result, card)
  }

  // every answer, pick or text or own mark, lands on the question on the table through here
  function settle(work: () => Promise<Settled>) {
    return run(async () => {
      const { change, reached } = await work()
      updateLive(change)
      wantBand.current = true
      if (reached) await refresh()
    })
  }

  function answerMc(index: number) {
    if (!live) return
    const question = live.question
    settle(() => answer(question, { questionId: question.id, answerIndex: index }, { picked: index }))
  }

  function answerShort() {
    if (!live) return
    const question = live.question
    // trimmed on the way out for the same reason Submit is gated on the trim: the
    // padding is not part of the answer and it is billed and stored either way
    const written = text.trim()
    settle(async () => {
      const settled = await answer(question, { questionId: question.id, answerText: written }, { submitted: written })
      setText('')
      return settled
    })
  }

  // the student's own mark of a written answer whose model answer is showing
  function markOwn(correct: boolean) {
    if (!live) return
    const { question, submitted } = live
    settle(() => answer(question, { questionId: question.id, answerText: submitted, selfCorrect: correct }, {}))
  }

  // the visit's positions: every answered card, then the question on the table or the
  // empty queue
  const total = visit.answered.length + 1
  const at = back ?? visit.answered.length
  const past = back === null ? null : { index: back, card: visit.answered[back] }

  function step(to: number) {
    // a step to either end disables the button that took it, which would drop the caret on
    // the page, so the card that arrived takes it instead
    if (to === 0 || to === total - 1) wantFirst.current = true
    setBack(to === total - 1 ? null : to)
  }

  const left = saved && savedLeft !== null ? savedLeft : course.dueToday
  const fill = startOfVisit === 0 ? null : Math.max(0, Math.min(100, Math.round((1 - left / startOfVisit) * 100)))

  return (
    <div className="study">
      {slot && createPortal(
        <div className="progress">
          <p className="figure"><b>{left}</b><span>left today</span></p>
          {fill != null && <div className="bar"><span style={{ width: `${fill}%` }} /></div>}
        </div>,
        slot,
      )}
      {error && <p className="alert" role="alert">{error}</p>}
      {visit.answered.length > 0 && (
        <div className="study-nav" role="group" aria-label="Questions this visit">
          <button className="btn btn--secondary btn--micro" disabled={submitting || at === 0}
            onClick={() => step(at - 1)}>Previous</button>
          <span className="count" aria-live="polite">{at + 1} of {total}</span>
          <button className="btn btn--secondary btn--micro" disabled={submitting || at === total - 1}
            onClick={() => step(at + 1)}>Next</button>
        </div>
      )}
      {past && (
        <article className="qcard-big" key={past.index}>
          <QuestionHead question={past.card.question} lecture={lectureFor(past.card.question)} landing={takeLanding} />
          {stillOpen(visit, past.index) ? (
            <Outcome card={past.card} lecture={lectureFor(past.card.question)} review={reviews[past.card.question.id]} band={band} actions={
              <Changes attempt={past.card.attempt} refused={past.card.refused} submitting={submitting}
                save={call => saveAttempt(call, past.index)} />
            } />
          ) : (
            <Outcome card={past.card} lecture={lectureFor(past.card.question)} review={reviews[past.card.question.id]} band={band} final actions={
              <p className="verdict-note">You answered this concept again later in the visit, so this verdict is final.</p>
            } />
          )}
        </article>
      )}
      {back === null && !live && !visit.done && !error && (
        <Loading what="the next question" className="qcard-big">
          <div className="sk-stack">
            <SkLine w="mid" />
            <SkLine w="long" tall />
            <SkBlock h="sm" />
            <SkBlock h="sm" />
            <SkBlock h="sm" />
          </div>
        </Loading>
      )}
      {back === null && visit.done && (
        <div className="qcard-big">
          <p className="empty" tabIndex={-1} ref={takeLanding}>
            {visit.fromSaved ? 'Nothing else is due in what this device has saved.' : 'Nothing due. Come back tomorrow.'}
          </p>
          <Link className="btn btn--ghost" to="../bank">Open the bank</Link>
        </div>
      )}
      {back === null && live && (
        <article className="qcard-big">
          <QuestionHead question={live.question} lecture={lectureFor(live.question)} landing={takeLanding} />
          {live.question.type === 'MC' && !attempt && (
            <div className="opts">
              {live.question.options.map((o, i) => (
                <button className="opt" key={i} disabled={submitting} onClick={() => answerMc(i)}>
                  <span className="letter" aria-hidden="true">{letter(i)}</span>{o}
                </button>
              ))}
            </div>
          )}
          {live.question.type === 'SHORT_ANSWER' && !attempt && live.marking && (
            <OwnMark card={live} lecture={lectureFor(live.question)} review={reviews[live.question.id]} band={band}
              submitting={submitting} onMark={markOwn} />
          )}
          {live.question.type === 'SHORT_ANSWER' && !attempt && !live.marking && (
            <div className="short-answer">
              <textarea className="textarea" aria-label="Your answer" value={text} maxLength={ANSWER_MAX_CHARS}
                disabled={submitting} onChange={e => setText(e.target.value)} />
              {/* a blank or whitespace-only answer still buys a real grader call and banks an attempt that drags the schedule */}
              <button className="btn" disabled={submitting || !text.trim()} onClick={answerShort}>Submit</button>
            </div>
          )}
          {attempt && (
            <Outcome card={{ ...live, attempt }} lecture={lectureFor(live.question)} review={reviews[live.question.id]} band={band} actions={
              <Changes attempt={attempt} refused={live.refused} submitting={submitting} save={call => saveAttempt(call)}>
                <button className="btn" disabled={submitting} onClick={next}>Next question</button>
              </Changes>
            } />
          )}
        </article>
      )}
    </div>
  )
}

/* How an answered question went, the way the quiz shows one. A pick: the verdict first, where
   the caret lands, then every option marked with why, then why from the slides. A written
   answer: the answer as sent, the verdict, the grader's word, the model answer and what a right
   answer needs, then why. Without the review, which failed to load, the key the answer came
   back with stands in for the marks. The controls that can still change the verdict come last;
   a final verdict, whose concept was answered again later in the visit, carries a note there. */
function Outcome({ card, lecture, review, band, actions, final = false }: {
  card: AnsweredCard
  /* the question's lecture by its name, for the source line under why */
  lecture: string | null
  review: QuestionReview | undefined
  band: Ref<HTMLDivElement>
  actions: ReactNode
  final?: boolean
}) {
  const { question, attempt, answerKey, picked, submitted } = card
  const mc = question.type === 'MC'
  if (mc && review && attempt.verdict !== 'PENDING') {
    return (
      <>
        <McReview question={question} lecture={lecture} picked={picked} correct={attempt.verdict === 'CORRECT'} review={review} band={band} />
        {actions}
      </>
    )
  }
  const key = mc ? answerKey : review?.modelAnswer ?? answerKey
  return (
    <>
      {submitted && <p className="your-answer">{submitted}</p>}
      {attempt.verdict === 'PENDING' ? (
        <div ref={band} tabIndex={-1} className="quiz-verdict is-pending">
          <Icon name="circle-dashed" size={20} />
          {final ? 'Grader unavailable, and never self-graded' : 'Grader unavailable. Grade this one yourself'}
        </div>
      ) : (
        <Verdict correct={attempt.verdict === 'CORRECT'} band={band} />
      )}
      {mc && picked != null && <p className="verdict-note">You picked {letter(picked)}: {question.options[picked]}</p>}
      {attempt.feedback && <p className="verdict-note">Grader: {attempt.feedback}</p>}
      {key && <p className="answer-key"><span>{mc ? 'Right answer' : 'Model answer'}</span>{key}</p>}
      {review?.rubric && (
        <div className="answer-key">
          <span>What a right answer needs</span>
          <p className="quiz-rubric">{review.rubric}</p>
        </div>
      )}
      {review && <Why question={question} lecture={lecture} review={review} />}
      {actions}
    </>
  )
}

/* A written answer the server cannot grade right now, beside the model answer and what a right
   answer needs, as the quiz shows one: the student says how it went. */
function OwnMark({ card, lecture, review, band, submitting, onMark }: {
  card: Card
  lecture: string | null
  review: QuestionReview | undefined
  band: Ref<HTMLDivElement>
  submitting: boolean
  onMark: (correct: boolean) => void
}) {
  return (
    <>
      {card.submitted && <p className="your-answer">{card.submitted}</p>}
      <div ref={band} tabIndex={-1} className="quiz-key">
        <p className="answer-key"><span>Model answer</span>{review?.modelAnswer ?? 'No model answer.'}</p>
        {review?.rubric && (
          <div className="answer-key">
            <span>What a right answer needs</span>
            <p className="quiz-rubric">{review.rubric}</p>
          </div>
        )}
        {review && <Why question={card.question} lecture={lecture} review={review} />}
        <div className="actions">
          <button className="btn btn--secondary" disabled={submitting} onClick={() => onMark(true)}>I got it right</button>
          <button className="btn btn--secondary" disabled={submitting} onClick={() => onMark(false)}>I got it wrong</button>
        </div>
      </div>
    </>
  )
}

/* the controls that change a verdict: reverse an automatic grade, or grade a pending one
   yourself. The question on the table adds its way on to the next one. An answer this device
   marked has no attempt on the server to change yet, so its control is off and says why. */
function Changes({ attempt, refused, submitting, save, children }: {
  attempt: Mark
  /* why the server turned the answer down, when it did */
  refused: string | null
  submitting: boolean
  save: (call: () => Promise<Attempt>) => void
  children?: ReactNode
}) {
  const why = useId()
  if (attempt.id === null) {
    return (
      <>
        <div className="actions">
          <button className="btn btn--secondary" disabled aria-describedby={why}>
            {attempt.verdict === 'INCORRECT' ? 'I was actually right' : 'I was actually wrong'}
          </button>
          {children}
        </div>
        <p className="verdict-note" id={why}>
          {refused === null
            ? 'This answer has not synced yet. You can change its verdict once it has.'
            : `Study OS could not sync this answer, so there is no verdict to change. ${refused}`}
        </p>
      </>
    )
  }
  const { id } = attempt
  return attempt.verdict === 'PENDING' ? (
    <div className="actions">
      <button className="btn btn--secondary" disabled={submitting}
        onClick={() => save(() => api.selfGrade(id, true))}>I got it right</button>
      <button className="btn btn--secondary" disabled={submitting}
        onClick={() => save(() => api.selfGrade(id, false))}>I got it wrong</button>
      {children}
    </div>
  ) : (
    <div className="actions">
      <button className="btn btn--secondary" disabled={submitting}
        onClick={() => save(() => api.override(id))}>
        {attempt.verdict === 'INCORRECT' ? 'I was actually right' : 'I was actually wrong'}
      </button>
      {children}
    </div>
  )
}
