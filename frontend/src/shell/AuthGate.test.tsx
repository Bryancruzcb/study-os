import { useEffect } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { vi } from 'vitest'
import { api } from '../api'
import {
  LAST_USER_KEY, clearInvite, getInvite, getLastAccount, getUser, markAccountShown, markSignedOut, setUser, signOut, signOutOwed,
  signOutPaid, takeInviteFromLink,
} from '../auth'
import { ApiFailure, OFFLINE, SERVER_PROBLEM, WAKING } from '../errors'
import { reportOutcome } from '../offline/connection'
import { AUTH_RETRY_MS } from '../offline/timing'
import AuthGate from './AuthGate'

vi.mock('../api', () => ({
  api: {
    auth: {
      me: vi.fn(),
      config: vi.fn(),
      login: vi.fn(),
      signup: vi.fn(),
      forgotPassword: vi.fn(),
      resetPassword: vi.fn(),
      logout: vi.fn(),
    },
  },
}))

const auth = vi.mocked(api.auth)

// who is signed in is module state, so every test starts signed out with no invite
beforeEach(() => {
  signOutPaid()
  setUser(null)
  forgetLastAccount()
  clearInvite()
  reportOutcome('answered')
  // the count of checks, and any answer a test queued and did not use, start over
  auth.me.mockReset()
  auth.me.mockResolvedValue(null)
  auth.config.mockResolvedValue({ inviteRequired: false })
})

/* where the router stands, so a test can see which page a sign-in landed on */
function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>
}

const gate = (at = '/') => render(
  <MemoryRouter initialEntries={[at]}><AuthGate><p>the pages</p><Where /></AuthGate></MemoryRouter>)
const where = () => screen.getByTestId('where').textContent

function forgetLastAccount() {
  localStorage.removeItem(LAST_USER_KEY)
  markAccountShown(null)
}

test('a skeleton shows while the session is checked, then a signed-in account gets the pages', async () => {
  let answer: (name: string | null) => void = () => {}
  auth.me.mockReturnValue(new Promise<string | null>(resolve => { answer = resolve }))
  gate()
  expect(screen.getByText('Loading Study OS…')).toBeInTheDocument()
  expect(screen.queryByText('the pages')).not.toBeInTheDocument()
  expect(screen.queryByLabelText('Username')).not.toBeInTheDocument()

  await act(async () => answer('bryan'))
  expect(screen.getByText('the pages')).toBeInTheDocument()
  expect(screen.queryByText('Loading Study OS…')).not.toBeInTheDocument()
})

test('a remembered account gets the pages at once, before the server has said anything', () => {
  setUser('bryan')
  auth.me.mockReturnValue(new Promise<string | null>(() => {}))
  gate()
  expect(screen.getByText('the pages')).toBeInTheDocument()
})

describe('a check that gets no usable answer', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
  const retry = () => act(async () => { await vi.advanceTimersByTimeAsync(AUTH_RETRY_MS) })

  test.each([
    ['a network failure', () => new ApiFailure('offline', OFFLINE)],
    ['a timeout', () => new ApiFailure('waking', WAKING)],
    ['a server error', () => new ApiFailure('server', SERVER_PROBLEM, 500)],
  ])('with a remembered account, %s keeps the pages open and the gate keeps checking', async (_what, failure) => {
    setUser('bryan')
    auth.me.mockRejectedValue(failure())
    gate()
    await settle()
    expect(screen.getByText('the pages')).toBeInTheDocument()
    expect(screen.queryByLabelText('Username')).not.toBeInTheDocument()
    expect(getUser()).toBe('bryan')
    expect(auth.me).toHaveBeenCalledTimes(1)

    await retry()
    expect(auth.me).toHaveBeenCalledTimes(2)
    await retry()
    expect(auth.me).toHaveBeenCalledTimes(3)
    expect(screen.getByText('the pages')).toBeInTheDocument()
  })

  test('only the server\'s 401 signs a remembered account out, whenever it comes', async () => {
    setUser('bryan')
    auth.me.mockRejectedValueOnce(new ApiFailure('waking', WAKING)).mockImplementationOnce(async () => {
      // what api.auth.me does on a real 401
      markSignedOut()
      return null
    })
    gate()
    await settle()
    expect(screen.getByText('the pages')).toBeInTheDocument()

    await retry()
    expect(screen.queryByText('the pages')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Username')).toBeInTheDocument()
    expect(getUser()).toBeNull()

    // certain now, so the checking stops
    await retry()
    expect(auth.me).toHaveBeenCalledTimes(2)
  })

  test('with nobody remembered, the skeleton stays and the sign-in form waits for a real answer', async () => {
    reportOutcome('unreachable')
    auth.me.mockRejectedValueOnce(new ApiFailure('offline', OFFLINE)).mockResolvedValueOnce(null)
    gate()
    await settle()
    expect(screen.getByText('Loading Study OS…')).toBeInTheDocument()
    expect(screen.queryByLabelText('Username')).not.toBeInTheDocument()
    // offline is the banner's to explain, so the skeleton adds nothing
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    await retry()
    expect(screen.getByLabelText('Username')).toBeInTheDocument()
  })

  test('a server that answers with an error says so under the skeleton, and the check goes on', async () => {
    auth.me.mockRejectedValueOnce(new ApiFailure('server', SERVER_PROBLEM, 500)).mockResolvedValueOnce('bryan')
    gate()
    await settle()
    expect(screen.getByRole('status')).toHaveTextContent('Study OS hit a problem on the server. Trying again.')

    await retry()
    expect(screen.getByText('the pages')).toBeInTheDocument()
  })

  test('the check stops with the gate', async () => {
    setUser('bryan')
    auth.me.mockRejectedValue(new ApiFailure('offline', OFFLINE))
    const { unmount } = gate()
    await settle()
    unmount()
    await retry()
    expect(auth.me).toHaveBeenCalledTimes(1)
  })
})

test('the server naming a different account from the remembered one starts the pages over for it', async () => {
  setUser('bryan')
  auth.me.mockResolvedValue('ana')
  let mounts = 0
  function Page() {
    useEffect(() => { mounts += 1 }, [])
    return <p>the pages</p>
  }
  render(<MemoryRouter><AuthGate><Page /></AuthGate></MemoryRouter>)
  await waitFor(() => expect(getUser()).toBe('ana'))
  await waitFor(() => expect(mounts).toBe(2))
})

test('signed out, signing in brings the pages', async () => {
  const user = userEvent.setup()
  auth.login.mockResolvedValue('bryan')
  gate()
  await user.type(await screen.findByLabelText('Username'), 'Bryan')
  await user.type(screen.getByLabelText('Password'), 'correct horse')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))

  expect(auth.login).toHaveBeenCalledWith('Bryan', 'correct horse')
  expect(await screen.findByText('the pages')).toBeInTheDocument()
  expect(getUser()).toBe('bryan')
})

test('an invite link opens on Create account with the code filled in, and the code is used up', async () => {
  const user = userEvent.setup()
  auth.config.mockResolvedValue({ inviteRequired: true })
  auth.signup.mockResolvedValue('friend')
  window.history.replaceState(null, '', '/#invite=let-me-in')
  takeInviteFromLink()
  gate()

  expect(await screen.findByLabelText('Invite code')).toHaveValue('let-me-in')
  await user.type(screen.getByLabelText('Username'), 'friend')
  await user.type(screen.getByLabelText('Password'), 'correct horse')
  await user.click(screen.getByRole('button', { name: 'Create account' }))

  expect(auth.signup).toHaveBeenCalledWith('friend', 'correct horse', 'let-me-in')
  expect(await screen.findByText('the pages')).toBeInTheDocument()
  expect(getInvite()).toBeNull()
})

test('the sentence the server refused with is shown, and the pages stay down', async () => {
  const user = userEvent.setup()
  auth.signup.mockRejectedValue(new Error('That username is taken.'))
  gate()
  await user.click(await screen.findByRole('button', { name: 'Make an account' }))
  await user.type(screen.getByLabelText('Username'), 'bryan')
  await user.type(screen.getByLabelText('Password'), 'correct horse')
  await user.click(screen.getByRole('button', { name: 'Create account' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('That username is taken.')
  expect(screen.getByLabelText('Username')).toHaveValue('bryan')
  expect(screen.queryByText('the pages')).not.toBeInTheDocument()
})

test('a session that ends takes the pages down and brings the form back', async () => {
  auth.me.mockResolvedValue('bryan')
  gate()
  expect(await screen.findByText('the pages')).toBeInTheDocument()

  act(() => markSignedOut())
  expect(screen.queryByText('the pages')).not.toBeInTheDocument()
  expect(await screen.findByLabelText('Username')).toBeInTheDocument()
})

test('forgetting a password then setting a new one signs the account in', async () => {
  const user = userEvent.setup()
  auth.forgotPassword.mockResolvedValue('reset-token-one')
  auth.resetPassword.mockResolvedValue('bryan')
  gate()

  await user.click(await screen.findByRole('button', { name: 'Forgot password?' }))
  await user.type(screen.getByLabelText('Username'), 'Bryan')
  await user.click(screen.getByRole('button', { name: 'Continue' }))

  expect(auth.forgotPassword).toHaveBeenCalledWith('Bryan', '')
  expect(await screen.findByLabelText('New password')).toBeInTheDocument()
  await user.type(screen.getByLabelText('New password'), 'new password')
  await user.click(screen.getByRole('button', { name: 'Set new password' }))

  expect(auth.resetPassword).toHaveBeenCalledWith('reset-token-one', 'new password')
  expect(await screen.findByText('the pages')).toBeInTheDocument()
  expect(getUser()).toBe('bryan')
})

describe('a sign-out the server has not heard yet', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    signOutPaid()
    vi.useRealTimers()
  })

  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
  const retry = () => act(async () => { await vi.advanceTimersByTimeAsync(AUTH_RETRY_MS) })

  test('a reload while it is owed opens on the sign-in form, and the session still alive on the server is not used to sign back in', async () => {
    // bryan signed out with no connection; the page is opened again and the server can now be reached
    setUser('bryan')
    signOut()
    auth.me.mockResolvedValue('bryan')

    gate('/courses/1/study')
    await settle()

    expect(screen.getByLabelText('Username')).toBeInTheDocument()
    expect(screen.queryByText('the pages')).not.toBeInTheDocument()
    expect(getUser()).toBeNull()
    expect(auth.me).not.toHaveBeenCalled()
    expect(signOutOwed()).toBe(true)
  })

  test('a check that was still retrying when the account signed out does not sign it back in when the server answers', async () => {
    setUser('bryan')
    auth.me.mockRejectedValueOnce(new ApiFailure('offline', OFFLINE)).mockResolvedValue('bryan')
    gate()
    await settle()
    expect(screen.getByText('the pages')).toBeInTheDocument()

    // Sign out, offline: the logout does not reach the server
    act(() => signOut())
    expect(screen.getByLabelText('Username')).toBeInTheDocument()

    // the connection is back
    await retry()
    await retry()

    expect(screen.getByLabelText('Username')).toBeInTheDocument()
    expect(screen.queryByText('the pages')).not.toBeInTheDocument()
    expect(getUser()).toBeNull()
    // the checking stopped with the sign-out
    expect(auth.me).toHaveBeenCalledTimes(1)
  })

  test('a check already on its way when the account signed out is not believed when it lands', async () => {
    setUser('bryan')
    let answer: (name: string | null) => void = () => {}
    auth.me.mockReturnValue(new Promise<string | null>(resolve => { answer = resolve }))
    gate()
    await settle()

    act(() => signOut())
    // the sign-out reached the server after the check did, so the check still names the account
    signOutPaid()
    await act(async () => answer('bryan'))

    expect(getUser()).toBeNull()
    expect(screen.getByLabelText('Username')).toBeInTheDocument()
  })

  test('signing in from that form opens the pages again', async () => {
    vi.useRealTimers()
    setUser('bryan')
    signOut()
    auth.login.mockResolvedValue('bryan')
    const user = userEvent.setup()
    gate()

    await user.type(await screen.findByLabelText('Username'), 'bryan')
    await user.type(screen.getByLabelText('Password'), 'correct horse')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(await screen.findByText('the pages')).toBeInTheDocument()
  })
})

describe('where a sign-in lands', () => {
  async function signIn(name: string) {
    const user = userEvent.setup()
    auth.login.mockResolvedValue(name)
    await user.type(await screen.findByLabelText('Username'), name)
    await user.type(screen.getByLabelText('Password'), 'correct horse')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByText('the pages')
  }

  test('a different account from the one this browser last held lands on Home, not on the last account\'s page', async () => {
    markAccountShown('ana')
    gate('/courses/1/study')

    await signIn('bryan')

    expect(where()).toBe('/')
    expect(getLastAccount()).toBe('bryan')
  })

  test('a new account made on a browser that held another lands on Home too', async () => {
    markAccountShown('ana')
    const user = userEvent.setup()
    auth.signup.mockResolvedValue('friend')
    gate('/courses/1/quiz')

    await user.click(await screen.findByRole('button', { name: 'Make an account' }))
    await user.type(screen.getByLabelText('Username'), 'friend')
    await user.type(screen.getByLabelText('Password'), 'correct horse')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    await screen.findByText('the pages')

    expect(where()).toBe('/')
  })

  test('the same account signing in again stays where it was', async () => {
    markAccountShown('bryan')
    gate('/courses/1/study')

    await signIn('bryan')

    expect(where()).toBe('/courses/1/study')
  })

  test('the first account on this browser opens where the address points', async () => {
    gate('/courses/1/study')

    await signIn('bryan')

    expect(where()).toBe('/courses/1/study')
    expect(getLastAccount()).toBe('bryan')
  })

  test('the pages of the page it is leaving are never drawn for the new account', async () => {
    markAccountShown('ana')
    const seen: string[] = []
    function Page() {
      const { pathname } = useLocation()
      useEffect(() => { seen.push(pathname) }, [pathname])
      return <p>the pages</p>
    }
    auth.me.mockResolvedValue('bryan')
    render(<MemoryRouter initialEntries={['/courses/1/study']}><AuthGate><Page /></AuthGate></MemoryRouter>)

    await screen.findByText('the pages')

    expect(seen).toEqual(['/'])
  })
})
