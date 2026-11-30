import type { ReactNode } from 'react'
import type { Exam } from '../api'
import { dayLabel } from '../dates'
import Icon from '../icons'
import type { LectureFor } from '../lectures'
import { when } from '../plan'
import { plural } from '../plural'
import type { TopicRow } from '../quiz'
import { citation } from '../source'

/* The side panel of a quiz or a mock exam in progress: the exam it is for, how the sitting stands
   in one line and a bar, and under that whatever the page lists, which is every topic for a quiz
   and the numbered questions for a mock exam. The bar repeats the line, so it is hidden from
   screen readers. */
export function Rail({ title, exam, line, bar, children }: {
  /* "This quiz": the panel's name and its heading */
  title: string
  exam: Exam | null
  line: string
  /* the bar's parts in order, each a share of the whole from 0 to 1 */
  bar: readonly { className: string; share: number }[]
  children: ReactNode
}) {
  return (
    <aside className="quiz-rail" aria-label={title}>
      {exam && (
        <div className="quiz-exam">
          <span className="quiz-exam-icon" aria-hidden="true"><Icon name="calendar" /></span>
          <span className="quiz-exam-text">
            <b>{exam.name} {when(exam)}</b>
            <span>{dayLabel(exam.date)} · covers {plural(exam.lectureIds.length, 'lecture')}</span>
          </span>
        </div>
      )}
      <section className="quiz-score" aria-labelledby="quiz-score-title">
        <h2 id="quiz-score-title" className="quiz-rail-title">{title}</h2>
        <p className="quiz-score-line">{line}</p>
        <div className="quiz-score-bar" aria-hidden="true">
          {bar.map(part => <span key={part.className} className={part.className} style={{ width: `${part.share * 100}%` }} />)}
        </div>
      </section>
      {children}
    </aside>
  )
}

/* every topic a quiz covers, with its lecture, its slides and how it has gone */
export function RailTopics({ rows, lectureFor }: {
  rows: readonly TopicRow[]
  // a lecture by the name the quiz gives it everywhere
  lectureFor: LectureFor
}) {
  return (
    <ol className="quiz-topics" aria-label="Topics in this quiz">
      {rows.map(row => {
        const state = row.answered === 0 ? 'todo' : row.right < row.answered ? 'missed' : 'right'
        const where = citation(lectureFor(row), row.pages)
        return (
          <li key={row.conceptId} className={`quiz-topic is-${state}${row.current ? ' is-current' : ''}`}
            aria-current={row.current ? 'step' : undefined}>
            {state === 'todo'
              ? <span className="quiz-topic-todo" role="img" aria-label="Not asked yet" />
              : <Icon name={state === 'right' ? 'check' : 'x'} size={16} role="img"
                  aria-hidden={undefined} aria-label={state === 'right' ? 'Right so far' : 'Missed'} />}
            <span className="quiz-topic-text">
              <span className="quiz-topic-name">{row.topic}</span>
              {where && <span className="quiz-topic-where">{where}{row.current ? ' · on now' : ''}</span>}
            </span>
            <span className="quiz-topic-count">{row.answered} of {row.asked}</span>
          </li>
        )
      })}
    </ol>
  )
}
