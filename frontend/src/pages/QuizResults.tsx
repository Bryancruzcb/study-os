import { useEffect, useState } from 'react'
import type { QuestionReview, QuizQuestion } from '../api'
import type { LectureFor } from '../lectures'
import { letter } from '../letter'
import { keyText, type LectureScore, type QuizAnswer } from '../quiz'
import { Why } from './AnswerReview'

/* What the end of a quiz and the end of a mock exam both show: each lecture's share right,
   weakest first, and the missed questions to look back on. */

export function LectureScores({ scores, lectureFor }: {
  scores: readonly LectureScore[]
  lectureFor: LectureFor
}) {
  if (scores.length === 0) return null
  return (
    <>
      <h3>By lecture, weakest first</h3>
      <ul className="quiz-scores">
        {scores.map(score => (
          <li key={score.lecture ?? ''}>
            <span className="quiz-score-name">{lectureFor(score) ?? 'Unknown lecture'}</span>
            <span className="count">{score.right} / {score.answered}</span>
            <div className="bar" aria-hidden="true">
              <span style={{ width: `${Math.round((score.right / score.answered) * 100)}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </>
  )
}

export function MissedQuestions({ missed, answers, lectureFor, reviewOf, loadReview, blank }: {
  missed: readonly QuizQuestion[]
  answers: Readonly<Record<number, QuizAnswer>>
  lectureFor: LectureFor
  /* a question's review once the page holds it */
  reviewOf: (id: number) => QuestionReview | undefined
  /* asked for the review of a question that is opened without one */
  loadReview: (id: number) => void
  /* the questions left unanswered, which say so in place of what was picked or written */
  blank?: ReadonlySet<number>
}) {
  if (missed.length === 0) return null
  return (
    <>
      <h3>Missed questions</h3>
      <ul className="quiz-missed">
        {missed.map(q => (
          <Missed key={q.id} question={q} lecture={lectureFor(q)} answer={answers[q.id]} review={reviewOf(q.id)}
            loadReview={loadReview} blank={blank?.has(q.id) ?? false} />
        ))}
      </ul>
    </>
  )
}

/* a missed question, closed until opened; its explanation loads the first time it opens */
function Missed({ question, lecture, answer, review, loadReview, blank }: {
  question: QuizQuestion
  lecture: string | null
  answer: QuizAnswer
  review: QuestionReview | undefined
  loadReview: (id: number) => void
  blank: boolean
}) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (open && !review) loadReview(question.id)
  }, [open, review, question.id, loadReview])

  const yours = blank ? 'You left this one blank.'
    : answer.picked !== null ? `You picked ${letter(answer.picked)}: ${question.options[answer.picked]}`
    : answer.text ? `You wrote: ${answer.text}` : 'You marked this one wrong.'

  return (
    <li>
      <details className="answer-review" onToggle={e => setOpen(e.currentTarget.open)}>
        <summary>{question.prompt}</summary>
        <div className="quiz-missed-body">
          <p className="verdict-note">{yours}</p>
          {review ? (
            <>
              <p className="answer-key"><span>{question.type === 'MC' ? 'Right answer' : 'Model answer'}</span>{keyText(question, review)}</p>
              <Why question={question} lecture={lecture} review={review} />
            </>
          ) : (
            open && <p className="empty">Loading why…</p>
          )}
        </div>
      </details>
    </li>
  )
}
