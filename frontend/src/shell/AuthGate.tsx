import { Fragment, useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { api } from '../api'
import { messageOf } from '../errors'
import {
  clearInvite, getInvite, getLastAccount, getUser, landsHome, markAccountShown, onAuthChange, setUser, signOutOwed,
} from '../auth'
import { useConnection } from '../offline/connection'
import { AUTH_RETRY_MS } from '../offline/timing'
import BootSkeleton from './BootSkeleton'
import ThemeToggle from './ThemeToggle'

/* The pages render only for a signed-in account, and three things can be on screen:

   - the pages, as soon as an account is known. A remembered one is known before the server has
     said anything, so a returning visit opens at once on saved data, and stays open through a
     network failure, a timeout or a server error;
   - the sign-in form, once nobody is signed in for certain: the server answered 401, a later
     call found the session gone, or the account signed out;
   - a skeleton until one of those is true.

   The first thing the page does is ask the server whose session this is, and a check that gets
   no answer is asked again every AUTH_RETRY_MS. Only its 401 means signed out.

   A sign-out the server has not heard yet (auth.ts) is certain too. The session it would have
   ended is still alive on the server, so the server is not asked whose it is, and an answer
   that names the account is never used to sign it back in.

   An account that is not the one this browser last showed its pages to starts on Home: the
   address it would otherwise open on points into the last account's course. */
export default function AuthGate({ children }: { children: ReactNode }) {
  const user = useSyncExternalStore(onAuthChange, getUser)
  const connection = useConnection()
  const { pathname } = useLocation()
  // nobody is signed in, for certain
  const [nobody, setNobody] = useState(signOutOwed)
  // the last check got no usable answer
  const [failing, setFailing] = useState(false)

  useEffect(() => {
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // goes up when the account leaves, so the answer to a check sent before then is not believed
    let left = 0
    const check = () => {
      const sentAt = left
      api.auth.me().then(
        name => {
          if (!current || sentAt !== left) return
          setFailing(false)
          if (name !== null && signOutOwed()) {
            // alive on the server only because the sign-out has not reached it
            setNobody(true)
            return
          }
          setUser(name)
          if (name === null) setNobody(true)
        },
        () => {
          if (!current || sentAt !== left) return
          setFailing(true)
          timer = setTimeout(check, AUTH_RETRY_MS)
        },
      )
    }
    if (!signOutOwed()) check()
    // An account that leaves (Sign out, or a 401 on any call) is as certain as the server's own
    // answer, and the checking stops with it: a check still retrying must not find the session
    // a sign-out could not end, and open the account again
    const stop = onAuthChange(() => {
      if (getUser() !== null) return
      left += 1
      clearTimeout(timer)
      setNobody(true)
    })
    return () => {
      current = false
      clearTimeout(timer)
      stop()
    }
  }, [])

  // the address belongs to the account this browser held before, so this one goes Home first
  const landing = user !== null && pathname !== '/' && landsHome(getLastAccount(), user)
  useEffect(() => {
    if (user !== null && !landing) markAccountShown(user)
  }, [user, landing])

  if (landing) return <Navigate to="/" replace />
  // a different account is a different visit: every page starts over
  if (user !== null) return <Fragment key={user}>{children}</Fragment>
  if (nobody) return <AuthForm />
  // offline and waking are the banner's to explain; a server that answers with an error is not
  return <BootSkeleton note={failing && connection === 'online' ? 'Study OS hit a problem on the server. Trying again.' : null} />
}

type Mode = 'signin' | 'signup' | 'forgot' | 'reset'

/* One card for sign-in, sign-up, and password reset. A friend's invite link opens it on Create
   account with the code already filled in. Forgot password asks for the username (and the invite
   when the host requires one), keeps the one-time token in this card, and then asks for a new
   password — there is no email, so the token never leaves the page. */
function AuthForm() {
  const invite = getInvite()
  const [mode, setMode] = useState<Mode>(invite !== null ? 'signup' : 'signin')
  const [inviteRequired, setInviteRequired] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [inviteCode, setInviteCode] = useState(invite ?? '')
  const [resetToken, setResetToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  useEffect(() => {
    // until the server says, the form does not ask for a code nobody may need
    api.auth.config().then(config => setInviteRequired(config.inviteRequired)).catch(() => undefined)
  }, [])

  const needsInvite = (mode === 'signup' || mode === 'forgot') && inviteRequired
  const ready =
    mode === 'reset' ? password !== ''
    : mode === 'forgot' ? username.trim() !== '' && (!needsInvite || inviteCode.trim() !== '')
    : username.trim() !== '' && password !== '' && (!needsInvite || inviteCode.trim() !== '')

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!ready || pending) return
    setPending(true)
    setError(null)
    try {
      if (mode === 'forgot') {
        const token = await api.auth.forgotPassword(username, inviteCode)
        setResetToken(token)
        setPassword('')
        setMode('reset')
        setPending(false)
        return
      }
      if (mode === 'reset') {
        if (!resetToken) throw new Error('That reset code was not accepted.')
        const name = await api.auth.resetPassword(resetToken, password)
        setUser(name)
        return
      }
      const name = mode === 'signup'
        ? await api.auth.signup(username, password, inviteCode)
        : await api.auth.login(username, password)
      if (mode === 'signup') clearInvite()
      setUser(name)
    } catch (err) {
      // the fields keep what was typed, so a refusal costs one correction
      setError(messageOf(err))
      setPending(false)
    }
  }

  function go(next: Mode) {
    setMode(next)
    setError(null)
    setPassword('')
    if (next !== 'reset') setResetToken(null)
  }

  const title =
    mode === 'signup' ? 'Make an account. It starts empty, and only you see its courses.'
    : mode === 'forgot' ? 'Enter your username to choose a new password.'
    : mode === 'reset' ? 'Pick a new password. You will be signed in with it.'
    : 'Sign in to your courses.'

  return (
    <main className="gate">
      <form className="gate-card" onSubmit={onSubmit}>
        <div className="gate-top">
          <h2>Study OS</h2>
          <ThemeToggle />
        </div>
        <p className="empty">{title}</p>
        {error && <p className="alert" role="alert">{error}</p>}
        {mode !== 'reset' && (
          <label className="field">
            <span className="field-label">Username</span>
            <input className="input" autoComplete="username" autoCapitalize="none" spellCheck={false}
              value={username} disabled={pending} onChange={e => setUsername(e.target.value)} />
          </label>
        )}
        {(mode === 'signin' || mode === 'signup' || mode === 'reset') && (
          <label className="field">
            <span className="field-label">{mode === 'reset' ? 'New password' : 'Password'}</span>
            <input className="input" type="password"
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              value={password} disabled={pending} onChange={e => setPassword(e.target.value)} />
          </label>
        )}
        {needsInvite && (
          <label className="field">
            <span className="field-label">Invite code</span>
            <input className="input" autoComplete="off" spellCheck={false} value={inviteCode} disabled={pending}
              onChange={e => setInviteCode(e.target.value)} />
          </label>
        )}
        <button className="btn" type="submit" disabled={!ready || pending}>
          {mode === 'signup' ? 'Create account'
            : mode === 'forgot' ? 'Continue'
            : mode === 'reset' ? 'Set new password'
            : 'Sign in'}
        </button>
        {mode === 'signin' && (
          <>
            <button className="btn btn--ghost btn--micro gate-switch" type="button" disabled={pending} onClick={() => go('forgot')}>
              Forgot password?
            </button>
            <button className="btn btn--ghost btn--micro gate-switch" type="button" disabled={pending} onClick={() => go('signup')}>
              Make an account
            </button>
          </>
        )}
        {mode === 'signup' && (
          <button className="btn btn--ghost btn--micro gate-switch" type="button" disabled={pending} onClick={() => go('signin')}>
            I already have an account
          </button>
        )}
        {(mode === 'forgot' || mode === 'reset') && (
          <button className="btn btn--ghost btn--micro gate-switch" type="button" disabled={pending} onClick={() => go('signin')}>
            Back to sign in
          </button>
        )}
      </form>
    </main>
  )
}
