import { afterEach, beforeEach, vi } from 'vitest'
import { api } from './api'
import { setUser, signOut, signOutOwed, signOutPaid } from './auth'
import { ApiFailure, NEEDS_CONNECTION, NEEDS_SERVER, OFFLINE, SERVER_PROBLEM, WAKING, failureKind } from './errors'
import { getConnection, reportOutcome } from './offline/connection'
import { onFresh } from './offline/fresh'
import { readKeys } from './offline/keys'
import { PARK_AFTER_SERVER_ERRORS, browserTabs, createOutbox, outbox } from './offline/outbox'
import { clearOtherAccounts, clearSaved, getStaleSince, resetStale, savedCopy } from './offline/saved'
import { followStore, getStore, memoryStore, setStore } from './offline/store'
import { sendQueued } from './offline/transport'
import { ANSWER_MAX_CHARS } from './study'
import { READ_TIMEOUT_MS, STALE_GRACE_MS, WRITE_TIMEOUT_MS } from './offline/timing'

function answer(body: string, status: number, type = 'application/json') {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
    new Response(body, { status, headers: { 'content-type': type } })))
}

let debug: ReturnType<typeof vi.spyOn>

// the connection, the signed-in account and the store are module state, so every test starts
// online, signed out and with nothing saved
beforeEach(() => {
  debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  reportOutcome('answered')
  setUser(null)
  setStore(memoryStore())
  resetStale()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// The vite dev server answers an unproxied /api path with index.html and a 200. Parsing
// that as JSON reports "Unexpected token '<'", which sends you looking in the wrong place.
test('a 200 that is not JSON names the proxy in the console and shows the page a plain sentence', async () => {
  answer('<!doctype html><html></html>', 200, 'text/html')

  await expect(api.dashboard(1)).rejects.toThrow(SERVER_PROBLEM)
  expect(String(debug.mock.calls[0][0])).toMatch(/not JSON.*proxied/)
})

test('a JSON body still parses', async () => {
  answer(JSON.stringify({ dueToday: 3, concepts: [] }), 200)

  await expect(api.dashboard(1)).resolves.toMatchObject({ dueToday: 3 })
})

test('a refusal carries the server\'s own sentence', async () => {
  answer(JSON.stringify({ error: 'Pick at least one concept.' }), 400)

  await expect(api.generateMore(1, { conceptIds: [], count: 5, types: 'MC' }))
    .rejects.toThrow('Pick at least one concept.')
})

test('a failure without a sentence gets one for its status, and the status and URL stay off the page', async () => {
  answer('', 404, 'text/plain')

  const failed = await api.quizProgress(1).catch((e: unknown) => e)
  expect(failed).toBeInstanceOf(Error)
  expect((failed as Error).message).toBe('That isn\'t there any more. It may have been deleted.')
  expect((failed as Error).message).not.toMatch(/404|\/api/)
  expect(debug).toHaveBeenCalledWith('404 /api/courses/1/quiz/progress')
})

test('a server error page becomes the server sentence', async () => {
  answer('<html>Bad Gateway</html>', 502, 'text/html')

  await expect(api.dashboard(1)).rejects.toThrow(SERVER_PROBLEM)
})

test('no answer at all says the server cannot be reached', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

  await expect(api.overview()).rejects.toThrow(OFFLINE)
})

test('a refused sign-in shows the form\'s sentence', async () => {
  answer(JSON.stringify({ error: 'Wrong username or password.' }), 401)

  await expect(api.auth.login('bryan', 'nope')).rejects.toThrow('Wrong username or password.')
})

test('a refused photo set carries the server\'s sentence, and a 413 says to split the set', async () => {
  const photo = new File(['x'], 'IMG_1.jpg', { type: 'image/jpeg' })
  answer(JSON.stringify({ error: 'Send at least two photos.' }), 400)
  await expect(api.uploadPhotos(1, 'Board', [photo])).rejects.toThrow('Send at least two photos.')

  answer('', 413, 'text/plain')
  await expect(api.uploadPhotos(1, 'Board', [photo, photo])).rejects.toThrow(/two smaller sets/)
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('how a call can fail, for code that has to choose what happens next', () => {
  test('no answer at all is offline', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    const failed = await api.overview().catch((e: unknown) => e)
    expect(failed).toBeInstanceOf(ApiFailure)
    expect(failureKind(failed)).toBe('offline')
    expect(getConnection()).toBe('offline')
  })

  test('the host\'s 503 while the service starts is waking', async () => {
    answer('<html>Application loading</html>', 503, 'text/html')
    const failed = await api.overview().catch((e: unknown) => e)
    expect(failureKind(failed)).toBe('waking')
    expect((failed as Error).message).toBe(WAKING)
    expect(getConnection()).toBe('waking')
  })

  test.each([
    [500, 'server'], [502, 'server'], [400, 'refused'], [404, 'refused'], [401, 'signed-out'],
  ] as const)('a %i is %s', async (code, kind) => {
    answer('', code, 'text/plain')
    expect(failureKind(await api.dashboard(1).catch((e: unknown) => e))).toBe(kind)
    // the server itself answered, so the connection is fine
    expect(getConnection()).toBe('online')
  })

  test('anything that is not a failed call has no kind', () => {
    expect(failureKind(new Error('a bug'))).toBeNull()
    expect(failureKind('text')).toBeNull()
  })
})

describe('timeouts', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  /* a request the host holds open: it ends only when its signal aborts */
  const held = () => vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  }))

  test('a read held open past its timeout is given up as waking', async () => {
    vi.stubGlobal('fetch', held())
    const failed = api.dashboard(1).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1)
    expect(getConnection()).toBe('online')
    await vi.advanceTimersByTimeAsync(1)

    expect(failureKind(await failed)).toBe('waking')
    expect(getConnection()).toBe('waking')
  })

  test('an upload and question generation are never timed out', async () => {
    const fetchMock = held()
    vi.stubGlobal('fetch', fetchMock)
    const upload = vi.fn()
    const generate = vi.fn()
    api.upload(1, new File(['%PDF-'], 'deck.pdf')).catch(upload)
    api.generateMore(1, { conceptIds: [1], count: 5, types: 'MC' }).catch(generate)
    api.uploadPhotos(1, 'Board', [new File(['x'], 'IMG_1.jpg', { type: 'image/jpeg' })]).catch(upload)

    await vi.advanceTimersByTimeAsync(60 * 60_000)

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(upload).not.toHaveBeenCalled()
    expect(generate).not.toHaveBeenCalled()
  })

  test('a study answer waits for the grader far longer than an ordinary write', async () => {
    vi.stubGlobal('fetch', held())
    const graded = vi.fn()
    const retired = vi.fn()
    api.answer({ questionId: 1, answerText: 'because' }).catch(graded)
    api.retire(9).catch(retired)

    await vi.advanceTimersByTimeAsync(60_000)

    expect(retired).toHaveBeenCalled()
    expect(graded).not.toHaveBeenCalled()
  })

  test('a pick, and a written answer the student marked, call no grader, so they give up as soon as any write', async () => {
    vi.stubGlobal('fetch', held())
    const picked = vi.fn()
    const marked = vi.fn()
    api.answer({ questionId: 1, answerIndex: 2 }).catch(picked)

    await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS)
    expect(picked).toHaveBeenCalled()

    // the timeout put the app in waking, where a write is not sent at all; the server answers again
    reportOutcome('answered')
    api.answer({ questionId: 2, answerText: 'because', selfCorrect: true }).catch(marked)
    await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS)
    expect(marked).toHaveBeenCalled()
  })
})

describe('a study answer', () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

  test('goes to the server with an id of its own beside what was asked to be sent', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json({ id: 1, verdict: 'CORRECT', score: 1, feedback: null, answerKey: '3' }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(api.answer({ questionId: 9, answerIndex: 2 })).resolves.toMatchObject({ id: 1, verdict: 'CORRECT' })
    await api.answer({ questionId: 10, answerText: 'SYN', selfCorrect: false })

    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string))
    expect(bodies[0]).toEqual({ questionId: 9, answerIndex: 2, clientId: expect.stringMatching(UUID) })
    expect(bodies[1]).toEqual({ questionId: 10, answerText: 'SYN', selfCorrect: false, clientId: expect.stringMatching(UUID) })
    expect(bodies[1].clientId).not.toBe(bodies[0].clientId)
  })

  test('a written answer longer than the server keeps is cut to what it keeps, sent or queued', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json({ id: 1, verdict: 'CORRECT', score: 1, feedback: null, answerKey: null }))
    vi.stubGlobal('fetch', fetchMock)
    setUser('bryan')
    const long = 'x'.repeat(ANSWER_MAX_CHARS + 1)

    await api.answer({ questionId: 10, answerText: long, selfCorrect: true })
    const sent = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)
    expect(sent.answerText).toHaveLength(ANSWER_MAX_CHARS)

    reportOutcome('unreachable')
    await api.queueAnswer(1, 2, { questionId: 11, answerText: long, selfCorrect: false })
    const [queued] = await outbox.queued('study-answer')
    expect((queued.body as { answerText: string }).answerText).toHaveLength(ANSWER_MAX_CHARS)
    setUser(null)
    await outbox.reload()
  })

  test('an answer queued here and sent by another tab still tells the page that waits on it here', async () => {
    setUser('bryan')
    reportOutcome('unreachable')
    const attempt = { id: 7, verdict: 'CORRECT', score: 1, feedback: null, answerKey: '3' }
    const queued = await api.queueAnswer(1, 1, { questionId: 9, answerIndex: 2 })
    const settled = vi.fn()
    void queued.settled.then(settled)

    // the other tab: the same store, the same channel, and its drain gets to the queue first
    const otherTab = createOutbox({
      store: followStore, user: () => 'bryan', send: sendQueued, now: Date.now, newId: () => crypto.randomUUID(),
      tabs: browserTabs('studyos-outbox'),
    })
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => json(attempt)))
    await otherTab.drain()

    await vi.waitFor(() => expect(settled).toHaveBeenCalledExactlyOnceWith({ sent: true, attempt }))
    expect(outbox.getState().writes).toBe(0)
    setUser(null)
    await outbox.reload()
  })

  test('with no connection it is turned down before it is sent, and the outbox takes it instead', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    setUser('bryan')
    reportOutcome('unreachable')

    await expect(api.answer({ questionId: 9, answerIndex: 2 })).rejects.toThrow(NEEDS_CONNECTION)
    expect(fetchMock).not.toHaveBeenCalled()

    const queued = await api.queueAnswer(1, 1, { questionId: 9, answerIndex: 2 })
    expect(queued.clientId).toMatch(UUID)
    expect((await outbox.queued('study-answer')).map(write => write.body)).toEqual([
      { questionId: 9, answerIndex: 2, clientId: queued.clientId },
    ])
    setUser(null)
    await outbox.reload()
  })
})

describe('a write that cannot be replayed', () => {
  test('is turned down at once while offline, without being sent', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    reportOutcome('unreachable')

    await expect(api.createCourse('CS 149', 'Fall 2026')).rejects.toThrow(NEEDS_CONNECTION)
    await expect(api.deleteExam(3)).rejects.toThrow(NEEDS_CONNECTION)
    await expect(api.upload(1, new File(['%PDF-'], 'deck.pdf'))).rejects.toThrow(NEEDS_CONNECTION)
    await expect(api.uploadPhotos(1, 'Board', [new File(['x'], 'a.jpg')])).rejects.toThrow(NEEDS_CONNECTION)
    await expect(api.override(4)).rejects.toThrow(NEEDS_CONNECTION)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('is turned down while the server wakes, with the sentence that says so', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    reportOutcome('timeout')

    const failed = await api.retire(9).catch((e: unknown) => e)
    expect((failed as Error).message).toBe(NEEDS_SERVER)
    expect(failureKind(failed)).toBe('waking')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('a read is still tried, since asking twice harms nothing', async () => {
    reportOutcome('unreachable')
    answer(JSON.stringify({ dueToday: 3, concepts: [] }), 200)
    await expect(api.dashboard(1)).resolves.toMatchObject({ dueToday: 3 })
    expect(getConnection()).toBe('online')
  })
})

describe('saved reads', () => {
  beforeEach(() => setUser('bryan'))
  afterEach(() => vi.useRealTimers())

  test.each([
    ['the overview', () => api.overview(), readKeys.overview()],
    ['a dashboard', () => api.dashboard(1), readKeys.dashboard(1)],
    ['the lectures', () => api.lectures(1), readKeys.lectures(1)],
    ['the exams', () => api.exams(1), readKeys.exams(1)],
    ['the quiz', () => api.quiz(1), readKeys.quiz(1)],
    ['quiz progress', () => api.quizProgress(1), readKeys.quizProgress(1)],
    ['the bank', () => api.bank(1), readKeys.bank(1)],
    ['readiness', () => api.readiness(1), readKeys.readiness(1)],
    ['an exam\'s mock exams', () => api.mocks(4), readKeys.mocks(4)],
    ['every review in a course', () => api.reviews(1), readKeys.reviews(1)],
  ])('%s is saved under its address, and comes back from there when the network is gone', async (_what, call, key) => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => json({ from: 'the server' })))
    await expect(call()).resolves.toEqual({ from: 'the server' })
    expect((await savedCopy(key))?.value).toEqual({ from: 'the server' })

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await expect(call()).resolves.toEqual({ from: 'the server' })
    expect(getStaleSince()).not.toBeNull()
  })

  test('quiz progress is the server\'s whenever the server answers, however long it takes: the saved run may be older than another device\'s', async () => {
    const mine = { order: [5, 6], answers: {}, finished: false }
    const theirs = { order: [5, 6], answers: { 5: { picked: 1, text: '', correct: true } }, finished: false }
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => json(mine)))
    await api.quizProgress(1)

    vi.useFakeTimers()
    let land: (res: Response) => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { land = resolve })))
    const ended = vi.fn()
    const reading = api.quizProgress(1)
    void reading.then(ended)
    // well past the short wait a saved copy usually gets
    await vi.advanceTimersByTimeAsync(STALE_GRACE_MS * 4)
    expect(ended).not.toHaveBeenCalled()

    land(json(theirs))
    await vi.advanceTimersByTimeAsync(0)
    await expect(reading).resolves.toEqual(theirs)
  })

  test('quiz progress falls back to the saved run only when the server cannot be had', async () => {
    const mine = { order: [5, 6], answers: {}, finished: false }
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => json(mine)))
    await api.quizProgress(1)

    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')))
    })))
    const reading = api.quizProgress(1)
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS)
    await expect(reading).resolves.toEqual(mine)
    expect(getStaleSince()).not.toBeNull()
  })

  test('no saved quiz run is remembered as none, so the quiz opens offline', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(null, { status: 204 })))
    await expect(api.quizProgress(1)).resolves.toBeNull()

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await expect(api.quizProgress(1)).resolves.toBeNull()
  })

  test('with a copy and a slow network, the copy comes back and the page is told when the answer lands', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => json([{ id: 1, name: 'old' }])))
    await api.overview()

    vi.useFakeTimers()
    let land: (res: Response) => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { land = resolve })))
    const heard = vi.fn()
    const stop = onFresh(readKeys.overview(), heard)
    const reading = api.overview()
    await vi.advanceTimersByTimeAsync(STALE_GRACE_MS)
    await expect(reading).resolves.toEqual([{ id: 1, name: 'old' }])

    land(json([{ id: 1, name: 'new' }]))
    await vi.advanceTimersByTimeAsync(0)
    expect(heard).toHaveBeenCalledExactlyOnceWith([{ id: 1, name: 'new' }])
    stop()
  })

  test('saved data is kept under the username, cleared on sign-out, and cleared when another account signs in', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => json(['bryan\'s course'])))
    await api.overview()
    setUser('ana')
    await api.overview()
    const keys = await getStore().keys()
    expect(keys.filter(key => key.startsWith('u:bryan:'))).toHaveLength(1)
    expect(keys.filter(key => key.startsWith('u:ana:'))).toHaveLength(1)

    await clearSaved('ana')
    expect((await getStore().keys()).every(key => key.startsWith('u:bryan:'))).toBe(true)

    await clearOtherAccounts('ana')
    expect(await getStore().keys()).toEqual([])
  })

  test('nobody signed in: nothing is saved', async () => {
    setUser(null)
    answer(JSON.stringify([]), 200)
    await api.overview()
    expect(await getStore().keys()).toEqual([])
  })
})

describe('quiz progress', () => {
  const run = { order: [5, 6], answers: { 5: { picked: 1, text: '', correct: true } }, finished: false }

  beforeEach(() => {
    setUser('bryan')
    document.cookie = 'XSRF-TOKEN=token-one; path=/'
  })

  test('a save resolves once it is kept in this browser, and reaches the server as a PUT of the whole run', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json(run))
    vi.stubGlobal('fetch', fetchMock)

    await expect(api.saveQuizProgress(1, run)).resolves.toEqual(run)
    await outbox.drain()

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/courses/1/quiz/progress')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body as string)).toEqual(run)
    expect(new Headers(init.headers).get('X-XSRF-TOKEN')).toBe('token-one')
    expect(outbox.getState().writes).toBe(0)
  })

  test('offline, a save still succeeds, waits in the outbox, and is what the next read returns', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    reportOutcome('unreachable')

    await expect(api.saveQuizProgress(1, run)).resolves.toEqual(run)
    await outbox.drain()
    expect(outbox.getState()).toMatchObject({ writes: 1, answers: 1, stalled: true })
    await expect(api.quizProgress(1)).resolves.toEqual(run)

    const later = { ...run, answers: { ...run.answers, 6: { picked: 0, text: '', correct: false } } }
    await api.saveQuizProgress(1, later)
    await outbox.drain()
    // the newest run replaced the older one in the queue
    expect(outbox.getState()).toMatchObject({ writes: 1, answers: 2 })
    await expect(api.quizProgress(1)).resolves.toEqual(later)
  })

  test('ending a run offline is remembered too, and goes out as the DELETE after the run it follows', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await api.saveQuizProgress(1, run)
    await api.clearQuizProgress(1)
    await outbox.drain()
    await expect(api.quizProgress(1)).resolves.toBeNull()

    const fetchMock = vi.fn().mockImplementation(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    await outbox.drain()
    expect(fetchMock.mock.calls.map(([, init]) => (init as RequestInit).method)).toEqual(['DELETE'])
    expect(outbox.getState().writes).toBe(0)
  })

  test('a run the server refuses is dropped, reported, and no longer the saved copy', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => json({ error: 'That course was deleted.' }, 404)))
    await api.saveQuizProgress(1, run)
    await outbox.drain()

    expect(outbox.getState().dropped).toEqual(['Study OS could not sync your quiz progress. That course was deleted.'])
    await vi.waitFor(async () => expect(await savedCopy(readKeys.quizProgress(1))).toBeUndefined())
    outbox.dismissDropped()
  })
})

describe('a mock exam result', () => {
  const body = {
    startedAt: '2026-11-21T18:00:00.000Z', finishedAt: '2026-11-21T18:27:40.000Z', minutes: 30,
    answers: [
      { questionId: 501, picked: 2, text: null, correct: null },
      { questionId: 502, picked: null, text: 'a child process', correct: true },
    ],
  }
  const mockId = '2f1c7d1e-58a3-4c0e-9a55-0d4c8f1b2a77'
  const saved = { id: mockId, examId: 3, startedAt: body.startedAt, finishedAt: body.finishedAt, minutes: 30, total: 2, correct: 2, percent: 100 }
  const readiness = [{ examId: 3, percent: 72, topics: 4, secure: 2, shaky: 2, weak: 0, notStarted: 0, weakest: [], mocks: 1, lastMock: null }]

  /* the server: the PUT saves the mock, and the two reads that follow it answer with it counted */
  const server = () => vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') return json(saved)
    return json(url === readKeys.readiness(1) ? readiness : [saved])
  })

  beforeEach(() => {
    setUser('bryan')
    document.cookie = 'XSRF-TOKEN=token-one; path=/'
  })

  test('the exam\'s addresses are the ones the server serves', () => {
    expect(readKeys.readiness(1)).toBe('/api/courses/1/readiness')
    expect(readKeys.mocks(3)).toBe('/api/exams/3/mocks')
    expect(readKeys.reviews(1)).toBe('/api/courses/1/reviews')
  })

  test('saving resolves once it is kept, goes out as a PUT under the id the page chose, and settles with the readiness read again', async () => {
    const fetchMock = server()
    vi.stubGlobal('fetch', fetchMock)
    const heard = vi.fn()
    const stop = onFresh(readKeys.readiness(1), heard)

    const saving = await api.saveMock(1, 3, mockId, body)
    await expect(saving.settled).resolves.toEqual({ saved: true, mock: saved, readiness })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`/api/exams/3/mocks/${mockId}`)
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body as string)).toEqual(body)
    expect(new Headers(init.headers).get('X-XSRF-TOKEN')).toBe('token-one')
    expect(outbox.getState().writes).toBe(0)
    // the dashboard, if it is open, hears the new figure, and the next read finds it saved
    expect(heard).toHaveBeenCalledExactlyOnceWith(readiness)
    expect((await savedCopy(readKeys.readiness(1)))?.value).toEqual(readiness)
    expect((await savedCopy(readKeys.mocks(3)))?.value).toEqual([saved])
    stop()
  })

  test('with no connection it is kept in the outbox, counted by its answers, and saved when the server is back', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    reportOutcome('unreachable')

    const saving = await api.saveMock(1, 3, mockId, body)
    const settled = vi.fn()
    void saving.settled.then(settled)
    await outbox.drain()
    expect(outbox.getState()).toMatchObject({ writes: 1, answers: 2, stalled: true })
    expect(settled).not.toHaveBeenCalled()

    const fetchMock = server()
    vi.stubGlobal('fetch', fetchMock)
    await outbox.drain()
    await expect(saving.settled).resolves.toMatchObject({ saved: true, mock: saved })
    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')).toHaveLength(1)
    expect(outbox.getState().writes).toBe(0)
  })

  test('handing the same mock over twice leaves one write, so a retry never saves it twice', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    reportOutcome('unreachable')
    await api.saveMock(1, 3, mockId, body)
    await api.saveMock(1, 3, mockId, body)
    expect(outbox.getState().writes).toBe(1)
  })

  test('a mock that is saved although its readiness cannot be read again still settles as saved', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: string, init?: RequestInit) =>
      (init?.method === 'PUT' ? json(saved) : json({ error: 'no' }, 500))))
    const saving = await api.saveMock(1, 3, mockId, body)
    await expect(saving.settled).resolves.toEqual({ saved: true, mock: saved, readiness: null })
  })

  test('a mock the server refuses is dropped, reported in the banner, and settles with the reason', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => json({ error: 'A mock exam asks each question once.' }, 400)))
    const saving = await api.saveMock(1, 3, mockId, body)
    await expect(saving.settled).resolves.toEqual({ saved: false, reason: 'A mock exam asks each question once.' })
    expect(outbox.getState().dropped).toEqual(['Study OS could not sync a mock exam. A mock exam asks each question once.'])
    expect(outbox.getState().writes).toBe(0)
    outbox.dismissDropped()
  })

  test('a result the server keeps failing on is set aside, and settles as saved when it is tried again and taken', async () => {
    let failing = true
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return failing ? new Response(null, { status: 500 }) : json(saved)
      if (url === '/api/auth/me') return json({ username: 'bryan' })
      return json(url === readKeys.readiness(1) ? readiness : [saved])
    }))
    const saving = await api.saveMock(1, 3, mockId, body)
    const settled = vi.fn()
    void saving.settled.then(settled)
    for (let n = 0; n < PARK_AFTER_SERVER_ERRORS; n++) await outbox.drain()

    expect(outbox.getState()).toMatchObject({ writes: 0, parked: [expect.objectContaining({ what: 'a mock exam', answers: 2 })] })
    expect(settled).not.toHaveBeenCalled()

    failing = false
    await outbox.retryParked()
    await expect(saving.settled).resolves.toMatchObject({ saved: true, mock: saved })
    expect(outbox.getState().parked).toEqual([])
  })

  test('a result sent by another tab still settles for the page that waits on it here, with the readiness read again', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    reportOutcome('unreachable')
    const saving = await api.saveMock(1, 3, mockId, body)
    await outbox.drain()

    const otherTab = createOutbox({
      store: followStore, user: () => 'bryan', send: sendQueued, now: Date.now, newId: () => crypto.randomUUID(),
      tabs: browserTabs('studyos-outbox'),
    })
    vi.stubGlobal('fetch', server())
    await otherTab.drain()

    await expect(saving.settled).resolves.toEqual({ saved: true, mock: saved, readiness })
    expect(outbox.getState().writes).toBe(0)
  })

  test('with nobody signed in there is nowhere to keep it, and the page is told', async () => {
    setUser(null)
    await expect(api.saveMock(1, 3, mockId, body)).rejects.toThrow('Your sign-in ended. Sign in again.')
  })
})

test('signing out is sent even while the app thinks it is offline, so the session ends on the server', async () => {
  setUser('bryan')
  signOut()
  reportOutcome('unreachable')
  const fetchMock = vi.fn().mockImplementation(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchMock)

  await expect(api.auth.logout()).resolves.toBe(true)

  expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/logout')
  expect(signOutOwed()).toBe(false)
})

test('a sign-out that cannot reach the server does not throw, and stays owed', async () => {
  setUser('bryan')
  signOut()
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

  await expect(api.auth.logout()).resolves.toBe(false)

  expect(signOutOwed()).toBe(true)
  signOutPaid()
})
