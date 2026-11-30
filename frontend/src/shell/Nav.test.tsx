import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, vi } from 'vitest'
import { api } from '../api'
import { getUser, setUser, signOutOwed, signOutPaid } from '../auth'
import { reportOutcome } from '../offline/connection'
import { PARK_AFTER_SERVER_ERRORS, outbox } from '../offline/outbox'
import { getStore, memoryStore, setStore } from '../offline/store'
import Nav from './Nav'

vi.mock('../api', () => ({
  api: {
    auth: { logout: vi.fn().mockResolvedValue(undefined) },
  },
}))

const at = (path: string) => render(<MemoryRouter initialEntries={[path]}><Nav /></MemoryRouter>)

// the api is replaced whole here, so nothing pays a sign-out off: each test starts with none owed
afterEach(() => signOutPaid())

test('inside a course, Courses is the current page and says so to assistive tech', () => {
  at('/courses/2/study')
  const courses = screen.getByRole('link', { name: 'Courses' })
  expect(courses).toHaveClass('is-current')
  expect(courses).toHaveAttribute('aria-current', 'page')
  expect(courses).toHaveAttribute('href', '/')
})

test('Courses is the only place in the bar, with no Evaluation beside it', () => {
  at('/')
  expect(screen.getAllByRole('link')).toHaveLength(1)
  expect(screen.queryByRole('link', { name: 'Evaluation' })).not.toBeInTheDocument()
})

test('the signed-in account is named in the bar and can sign out from it', async () => {
  setUser('bryan')
  at('/courses/2/study')
  expect(screen.getByText('bryan')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  expect(api.auth.logout).toHaveBeenCalled()
  await waitFor(() => expect(getUser()).toBeNull())
  expect(screen.queryByText('bryan')).not.toBeInTheDocument()
})

test('signing out does not wait for the server: the account leaves this browser at once, and the sign-out is owed until the server has it', async () => {
  // the server is asleep, or there is no connection: the request never comes back
  vi.mocked(api.auth.logout).mockClear()
  vi.mocked(api.auth.logout).mockReturnValueOnce(new Promise(() => {}))
  setUser('bryan')
  at('/courses/2/study')

  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))

  expect(getUser()).toBeNull()
  expect(screen.queryByText('bryan')).not.toBeInTheDocument()
  expect(signOutOwed()).toBe(true)
  expect(api.auth.logout).toHaveBeenCalledTimes(1)
  signOutPaid()
})

test('signed out, the bar names nobody', () => {
  setUser(null)
  at('/')
  expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()
})

test('the bar carries no evaluation figures', () => {
  at('/')
  expect(screen.queryByText(/labeled|graded|agreement/)).not.toBeInTheDocument()
})

test('signing out takes what was saved for the account off this browser, and leaves another account\'s alone', async () => {
  setStore(memoryStore())
  await getStore().set('u:bryan:read:/api/courses/overview', { value: [], savedAt: 1 })
  await getStore().set('u:bryan:outbox', [])
  await getStore().set('u:ana:read:/api/courses/overview', { value: [], savedAt: 1 })
  setUser('bryan')
  at('/')

  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))

  await waitFor(async () => expect(await getStore().keys()).toEqual(['u:ana:read:/api/courses/overview']))
})

describe('signing out with answers that have not synced', () => {
  // bryan answered with no connection, so the answers are still in this browser's outbox
  async function waiting(answers: number) {
    for (let n = 0; n < answers; n++) {
      await outbox.enqueue({ kind: 'nav-test-answer', method: 'POST', path: '/api/study/answer', body: { n } })
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    setStore(memoryStore())
    setUser('bryan')
    reportOutcome('unreachable')
    outbox.register('nav-test-answer', { what: 'an answer' })
  })

  afterEach(async () => {
    setUser(null)
    await outbox.reload()
    reportOutcome('answered')
  })

  test('asks first, saying how many, and does not sign out yet', async () => {
    await waiting(3)
    at('/courses/2/study')

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))

    const ask = screen.getByRole('group', { name: '3 answers have not synced yet. Signing out now deletes them from this device.' })
    expect(ask).toHaveFocus()
    expect(api.auth.logout).not.toHaveBeenCalled()
    expect(getUser()).toBe('bryan')
  })

  test('staying keeps the account signed in and every answer where it was', async () => {
    await waiting(2)
    at('/')
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))

    await userEvent.click(screen.getByRole('button', { name: 'Stay signed in' }))

    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    expect(api.auth.logout).not.toHaveBeenCalled()
    expect(getUser()).toBe('bryan')
    expect(await getStore().get('u:bryan:outbox')).toHaveLength(2)
    expect(outbox.getState().writes).toBe(2)
  })

  test('signing out anyway signs out and takes them off this browser', async () => {
    await waiting(1)
    at('/')
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(screen.getByRole('group')).toHaveTextContent('1 answer has not synced yet. Signing out now deletes it from this device.')

    await userEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }))

    expect(api.auth.logout).toHaveBeenCalled()
    await waitFor(() => expect(getUser()).toBeNull())
    await waitFor(async () => expect(await getStore().keys()).toEqual([]))
  })

  test('answers that sync while it asks take the question away', async () => {
    await waiting(1)
    at('/')
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(screen.getByRole('group')).toBeInTheDocument()

    // the server's answer to a study answer is the attempt it saved, as JSON
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ id: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })))
    reportOutcome('answered')
    await outbox.drain()
    vi.unstubAllGlobals()

    await waitFor(() => expect(screen.queryByRole('group')).not.toBeInTheDocument())
    expect(getUser()).toBe('bryan')
  })

  test('an answer set aside because the server kept failing on it is asked about too: signing out deletes it', async () => {
    reportOutcome('answered')
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => (url === '/api/auth/me'
      ? new Response(JSON.stringify({ username: 'bryan' }), { status: 200, headers: { 'content-type': 'application/json' } })
      : new Response(null, { status: 500 }))))
    await waiting(1)
    for (let n = 0; n < PARK_AFTER_SERVER_ERRORS; n++) await outbox.drain()
    vi.unstubAllGlobals()
    expect(outbox.getState()).toMatchObject({ writes: 0, parked: [expect.anything()] })
    at('/')

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))

    expect(screen.getByRole('group')).toHaveTextContent('1 answer has not synced yet. Signing out now deletes it from this device.')
    expect(getUser()).toBe('bryan')
  })

  test('with nothing waiting, Sign out signs out at once', async () => {
    at('/')

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))

    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    expect(api.auth.logout).toHaveBeenCalled()
  })
})
