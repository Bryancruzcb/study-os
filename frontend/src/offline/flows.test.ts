import { afterEach, beforeEach, vi } from 'vitest'
import { api, type AnsweredAttempt, type MockInput, type QuizQuestion, type QuizRun, type StudyQuestion } from '../api'
import { getUser, setUser } from '../auth'
import { EMPTY_ANSWER, OFFLINE, failureKind } from '../errors'
import { getConnection, reportOutcome } from './connection'
import { answerWrite, readKeys } from './keys'
import { outbox } from './outbox'
import { resetStale, saveCopy, savedCopy } from './saved'
import { getStore, memoryStore, setStore } from './store'
import { startSync } from './sync'
import { PING_RETRY_MS } from './timing'

/* The offline flows from end to end, on the real modules: api.ts, the outbox, the saved reads
   and the sync that follows the connection. Only the store (a map) and fetch are stand-ins. The
   fake server below answers the way the backend contract says it does. */

interface Call {
  method: string
  url: string
  body: unknown
  token: string | null
}

type Reply = Response | 'lost'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const empty = (status: number) => new Response(null, { status })

/* every request the app makes lands in `calls`; `reply` decides what comes back, and 'lost'
   is a request that got no answer at all */
function serve(reply: (call: Call) => Reply) {
  const calls: Call[] = []
  const server = { calls, reply }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      method: (init.method ?? 'GET').toUpperCase(),
      url,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
      token: new Headers(init.headers).get('X-XSRF-TOKEN'),
    }
    calls.push(call)
    const answer = server.reply(call)
    if (answer === 'lost') throw new TypeError('Failed to fetch')
    return answer
  }))
  return server
}

const noNetwork = (): Reply => 'lost'
const posts = (calls: Call[]) => calls.filter(call => call.url === '/api/study/answer')
const clientIdOf = (call: Call) => (call.body as { clientId: string }).clientId

/* the server's side of POST /api/study/answer: one attempt per client id, the first result
   handed back to any later copy */
function attempts() {
  const kept = new Map<string, AnsweredAttempt>()
  return {
    kept,
    record(call: Call): Response {
      const body = call.body as { clientId: string; answerIndex?: number; selfCorrect?: boolean }
      const saved = kept.get(body.clientId)
        ?? { id: kept.size + 1, verdict: body.answerIndex === 2 || body.selfCorrect === true ? 'CORRECT' : 'INCORRECT', score: 1, feedback: null, answerKey: '3' }
      kept.set(body.clientId, saved)
      return json(saved)
    },
  }
}

const question = (id: number, conceptId: number): StudyQuestion => ({
  id, conceptId, topic: `Topic ${conceptId}`, lecture: 'Lecture 3.pdf', lectureId: 4, type: 'MC', prompt: `Question ${id}?`,
  options: ['1', '2', '3', '4'], sourcePages: '3',
})

const flush = () => vi.advanceTimersByTimeAsync(0)
let stop: () => void

beforeEach(async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  setStore(memoryStore())
  setUser(null)
  reportOutcome('answered')
  resetStale()
  await outbox.reload()
  outbox.dismissDropped()
  document.cookie = 'XSRF-TOKEN=token-one; path=/'
  stop = () => {}
})

afterEach(async () => {
  stop()
  setUser(null)
  await outbox.reload()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/* signed in, with today's queue saved, and then the connection gone */
async function offlineWithQueue() {
  const server = serve(noNetwork)
  stop = startSync()
  setUser('bryan')
  await flush()
  await saveCopy(readKeys.studyQueue(1), { day: '2026-11-21', questions: [question(9, 1), question(10, 2), question(11, 3)] })
  reportOutcome('unreachable')
  await flush()
  return server
}

describe('an offline study session, then the connection back', () => {
  test('sends exactly one POST per answer, in the order they were given, each under its own id', async () => {
    const server = await offlineWithQueue()
    const saved = attempts()

    const first = await api.queueAnswer(1, 1, { questionId: 9, answerIndex: 2 })
    const second = await api.queueAnswer(1, 2, { questionId: 10, answerText: 'SYN then ACK', selfCorrect: false })
    const third = await api.queueAnswer(1, 3, { questionId: 11, answerIndex: 0 })
    await flush()

    // nothing is sent while offline: only the ping is asked
    expect(posts(server.calls)).toEqual([])
    expect(outbox.getState()).toMatchObject({ writes: 3, answers: 3, kinds: { [answerWrite.kind]: 3 } })

    server.reply = call => (call.url === '/api/study/answer' ? saved.record(call) : json({}))
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
    await flush()

    expect(getConnection()).toBe('online')
    expect(posts(server.calls).map(call => call.body)).toEqual([
      { questionId: 9, answerIndex: 2, clientId: first.clientId },
      { questionId: 10, answerText: 'SYN then ACK', selfCorrect: false, clientId: second.clientId },
      { questionId: 11, answerIndex: 0, clientId: third.clientId },
    ])
    expect(new Set([first.clientId, second.clientId, third.clientId]).size).toBe(3)
    expect(posts(server.calls).every(call => call.method === 'POST' && call.token === 'token-one')).toBe(true)
    expect(saved.kept.size).toBe(3)
    expect(outbox.getState()).toMatchObject({ writes: 0, kinds: {} })
    // each card hears the attempt the server saved for it
    await expect(first.settled).resolves.toEqual({ sent: true, attempt: saved.kept.get(first.clientId) })
    await expect(second.settled).resolves.toMatchObject({ sent: true, attempt: { verdict: 'INCORRECT' } })
  })

  test('an answered topic leaves the saved queue while its answer waits, and stays out once it is sent', async () => {
    const server = await offlineWithQueue()
    const saved = attempts()

    await api.queueAnswer(1, 2, { questionId: 10, answerIndex: 2 })

    expect((await api.studyQueue(1))?.questions.map(q => q.id)).toEqual([9, 11])
    // another course's queue is not touched by it
    await saveCopy(readKeys.studyQueue(2), { day: '2026-11-21', questions: [question(50, 2)] })
    expect((await api.studyQueue(2))?.questions.map(q => q.id)).toEqual([50])

    server.reply = call => (call.url === '/api/study/answer' ? saved.record(call) : json({}))
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
    await flush()

    expect(outbox.getState().writes).toBe(0)
    expect((await api.studyQueue(1))?.questions.map(q => q.id)).toEqual([9, 11])
    expect((await savedCopy<{ questions: StudyQuestion[] }>(readKeys.studyQueue(1)))?.value.questions.map(q => q.id)).toEqual([9, 11])
  })

  test('an answer the server turns down comes back into the queue and says so', async () => {
    const server = await offlineWithQueue()
    const queued = await api.queueAnswer(1, 2, { questionId: 10, answerIndex: 2 })

    server.reply = call => (call.url === '/api/study/answer'
      ? json({ error: 'That isn\'t there any more. It may have been deleted.' }, 404) : json({}))
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
    await flush()

    await expect(queued.settled).resolves.toEqual({ sent: false, reason: 'That isn\'t there any more. It may have been deleted.' })
    expect(outbox.getState().dropped).toEqual(['Study OS could not sync an answer. That isn\'t there any more. It may have been deleted.'])
    expect((await api.studyQueue(1))?.questions.map(q => q.id)).toEqual([9, 10, 11])
  })

  test('a course that was never saved has no queue to work from', async () => {
    await offlineWithQueue()
    await expect(api.studyQueue(7)).resolves.toBeNull()
  })

  test('an answer the server marked itself takes its topic out of the saved queue too', async () => {
    serve(() => json({}))
    setUser('bryan')
    await saveCopy(readKeys.studyQueue(1), { day: '2026-11-21', questions: [question(9, 1), question(10, 2)] })

    await api.leaveQueue(1, 1)

    expect((await api.studyQueue(1))?.questions.map(q => q.id)).toEqual([10])
    // a course with nothing saved is left with nothing saved
    await api.leaveQueue(5, 1)
    expect(await savedCopy(readKeys.studyQueue(5))).toBeUndefined()
  })
})

describe('a lost response', () => {
  test('an answer whose POST got no answer is queued under the id that POST carried, and recorded once', async () => {
    const saved = attempts()
    // the server records the answer, and the response never arrives
    const server = serve(call => {
      if (call.url === '/api/study/answer') {
        saved.record(call)
        return 'lost'
      }
      return json({})
    })
    setUser('bryan')

    const failed = await api.answer({ questionId: 9, answerIndex: 2 }).catch((e: unknown) => e)
    expect(failureKind(failed)).toBe('offline')
    expect((failed as Error).message).toBe(OFFLINE)

    const queued = await api.queueAnswer(1, 1, { questionId: 9, answerIndex: 2 })
    server.reply = call => (call.url === '/api/study/answer' ? saved.record(call) : json({}))
    reportOutcome('answered')
    await outbox.drain()

    const sent = posts(server.calls)
    expect(sent).toHaveLength(2)
    expect(clientIdOf(sent[1])).toBe(clientIdOf(sent[0]))
    expect(queued.clientId).toBe(clientIdOf(sent[0]))
    expect(saved.kept.size).toBe(1)
    await expect(queued.settled).resolves.toMatchObject({ sent: true, attempt: { id: 1, verdict: 'CORRECT' } })
  })

  test('a written answer that was lost keeps its id when the student then marks it themselves', async () => {
    const server = serve(call => (call.url === '/api/study/answer' ? 'lost' : json({})))
    setUser('bryan')

    await api.answer({ questionId: 10, answerText: 'SYN then ACK' }).catch(() => undefined)
    await api.queueAnswer(1, 2, { questionId: 10, answerText: 'SYN then ACK', selfCorrect: true })
    server.reply = () => json({ id: 1, verdict: 'CORRECT', score: 1, feedback: null, answerKey: null })
    reportOutcome('answered')
    await outbox.drain()

    const sent = posts(server.calls)
    expect(sent.map(call => call.body)).toEqual([
      { questionId: 10, answerText: 'SYN then ACK', clientId: clientIdOf(sent[0]) },
      { questionId: 10, answerText: 'SYN then ACK', selfCorrect: true, clientId: clientIdOf(sent[0]) },
    ])
  })

  test('the same answer pressed again goes under the same id, and the next answer to that question gets a new one', async () => {
    const saved = attempts()
    let lose = true
    const server = serve(call => {
      if (call.url !== '/api/study/answer') return json({})
      const response = saved.record(call)
      return lose ? 'lost' : response
    })
    setUser('bryan')

    await expect(api.answer({ questionId: 9, answerIndex: 2 })).rejects.toThrow(OFFLINE)
    lose = false
    reportOutcome('answered')
    await expect(api.answer({ questionId: 9, answerIndex: 2 })).resolves.toMatchObject({ id: 1, verdict: 'CORRECT' })
    // the question comes round again later in the visit: a new answer, a new attempt
    await expect(api.answer({ questionId: 9, answerIndex: 2 })).resolves.toMatchObject({ id: 2 })

    const ids = posts(server.calls).map(clientIdOf)
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).not.toBe(ids[0])
    expect(saved.kept.size).toBe(2)
  })

  test('a refusal recorded nothing, so the same answer given again is a new one', async () => {
    const server = serve(() => json({ error: 'That isn\'t there any more. It may have been deleted.' }, 404))
    setUser('bryan')

    await expect(api.answer({ questionId: 9, answerIndex: 2 })).rejects.toThrow(/isn't there any more/)
    await expect(api.answer({ questionId: 9, answerIndex: 2 })).rejects.toThrow(/isn't there any more/)

    const ids = posts(server.calls).map(clientIdOf)
    expect(ids[1]).not.toBe(ids[0])
  })

  test('a queued answer whose send got no answer is sent again as it was, and the server keeps one', async () => {
    const server = await offlineWithQueue()
    const saved = attempts()
    await api.queueAnswer(1, 1, { questionId: 9, answerIndex: 2 })

    // back online, but the first send's response is lost on the way
    let sends = 0
    server.reply = call => {
      if (call.url !== '/api/study/answer') return json({})
      const response = saved.record(call)
      sends += 1
      return sends === 1 ? 'lost' : response
    }
    reportOutcome('answered')
    // the lost send puts the app offline, the ping finds the server, and the write goes again
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
    await flush()

    const sent = posts(server.calls)
    expect(sent).toHaveLength(2)
    expect(sent[1].body).toEqual(sent[0].body)
    expect(saved.kept.size).toBe(1)
    expect(outbox.getState().writes).toBe(0)
  })
})

describe('an answer that says nothing', () => {
  test('is never queued', async () => {
    const server = await offlineWithQueue()

    await expect(api.queueAnswer(1, 1, { questionId: 9 })).rejects.toThrow(EMPTY_ANSWER)
    await expect(api.queueAnswer(1, 1, { questionId: 9, answerText: '   ' })).rejects.toThrow(EMPTY_ANSWER)

    expect(outbox.getState().writes).toBe(0)
    expect(await outbox.queued(answerWrite.kind)).toEqual([])
    expect((await api.studyQueue(1))?.questions).toHaveLength(3)
    expect(posts(server.calls)).toEqual([])
  })

  test('is never sent either', async () => {
    const server = serve(() => json({}))
    setUser('bryan')

    const failed = await api.answer({ questionId: 9, answerText: '' }).catch((e: unknown) => e)

    expect((failed as Error).message).toBe(EMPTY_ANSWER)
    expect(failureKind(failed)).toBe('refused')
    expect(server.calls).toEqual([])
  })
})

describe('a quiz with no connection', () => {
  const mc: QuizQuestion = { ...question(9, 1), lectureId: 7 }
  const run = (answered: number): QuizRun => ({
    order: [9, 10, 11],
    answers: Object.fromEntries([9, 10, 11].slice(0, answered).map(id => [id, { picked: 0, text: '', correct: false }])),
    finished: false,
  })

  test('starts from the saved quiz list, and its progress collapses to the newest run on the way back', async () => {
    const server = serve(() => json([mc]))
    stop = startSync()
    setUser('bryan')
    await flush()
    // an earlier visit, online, saved the quiz list
    await expect(api.quiz(1)).resolves.toEqual([mc])
    server.calls.length = 0
    server.reply = noNetwork
    reportOutcome('unreachable')
    await flush()

    await expect(api.quiz(1)).resolves.toEqual([mc])
    await api.saveQuizProgress(1, run(0))
    await api.saveQuizProgress(1, run(1))
    await api.saveQuizProgress(1, run(2))
    await flush()
    // the page reads back the run it just saved, not the server's
    await expect(api.quizProgress(1)).resolves.toEqual(run(2))
    expect(outbox.getState()).toMatchObject({ writes: 1, answers: 2 })

    server.reply = call => (call.method === 'PUT' ? json(call.body) : json({}))
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
    await flush()

    const puts = server.calls.filter(call => call.url === readKeys.quizProgress(1))
    expect(puts.map(call => [call.method, call.body])).toEqual([['PUT', run(2)]])
    expect(outbox.getState().writes).toBe(0)
  })

  test('a quiz ended offline goes out as the one DELETE, after nothing else', async () => {
    const server = serve(noNetwork)
    stop = startSync()
    setUser('bryan')
    reportOutcome('unreachable')
    await flush()

    await api.saveQuizProgress(1, run(1))
    await api.saveQuizProgress(1, { ...run(3), finished: true })
    await api.clearQuizProgress(1)
    await flush()
    await expect(api.quizProgress(1)).resolves.toBeNull()

    server.reply = () => empty(204)
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
    await flush()

    expect(server.calls.filter(call => call.url === readKeys.quizProgress(1)).map(call => call.method)).toEqual(['DELETE'])
  })
})

describe('a mock exam saved with no connection', () => {
  const result: MockInput = {
    startedAt: '2026-11-21T18:00:00.000Z', finishedAt: '2026-11-21T18:27:40.000Z', minutes: 30,
    answers: [{ questionId: 9, picked: 2, text: null, correct: null }, { questionId: 10, picked: null, text: 'SYN', correct: true }],
  }
  const address = '/api/exams/3/mocks/7c9e6679-7425-40de-944b-e07fc1f90ae7'

  test('replays once: the PUT whose response was lost is sent again, and the server holds one mock', async () => {
    const server = serve(noNetwork)
    stop = startSync()
    setUser('bryan')
    reportOutcome('unreachable')
    await flush()

    const saving = await api.saveMock(1, 3, '7c9e6679-7425-40de-944b-e07fc1f90ae7', result)
    await flush()
    expect(outbox.getState()).toMatchObject({ writes: 1, answers: 2 })
    expect(server.calls.filter(call => call.url === address)).toEqual([])

    // the server saves it under the id, and answers a second PUT of that id with the saved mock
    const mocks = new Map<string, unknown>()
    let puts = 0
    server.reply = call => {
      if (call.url === readKeys.readiness(1)) return json([{ examId: 3, percent: 70 }])
      if (call.url !== address) return json([])
      mocks.set(call.url, mocks.get(call.url) ?? { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', examId: 3, total: 2, correct: 2, percent: 100 })
      puts += 1
      return puts === 1 ? 'lost' : json(mocks.get(call.url))
    }
    // the lost send puts the app offline again, the next ping finds the server, and it goes again
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
    await flush()
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
    await flush()

    const sent = server.calls.filter(call => call.url === address)
    expect(sent.map(call => call.method)).toEqual(['PUT', 'PUT'])
    expect(sent[1].body).toEqual(result)
    expect(mocks.size).toBe(1)
    expect(outbox.getState().writes).toBe(0)
    await expect(saving.settled).resolves.toMatchObject({
      saved: true, mock: { percent: 100 }, readiness: [{ examId: 3, percent: 70 }],
    })
    // the readiness the mock moved is saved for the next time the dashboard opens
    expect((await savedCopy(readKeys.readiness(1)))?.value).toEqual([{ examId: 3, percent: 70 }])
  })
})

describe('a session that ended while writes waited', () => {
  test('a 401 during replay keeps the whole queue, and it is sent in order after the next sign-in', async () => {
    const server = await offlineWithQueue()
    const saved = attempts()
    const first = await api.queueAnswer(1, 1, { questionId: 9, answerIndex: 2 })
    const second = await api.queueAnswer(1, 2, { questionId: 10, answerIndex: 0 })

    server.reply = call => (call.url === '/api/ping' ? json({}) : empty(401))
    await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
    await flush()

    // the page is signed out, and nothing was dropped or reported as refused
    expect(getUser()).toBeNull()
    expect(posts(server.calls)).toHaveLength(1)
    expect(outbox.getState().dropped).toEqual([])
    expect(await getStore().get('u:bryan:outbox')).toHaveLength(2)

    server.calls.length = 0
    server.reply = call => (call.url === '/api/study/answer' ? saved.record(call) : json({}))
    setUser('bryan')
    await flush()

    expect(posts(server.calls).map(clientIdOf)).toEqual([first.clientId, second.clientId])
    expect(outbox.getState().writes).toBe(0)
    expect(saved.kept.size).toBe(2)
  })
})

describe('a write that waited and is the first thing a visit sends', () => {
  const clearCookie = () => { document.cookie = 'XSRF-TOKEN=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' }

  /* the server as Spring Security has it: a write without the token is a 403 whoever sent it,
     and any answer from /api plants the cookie */
  function guarded(saved: ReturnType<typeof attempts>, signedIn: () => boolean) {
    return (call: Call): Reply => {
      if (call.url === '/api/auth/me') {
        document.cookie = 'XSRF-TOKEN=token-two; path=/'
        return signedIn() ? json({ username: 'bryan' }) : empty(401)
      }
      if (call.url !== '/api/study/answer') return json({})
      return call.token === null ? empty(403) : saved.record(call)
    }
  }

  test('with no CSRF cookie yet, the 403 is answered by asking who is signed in and sending once more', async () => {
    const server = await offlineWithQueue()
    const saved = attempts()
    const queued = await api.queueAnswer(1, 1, { questionId: 9, answerIndex: 2 })
    // the browser was closed: the cookie is gone, and the service worker serves the page without one
    clearCookie()

    server.reply = guarded(saved, () => true)
    reportOutcome('answered')
    await flush()

    expect(server.calls.filter(call => call.url !== '/api/ping').map(call => [call.url, call.token])).toEqual([
      ['/api/study/answer', null], ['/api/auth/me', null], ['/api/study/answer', 'token-two'],
    ])
    expect(outbox.getState()).toMatchObject({ writes: 0, dropped: [] })
    await expect(queued.settled).resolves.toMatchObject({ sent: true })
  })

  test('when that question is answered 401, the write stays for the next sign-in', async () => {
    const server = await offlineWithQueue()
    await api.queueAnswer(1, 1, { questionId: 9, answerIndex: 2 })
    clearCookie()

    server.reply = guarded(attempts(), () => false)
    reportOutcome('answered')
    await flush()

    expect(getUser()).toBeNull()
    expect(posts(server.calls)).toHaveLength(1)
    expect(await getStore().get('u:bryan:outbox')).toHaveLength(1)
  })

  test('a 403 that the token does not cure is a refusal, dropped and reported once', async () => {
    const server = await offlineWithQueue()
    await api.queueAnswer(1, 1, { questionId: 9, answerIndex: 2 })

    server.reply = call => (call.url === '/api/study/answer' ? empty(403) : json({ username: 'bryan' }))
    reportOutcome('answered')
    await flush()

    expect(posts(server.calls)).toHaveLength(2)
    expect(outbox.getState()).toMatchObject({ writes: 0, dropped: ['Study OS could not sync an answer. You don\'t have access to that.'] })
  })
})
