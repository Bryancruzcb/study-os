import { NavLink, Outlet, useLocation, useOutletContext } from 'react-router-dom'
import type { CourseContext } from '../shell/CourseLayout'

const mode = ({ isActive }: { isActive: boolean }) => `tab${isActive ? ' is-current' : ''}`

/* Study, Quiz and Mock exam are one Practice tab. This switch sits above them and says what the
   open one is for. Each mode keeps its own address, so a link to /study, /quiz or /mock still
   opens that mode. */
export default function Practice() {
  const context = useOutletContext<CourseContext>()
  const { pathname } = useLocation()
  // the route matches /quiz/ too, so the hint has to
  const open = /\/(quiz|mock)\/?$/.exec(pathname)?.[1] ?? 'study'

  return (
    <>
      <div className="mode-bar">
        <nav className="tabs mode-switch" aria-label="Practice mode">
          <NavLink to="study" className={mode}>Study</NavLink>
          <NavLink to="quiz" className={mode}>Quiz</NavLink>
          <NavLink to="mock" className={mode}>Mock exam</NavLink>
        </nav>
        <p className="mode-hint">
          {open === 'quiz' ? 'Test yourself on whole lectures and get a score at the end.'
            : open === 'mock' ? 'Sit what an exam covers against the clock, with no feedback until the end.'
            : 'Today’s reviews, each topic timed to come back just before you would forget it.'}
        </p>
      </div>
      <Outlet context={context} />
    </>
  )
}
