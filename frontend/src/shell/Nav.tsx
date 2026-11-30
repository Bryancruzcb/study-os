import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import { getUser, onAuthChange, setUser } from '../auth'
import { useOutbox } from '../offline/outbox'
import { forgetAccount } from '../offline/sync'
import { unsyncedAsk } from '../offline/wording'
import ThemeToggle from './ThemeToggle'

/* The top bar: the wordmark, the one place, then who is signed in and the theme. Courses
   covers the grid and everything inside a course, so it is the current page everywhere. A
   NavLink to "/" would be current at "/" alone, so this is a plain Link that says so itself. */
export default function Nav() {
  const user = useSyncExternalStore(onAuthChange, getUser)
  const { writes, answers } = useOutbox()
  // Sign out was pressed while answers were still waiting to sync, and is waiting for a yes or a no
  const [asking, setAsking] = useState(false)
  const ask = useRef<HTMLDivElement>(null)
  // signing out deletes what has not synced, so it asks first; the answers that reach the
  // server while it asks take the question away with them
  const unsynced = user ? unsyncedAsk(writes, answers) : null
  const open = asking && unsynced !== null

  useEffect(() => {
    if (open) ask.current?.focus()
  }, [open])

  function signOut() {
    setAsking(false)
    // whatever the server answers, this page stops acting signed in, and what it saved for the
    // account leaves this browser with it
    api.auth.logout().catch(() => undefined).finally(() => {
      setUser(null)
      if (user) void forgetAccount(user)
    })
  }

  return (
    <>
      <nav className="nav" aria-label="Primary">
        <span className="wordmark">Study OS</span>
        <span className="nav-links">
          <Link to="/" className="is-current" aria-current="page">Courses</Link>
        </span>
        <span className="nav-end">
          {user && (
            <span className="nav-account">
              <span className="nav-user">{user}</span>
              <button className="btn btn--ghost btn--micro" type="button"
                onClick={() => (unsynced === null ? signOut() : setAsking(true))}>Sign out</button>
            </span>
          )}
          <ThemeToggle />
        </span>
      </nav>
      {open && (
        <div className="alert nav-ask" role="group" aria-labelledby="nav-ask-line" tabIndex={-1} ref={ask}>
          <p id="nav-ask-line">{unsynced}</p>
          <div className="actions">
            <button type="button" className="btn btn--secondary btn--micro" onClick={() => setAsking(false)}>Stay signed in</button>
            <button type="button" className="btn btn--danger btn--micro" onClick={signOut}>Sign out anyway</button>
          </div>
        </div>
      )}
    </>
  )
}
