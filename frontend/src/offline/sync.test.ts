import { afterEach, beforeEach, vi } from 'vitest'
import { USER_KEY, getUser, setUser, signOut, signOutOwed, signOutPaid } from '../auth'
import { newRun } from '../mock'
import { loadRun, saveRun } from '../mockRun'
import { ApiFailure } from '../errors'
import { getConnection, reportOutcome } from './connection'
import { onFresh } from './fresh'
import { readKeys } from './keys'
import { outbox } from './outbox'
import { packKey, packReads, setOpenCourse } from './pack'
import { getStaleSince, read, resetStale, savedCopy } from './saved'
import { getStore, memoryStore, setStore } from './store'
import { forgetAccount, startSync } from './sync'
import { OUTBOX_RETRY_MS, PACK_SETTLE_MS, PING_RETRY_MS, SIGN_OUT_RETRY_MS, STALE_RETRY_MS } from './timing'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const noNetwork = () => vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
const flush = () => vi.advanceTimersByTimeAsync(0)

let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  setStore(memoryStore())
  setUser(null)
  reportOutcome('answered')
  resetStale()
  outbox.register('test-answer', { what: 'an answer' })
  stop = () => {}
})

afterEach(async () => {
  stop()
  setOpenCourse(null)
  signOutPaid()
  setUser(null)
  await outbox.reload()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

test('signing in clears every other account\'s saved data and keeps this account\'s', async () => {
  await getStore().set('u:ana:read:/api/courses/overview', { value: ['ana\'s'], savedAt: 1 })
  await getStore().set('u:bryan:read:/api/courses/overview', { value: ['bryan\'s'], savedAt: 1 })
  stop = startSync()

  setUser('bryan')
  await flush()

  expect(await getStore().keys()).toEqual(['u:bryan:read:/api/courses/overview'])
})

test('signing out forgets the account\'s saved reads and waiting writes; a session the server ended keeps them', async () => {
  vi.stubGlobal('fetch', noNetwork())
  stop = startSync()
  setUser('bryan')
  await flush()
  await read('/api/courses/overview', async () => ['CS 149'])
  await outbox.enqueue({ kind: 'test-answer', method: 'POST', path: '/api/study/answer', body: { n: 1 } })
  await outbox.drain()

  // the server's 401: the page forgets who is signed in, the browser keeps the data
  setUser(null)
  await flush()
  expect((await getStore().keys()).filter(key => key.startsWith('u:bryan:'))).toHaveLength(2)
  expect(outbox.getState().writes).toBe(0)

  setUser('bryan')
  await flush()
  expect(outbox.getState().writes).toBe(1)

  // Sign out
  setUser(null)
  await forgetAccount('bryan')
  expect(await getStore().keys()).toEqual([])
})

/* bryan answered while offline, and the page was closed before the answer could be sent */
async function leaveOneWriteWaiting() {
  vi.stubGlobal('fetch', noNetwork())
  setUser('bryan')
  await outbox.enqueue({ kind: 'test-answer', method: 'POST', path: '/api/study/answer', body: { n: 1 } })
  await outbox.drain()
  setUser(null)
}

test('a mock exam left in progress goes the same way: with its account on sign-out, and when another signs in', async () => {
  localStorage.clear()
  saveRun('bryan', newRun('a', 4, [1, 2], 30, 1_000))
  saveRun('ana', newRun('b', 4, [1, 2], 30, 1_000))
  stop = startSync()

  setUser('bryan')
  await flush()
  expect(loadRun('ana', 4)).toBeNull()
  expect(loadRun('bryan', 4)).not.toBeNull()

  // a session the server ended keeps the sitting for the next sign-in
  setUser(null)
  await flush()
  expect(loadRun('bryan', 4)).not.toBeNull()

  await forgetAccount('bryan')
  expect(loadRun('bryan', 4)).toBeNull()
})

test("an account's waiting writes are loaded and sent when it signs in", async () => {
  await leaveOneWriteWaiting()
  const fetchMock = vi.fn().mockImplementation(async () => json({}))
  vi.stubGlobal('fetch', fetchMock)
  reportOutcome('answered')
  stop = startSync()

  setUser('bryan')
  await flush()

  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/study/answer'])
  expect(outbox.getState().writes).toBe(0)
})

test('while the server cannot be reached they wait, and go out when the connection comes back', async () => {
  await leaveOneWriteWaiting()
  const fetchMock = noNetwork()
  vi.stubGlobal('fetch', fetchMock)
  stop = startSync()
  setUser('bryan')
  await flush()
  expect(getConnection()).toBe('offline')
  expect(outbox.getState().writes).toBe(1)
  // nothing is sent while offline: only the ping is asked
  expect(fetchMock.mock.calls.every(([url]) => url === '/api/ping')).toBe(true)

  fetchMock.mockImplementation(async () => json({}))
  await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
  await flush()

  expect(getConnection()).toBe('online')
  expect(fetchMock.mock.calls.map(([url]) => url)).toContain('/api/study/answer')
  expect(outbox.getState().writes).toBe(0)
})

test('a write the server could not take yet is tried again on the interval while online', async () => {
  const fetchMock = vi.fn().mockImplementation(async () => new Response(null, { status: 500 }))
  vi.stubGlobal('fetch', fetchMock)
  stop = startSync()
  setUser('bryan')
  await flush()
  await outbox.enqueue({ kind: 'test-answer', method: 'POST', path: '/api/study/answer', body: { n: 1 } })
  await outbox.drain()
  expect(outbox.getState()).toMatchObject({ writes: 1, stalled: true })
  const tries = fetchMock.mock.calls.length

  fetchMock.mockImplementation(async () => json({}))
  await vi.advanceTimersByTimeAsync(OUTBOX_RETRY_MS)
  await flush()

  expect(fetchMock.mock.calls.length).toBe(tries + 1)
  expect(outbox.getState().writes).toBe(0)
})

test('when the connection comes back, a saved copy that stood in is asked for again and the answer announced', async () => {
  stop = startSync()
  setUser('bryan')
  await flush()
  await read('/api/courses/overview', async () => ['old'])
  vi.stubGlobal('fetch', noNetwork())
  const load = vi.fn<() => Promise<string[]>>()
    .mockRejectedValueOnce(new ApiFailure('offline', 'no answer'))
    .mockResolvedValueOnce(['new'])
  reportOutcome('unreachable')
  await expect(read('/api/courses/overview', load)).resolves.toEqual(['old'])
  expect(getStaleSince()).not.toBeNull()
  const heard = vi.fn()
  const unhear = onFresh('/api/courses/overview', heard)

  reportOutcome('answered')
  await flush()

  expect(heard).toHaveBeenCalledExactlyOnceWith(['new'])
  expect(getStaleSince()).toBeNull()
  expect((await savedCopy('/api/courses/overview'))?.value).toEqual(['new'])
  unhear()
})

test('a copy shown because the server answered with an error is asked for again on a timer', async () => {
  stop = startSync()
  setUser('bryan')
  await flush()
  await read('/api/dashboard?courseId=1', async () => ({ dueToday: 1 }))
  const load = vi.fn<() => Promise<{ dueToday: number }>>()
    .mockRejectedValueOnce(new ApiFailure('server', 'a problem on the server', 500))
    .mockResolvedValueOnce({ dueToday: 2 })
  await read('/api/dashboard?courseId=1', load)
  expect(getStaleSince()).not.toBeNull()
  const heard = vi.fn()
  const unhear = onFresh('/api/dashboard?courseId=1', heard)

  await vi.advanceTimersByTimeAsync(STALE_RETRY_MS)

  expect(heard).toHaveBeenCalledExactlyOnceWith({ dueToday: 2 })
  expect(getStaleSince()).toBeNull()
  unhear()
})

describe('a sign-out the server did not hear', () => {
  const logouts = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.filter(([url]) => url === '/api/auth/logout').length

  test('made with no connection, it is sent as soon as the server can be reached, and then it is owed no more', async () => {
    const fetchMock = noNetwork()
    vi.stubGlobal('fetch', fetchMock)
    stop = startSync()
    setUser('bryan')
    await flush()
    reportOutcome('unreachable')

    signOut()
    await flush()
    expect(signOutOwed()).toBe(true)

    // offline for a while: nothing ends the debt
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS * 3)
    expect(signOutOwed()).toBe(true)

    fetchMock.mockImplementation(async (url: string) => (url === '/api/ping' ? json({}) : new Response(null, { status: 204 })))
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
    await flush()

    expect(getConnection()).toBe('online')
    expect(signOutOwed()).toBe(false)
    expect(getUser()).toBeNull()
  })

  test('owed from an earlier visit, it is sent when this one starts, without anyone pressing anything', async () => {
    setUser('bryan')
    signOut()
    const fetchMock = vi.fn().mockImplementation(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)

    stop = startSync()
    await flush()

    expect(logouts(fetchMock)).toBe(1)
    expect(signOutOwed()).toBe(false)
  })

  test('a server that answers it with an error is asked again on a timer until it takes it', async () => {
    setUser('bryan')
    signOut()
    const fetchMock = vi.fn().mockImplementation(async () => new Response(null, { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    stop = startSync()
    await flush()
    expect(signOutOwed()).toBe(true)

    await vi.advanceTimersByTimeAsync(SIGN_OUT_RETRY_MS)
    expect(logouts(fetchMock)).toBe(2)
    expect(signOutOwed()).toBe(true)

    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }))
    await vi.advanceTimersByTimeAsync(SIGN_OUT_RETRY_MS)
    await flush()
    expect(signOutOwed()).toBe(false)

    // paid: nothing more is sent
    const sent = logouts(fetchMock)
    await vi.advanceTimersByTimeAsync(SIGN_OUT_RETRY_MS * 3)
    expect(logouts(fetchMock)).toBe(sent)
  })

  test('after sync is stopped it is not sent', async () => {
    setUser('bryan')
    signOut()
    const fetchMock = vi.fn().mockImplementation(async () => new Response(null, { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    stop = startSync()
    await flush()
    stop()
    stop = () => {}
    const sent = logouts(fetchMock)

    await vi.advanceTimersByTimeAsync(SIGN_OUT_RETRY_MS * 3)

    expect(logouts(fetchMock)).toBe(sent)
  })
})

test('an account that changes in another tab is followed: this tab stops saving under the old name', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => json(['a course'])))
  stop = startSync()
  setUser('alice')
  await flush()

  // in the other tab alice signs out and bob signs in; the session cookie is shared
  localStorage.setItem(USER_KEY, 'bob')
  window.dispatchEvent(new StorageEvent('storage', { key: USER_KEY, newValue: 'bob' }))
  await flush()
  await read('/api/courses/overview', async () => ['bob\'s course'])

  expect(getUser()).toBe('bob')
  expect(await getStore().keys()).toEqual(['u:bob:read:/api/courses/overview'])
})

test('after it is stopped, nothing follows the account or the connection', async () => {
  await getStore().set('u:ana:read:/k', { value: 1, savedAt: 1 })
  startSync()()
  setUser('bryan')
  await flush()
  expect(await getStore().keys()).toEqual(['u:ana:read:/k'])
})

describe('the course on screen is saved for offline use', () => {
  const course = { id: 1, concepts: 39, questions: 139 }
  const asked = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.map(([url]) => url as string).filter(url => url !== '/api/ping')

  async function signedIn(fetchMock: ReturnType<typeof vi.fn>) {
    vi.stubGlobal('fetch', fetchMock)
    stop = startSync()
    setUser('bryan')
    await flush()
  }

  test('a moment after it opens, one read after another, and the course is noted as saved', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json([]))
    await signedIn(fetchMock)

    setOpenCourse(course)
    await vi.advanceTimersByTimeAsync(PACK_SETTLE_MS - 1)
    expect(asked(fetchMock)).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await flush()

    expect(asked(fetchMock)).toEqual(packReads(1))
    expect(await getStore().get(packKey('bryan', 1))).toMatchObject({ concepts: 39, questions: 139 })
    expect((await savedCopy(readKeys.reviews(1)))?.value).toEqual([])
  })

  test('a course passed through within the wait is never fetched', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json([]))
    await signedIn(fetchMock)

    setOpenCourse(course)
    await vi.advanceTimersByTimeAsync(PACK_SETTLE_MS / 2)
    setOpenCourse(null)
    await vi.advanceTimersByTimeAsync(PACK_SETTLE_MS * 2)

    expect(asked(fetchMock)).toEqual([])
  })

  test('once saved, opening it again within the hour fetches nothing, and a bank that changed fetches it again', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json([]))
    await signedIn(fetchMock)
    setOpenCourse(course)
    await vi.advanceTimersByTimeAsync(PACK_SETTLE_MS)
    await flush()
    fetchMock.mockClear()

    setOpenCourse(null)
    setOpenCourse(course)
    await vi.advanceTimersByTimeAsync(PACK_SETTLE_MS)
    await flush()
    expect(asked(fetchMock)).toEqual([])

    // a lecture was ingested: the overview's counts moved, and the course shell said so
    setOpenCourse({ ...course, questions: 150 })
    await vi.advanceTimersByTimeAsync(PACK_SETTLE_MS)
    await flush()
    expect(asked(fetchMock)).toEqual(packReads(1))
  })

  test('with no connection nothing is fetched, and the pack is made when the connection comes back', async () => {
    const fetchMock = noNetwork()
    await signedIn(fetchMock)
    reportOutcome('unreachable')
    setOpenCourse(course)
    await vi.advanceTimersByTimeAsync(PACK_SETTLE_MS)
    await flush()
    expect(asked(fetchMock)).toEqual([])

    fetchMock.mockImplementation(async () => json([]))
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS + PACK_SETTLE_MS)
    await flush()

    expect(getConnection()).toBe('online')
    expect(asked(fetchMock)).toEqual(packReads(1))
  })

  test('while a write is still waiting to sync it is put off, and made once the write has gone', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => (url === '/api/study/answer'
      ? new Response(null, { status: 500 }) : json([])))
    await signedIn(fetchMock)
    await outbox.enqueue({ kind: 'test-answer', method: 'POST', path: '/api/study/answer', body: { n: 1 } })
    await outbox.drain()
    expect(outbox.getState()).toMatchObject({ writes: 1, stalled: true })

    setOpenCourse(course)
    await vi.advanceTimersByTimeAsync(PACK_SETTLE_MS)
    await flush()
    expect(asked(fetchMock).filter(url => url !== '/api/study/answer')).toEqual([])

    fetchMock.mockImplementation(async () => json([]))
    await vi.advanceTimersByTimeAsync(OUTBOX_RETRY_MS + PACK_SETTLE_MS)
    await flush()

    expect(outbox.getState().writes).toBe(0)
    expect(asked(fetchMock).filter(url => url !== '/api/study/answer')).toEqual(packReads(1))
  })

  test('a read of the pack that is held past its limit ends that pack, and does not start it over and over', async () => {
    // every answer comes at once but the reviews, which never arrive: a big answer on a slow line
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => (url === readKeys.reviews(1)
      ? new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')))
      })
      : Promise.resolve(json([]))))
    await signedIn(fetchMock)
    setOpenCourse(course)

    await vi.advanceTimersByTimeAsync(10 * 60_000)

    // one pack, cut short at the reviews
    expect(asked(fetchMock)).toEqual(packReads(1).slice(0, packReads(1).indexOf(readKeys.reviews(1)) + 1))
    // a slow answer to a background read says nothing about the server
    expect(getConnection()).toBe('online')
    expect(await getStore().get(packKey('bryan', 1))).toBeUndefined()
  })

  test('signing out takes the note with the rest, so the next account starts unsaved', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json([]))
    await signedIn(fetchMock)
    setOpenCourse(course)
    await vi.advanceTimersByTimeAsync(PACK_SETTLE_MS)
    await flush()
    expect(await getStore().get(packKey('bryan', 1))).toBeDefined()

    setUser(null)
    await forgetAccount('bryan')

    expect(await getStore().keys()).toEqual([])
  })

  test('after sync is stopped, an open course is not fetched', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json([]))
    await signedIn(fetchMock)
    setOpenCourse(course)
    stop()
    stop = () => {}

    await vi.advanceTimersByTimeAsync(PACK_SETTLE_MS * 2)

    expect(asked(fetchMock)).toEqual([])
  })
})
