import { Link } from 'react-router-dom'
import type { Exam, Readiness } from '../api'
import Icon from '../icons'
import { forExam, HOW_READY, mocksLine, parts, READY_FAILED, type ReadinessState } from '../readiness'

/* How ready the student is for one exam: the figure, a bar in four parts and the same four
   counts in words, each with its icon. The dashboard leads its plan with it, and a mock exam's
   result ends on it. The bar repeats the words, so it is hidden from screen readers. */
export function ReadinessMeter({ readiness, label = 'ready' }: {
  readiness: Readiness
  /* what follows the percentage: "ready", or "ready for Midterm, up from 68%" */
  label?: string
}) {
  const standings = parts(readiness)
  return (
    <div className="ready">
      <p className="ready-figure"><b>{readiness.percent}%</b> <span>{label}</span></p>
      <span className="ready-bar" aria-hidden="true">
        {standings.filter(part => part.count > 0).map(part => (
          <span key={part.part} className={`fill-${part.part}`} style={{ flexGrow: part.count }} />
        ))}
      </span>
      <ul className="ready-legend" aria-label="How its topics stand">
        {standings.map(part => (
          <li key={part.part} className={`k-${part.part}`}><Icon name={part.icon} size={14} />{part.label}</li>
        ))}
      </ul>
    </div>
  )
}

/* the meter's shape while the figure loads: the number, the bar, the line of counts */
export function ReadinessSkeleton() {
  return (
    <div className="ready" aria-busy="true">
      <span className="visually-hidden">Loading how ready you are…</span>
      <span className="skeleton ready-sk-figure" />
      <span className="skeleton ready-sk-bar" />
      <span className="skeleton ready-sk-legend" />
    </div>
  )
}

/* The nearest exam's readiness in the dashboard's plan: the meter, what its mock exams came to,
   the way into a mock exam, and how the figure is worked out. A figure that could not be loaded
   says so in one line and leaves the rest of the plan alone. It links to the mock exam, so it
   renders inside the router. */
export function ExamReadiness({ exam, state }: { exam: Exam; state: ReadinessState }) {
  const readiness = forExam(state, exam.id)
  const mocks = readiness && mocksLine(readiness)
  return (
    <section className="plan-ready" aria-label={`How ready you are for ${exam.name}`}>
      {state === 'loading' && <ReadinessSkeleton />}
      {state === 'failed' && <p className="ready-note">{READY_FAILED}</p>}
      {readiness && <ReadinessMeter readiness={readiness} />}
      {mocks && <p className="ready-note">{mocks}</p>}
      {readiness && (
        <details className="path-how ready-how">
          <summary>How this is worked out</summary>
          <p>{HOW_READY}</p>
        </details>
      )}
      <Link className="btn btn--secondary btn--micro" to={`../mock?exam=${exam.id}`}>
        <Icon name="clock" size={16} />Take a mock exam
      </Link>
    </section>
  )
}
