import { vi } from 'vitest'
import { api } from './api'
import {
  LAST_USER_KEY, SIGN_OUT_KEY, USER_KEY, clearInvite, followOtherTabs, getInvite, getLastAccount, getUser, landsHome,
  markAccountShown, markSignedOut, onAuthChange, setUser, signOut, signOutOwed, signOutPaid, takeInviteFromLink,
} from './auth'
import { reportOutcome } from './offline/connection'
import { sessionEnded, settleSignOut } from './offline/signout'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  signOutPaid()
  reportOutcome('answered')
  setUser('bryan')
  clearInvite()
  document.cookie = 'XSRF-TOKEN=token%2Fone; path=/'
})
afterEach(() => {
  signOutPaid()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('an invite in the shared link is kept for the form and taken out of the address bar', () => {
  window.history.replaceState(null, '', '/#invite=let%20me%20in')

  takeInviteFromLink()

  expect(getInvite()).toBe('let me in')
  expect(window.location.hash).toBe('')
  clearInvite()
  expect(getInvite()).toBeNull()
})

test('a write carries the CSRF token from the cookie, and a read does not', async () => {
  const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(json({})))
  vi.stubGlobal('fetch', fetchMock)

  await api.dashboard(1)
  await api.retire(9)
  await api.upload(1, new File(['%PDF-'], 'deck.pdf'))

  const token = (call: number) =>
    new Headers((fetchMock.mock.calls[call][1] as RequestInit).headers).get('X-XSRF-TOKEN')
  expect(token(0)).toBeNull()
  expect(token(1)).toBe('token/one')
  expect(token(2)).toBe('token/one')
})

test('a 401 from any call signs the page out', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(new Response(null, { status: 401 }))))

  await expect(api.overview()).rejects.toThrow('Your sign-in ended. Sign in again.')
  expect(getUser()).toBeNull()
})

test('me says who is signed in, and null when nobody is', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockImplementationOnce(() => Promise.resolve(json({ username: 'bryan' })))
    .mockImplementationOnce(() => Promise.resolve(new Response(null, { status: 401 }))))

  await expect(api.auth.me()).resolves.toBe('bryan')
  await expect(api.auth.me()).resolves.toBeNull()
})

test('a refused sign-in throws the sentence the server wrote', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(() =>
    Promise.resolve(json({ error: 'Wrong username or password.' }, 401))))

  await expect(api.auth.login('bryan', 'wrong horse')).rejects.toThrow('Wrong username or password.')
})

test('forgetting a password posts the username and returns the reset token', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(() =>
    Promise.resolve(json({ resetToken: 'token-one' }))))

  await expect(api.auth.forgotPassword('Bryan', 'let-me-in')).resolves.toBe('token-one')
  const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
  expect(url).toBe('/api/auth/forgot-password')
  expect(JSON.parse((init as RequestInit).body as string)).toEqual({
    username: 'Bryan',
    inviteCode: 'let-me-in',
  })
})

test('a refused reset throws the sentence the server wrote', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(() =>
    Promise.resolve(json({ error: 'That reset code was not accepted.' }, 400))))

  await expect(api.auth.resetPassword('dead', 'new password')).rejects.toThrow(
    'That reset code was not accepted.')
})

test('the signed-in account is remembered in this browser, and forgotten when it signs out or the session ends', () => {
  setUser('bryan')
  expect(localStorage.getItem(USER_KEY)).toBe('bryan')

  markSignedOut()
  expect(localStorage.getItem(USER_KEY)).toBeNull()
})

test('the next visit starts with the remembered account, before the server has said anything', async () => {
  localStorage.setItem(USER_KEY, 'bryan')
  vi.resetModules()
  const nextVisit = await import('./auth')
  expect(nextVisit.getUser()).toBe('bryan')

  localStorage.removeItem(USER_KEY)
  vi.resetModules()
  expect((await import('./auth')).getUser()).toBeNull()
})

test('a call that fails without a 401 leaves the account signed in', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
  await expect(api.auth.me()).rejects.toThrow()
  expect(getUser()).toBe('bryan')

  vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(new Response(null, { status: 500 }))))
  await expect(api.auth.me()).rejects.toThrow()
  expect(getUser()).toBe('bryan')
})

describe('signing out', () => {
  const urls = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([url]) => url as string)

  test('signs the account out of this browser at once, and remembers that the server is owed the sign-out', () => {
    signOut()
    expect(getUser()).toBeNull()
    expect(localStorage.getItem(USER_KEY)).toBeNull()
    expect(signOutOwed()).toBe(true)
    expect(localStorage.getItem(SIGN_OUT_KEY)).not.toBeNull()
  })

  test.each([
    [200, true], [204, true], [401, true],
    // not the server ending the session: its filter turned the request down, or it failed
    [403, false], [500, false], [502, false], [503, false],
  ])('an answer of %i to the sign-out means the session is over: %s', (status, over) => {
    expect(sessionEnded(status)).toBe(over)
  })

  test('the server taking the sign-out pays it off', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(null, { status: 204 })))
    signOut()

    await expect(settleSignOut()).resolves.toBe(true)

    expect(urls()).toEqual(['/api/auth/logout'])
    expect(signOutOwed()).toBe(false)
  })

  test.each([
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a server error', () => Promise.resolve(new Response(null, { status: 500 }))],
    ['the host answering for a sleeping server', () => Promise.resolve(new Response(null, { status: 503 }))],
  ])('with %s the sign-out stays owed', async (_what, answer) => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(answer))
    signOut()

    await expect(settleSignOut()).resolves.toBe(false)

    expect(signOutOwed()).toBe(true)
    expect(getUser()).toBeNull()
  })

  test('with nothing owed, nothing is sent', async () => {
    vi.stubGlobal('fetch', vi.fn())
    await expect(settleSignOut()).resolves.toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })

  test('a sign-out turned down for want of the token asks who is signed in, which plants it, and goes once more', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(async () => new Response(null, { status: 403 }))
      .mockImplementationOnce(async () => json({ username: 'bryan' }))
      .mockImplementationOnce(async () => new Response(null, { status: 204 })))
    signOut()

    await expect(settleSignOut()).resolves.toBe(true)

    expect(urls()).toEqual(['/api/auth/logout', '/api/auth/me', '/api/auth/logout'])
    // the account the server named is not signed back in by that question
    expect(getUser()).toBeNull()
  })

  test('two askers share one request', async () => {
    let land: (res: Response) => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { land = resolve })))
    signOut()
    const first = settleSignOut()
    const second = settleSignOut()
    land(new Response(null, { status: 204 }))
    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test('a sign-in in another tab ends the debt here too, so this tab never sends a sign-out that would end the new session', async () => {
    vi.stubGlobal('fetch', vi.fn())
    signOut()
    expect(signOutOwed()).toBe(true)

    // the other tab signed an account in, which pays the sign-out off in the storage both share
    localStorage.removeItem(SIGN_OUT_KEY)

    expect(signOutOwed()).toBe(false)
    await expect(settleSignOut()).resolves.toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })

  test('the next visit starts signed out while the sign-out is owed, whatever else is remembered', async () => {
    signOut()
    localStorage.setItem(USER_KEY, 'bryan')
    vi.resetModules()
    const nextVisit = await import('./auth')
    expect(nextVisit.getUser()).toBeNull()
    expect(nextVisit.signOutOwed()).toBe(true)
    localStorage.removeItem(USER_KEY)
  })

  test('signing in sends the sign-out that is owed first, so it cannot end the new session, and then nothing is owed', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(async () => new Response(null, { status: 204 }))
      .mockImplementationOnce(async () => json({ username: 'ana' })))
    signOut()

    await expect(api.auth.login('ana', 'correct horse')).resolves.toBe('ana')

    expect(urls()).toEqual(['/api/auth/logout', '/api/auth/login'])
    expect(signOutOwed()).toBe(false)
  })

  test('a sign-in that succeeds starts a new session, so a sign-out that could not be sent before it is no longer owed', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(async () => new Response(null, { status: 500 }))
      .mockImplementationOnce(async () => json({ username: 'ana' })))
    signOut()

    await expect(api.auth.login('ana', 'correct horse')).resolves.toBe('ana')

    expect(signOutOwed()).toBe(false)
  })

  test('a refused sign-in leaves the sign-out owed', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(async () => new Response(null, { status: 500 }))
      .mockImplementationOnce(async () => json({ error: 'Wrong username or password.' }, 401)))
    signOut()

    await expect(api.auth.login('ana', 'wrong horse')).rejects.toThrow('Wrong username or password.')

    expect(signOutOwed()).toBe(true)
  })
})

describe('an account that changes in another tab', () => {
  const fromAnotherTab = (name: string | null) => {
    if (name === null) localStorage.removeItem(USER_KEY)
    else localStorage.setItem(USER_KEY, name)
    window.dispatchEvent(new StorageEvent('storage', { key: USER_KEY, newValue: name }))
  }

  test('is followed here: the page stops acting as the account that left', () => {
    const heard = vi.fn()
    const stopHearing = onAuthChange(heard)
    const stop = followOtherTabs()

    fromAnotherTab('ana')
    expect(getUser()).toBe('ana')
    expect(heard).toHaveBeenCalledTimes(1)

    fromAnotherTab(null)
    expect(getUser()).toBeNull()
    expect(heard).toHaveBeenCalledTimes(2)

    stop()
    stopHearing()
  })

  test('a change to something else in storage, or one that changes nothing, is not news', () => {
    const heard = vi.fn()
    const stopHearing = onAuthChange(heard)
    const stop = followOtherTabs()

    window.dispatchEvent(new StorageEvent('storage', { key: 'studyos.theme', newValue: 'dark' }))
    fromAnotherTab('bryan')
    expect(heard).not.toHaveBeenCalled()
    expect(getUser()).toBe('bryan')

    stop()
    stopHearing()
  })

  test('once it stops following, the other tab is not heard', () => {
    const stop = followOtherTabs()
    stop()
    fromAnotherTab('ana')
    expect(getUser()).toBe('bryan')
    localStorage.setItem(USER_KEY, 'bryan')
  })
})

describe('where a sign-in lands', () => {
  test('on Home when the account is not the one this browser last held, and where it was otherwise', () => {
    expect(landsHome('ana', 'bryan')).toBe(true)
    expect(landsHome('bryan', 'bryan')).toBe(false)
    // the first account on this browser: a shared link opens where it points
    expect(landsHome(null, 'bryan')).toBe(false)
  })

  test('the last account shown is remembered across visits, and through a sign-out', async () => {
    markAccountShown('bryan')
    expect(getLastAccount()).toBe('bryan')
    expect(localStorage.getItem(LAST_USER_KEY)).toBe('bryan')

    signOut()
    expect(getLastAccount()).toBe('bryan')

    vi.resetModules()
    expect((await import('./auth')).getLastAccount()).toBe('bryan')
  })
})
