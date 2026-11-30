import { afterEach, beforeEach, vi } from 'vitest'
import { setUser } from '../auth'
import {
  byKind, createOutbox, enqueued, outbox, replayOutcome, waitingFor, without,
  type Outbox, type Queue, type QueuedWrite, type SendResult,
} from './outbox'
import { reportOutcome } from './connection'
import { userPrefix } from './reads'
import { memoryStore, setStore, type Store } from './store'

const write = (id: string, over: Partial<QueuedWrite> = {}): QueuedWrite => ({
  id, kind: 'answer', method: 'POST', path: '/api/study/answer', body: { n: id }, replaceKey: null, queuedAt: 0, ...over,
})

describe('the queue, as calculations', () => {
  test('a write joins the end of the queue', () => {
    const queue: Queue = [write('a'), write('b')]
    expect(enqueued(queue, write('c')).map(w => w.id)).toEqual(['a', 'b', 'c'])
    expect(queue).toHaveLength(2)
  })

  test('a write with a replace key takes the place of the older one with that key, at the end', () => {
    const queue: Queue = [write('run-1', { replaceKey: 'quiz/1' }), write('a'), write('other', { replaceKey: 'quiz/2' })]
    expect(enqueued(queue, write('run-2', { replaceKey: 'quiz/1' })).map(w => w.id)).toEqual(['a', 'other', 'run-2'])
  })

  test('a write with no key never replaces another with no key', () => {
    expect(enqueued([write('a')], write('b'))).toHaveLength(2)
  })

  test('a sent write comes off by its id, and an id that has already gone changes nothing', () => {
    const queue: Queue = [write('a'), write('b')]
    expect(without(queue, 'a').map(w => w.id)).toEqual(['b'])
    expect(without(queue, 'gone')).toEqual(queue)
  })

  test('the write waiting under a key is found by it', () => {
    const queue: Queue = [write('a'), write('run', { replaceKey: 'quiz/1' })]
    expect(waitingFor(queue, 'quiz/1')?.id).toBe('run')
    expect(waitingFor(queue, 'quiz/9')).toBeUndefined()
  })

  test('the queue is counted by kind, and a kind with nothing waiting is absent', () => {
    const queue: Queue = [write('a'), write('run', { kind: 'quiz-progress' }), write('b')]
    expect(byKind(queue)).toEqual({ answer: 2, 'quiz-progress': 1 })
    expect(byKind([])).toEqual({})
  })

  test.each([
    [200, 'sent'], [201, 'sent'], [204, 'sent'],
    [401, 'signed-out'],
    [400, 'refused'], [403, 'refused'], [404, 'refused'], [409, 'refused'], [422, 'refused'],
    [408, 'later'], [429, 'later'], [500, 'later'], [502, 'later'], [503, 'later'],
  ] as const)('a %i means %s', (status, outcome) => {
    expect(replayOutcome(status)).toBe(outcome)
  })
})

const ok = (body: unknown = null): SendResult => ({ type: 'answered', status: 200, body, sentence: null })
const status = (code: number, sentence: string | null = null): SendResult => ({ type: 'answered', status: code, body: null, sentence })
const unreachable: SendResult = { type: 'unreachable' }

describe('replay', () => {
  let store: Store
  let user: string | null
  let send: ReturnType<typeof vi.fn<(write: QueuedWrite) => Promise<SendResult>>>
  let box: Outbox
  let ids: number

  const stored = () => store.get<Queue>(`${userPrefix('bryan')}outbox`).then(queue => (queue ?? []).map(w => w.path))
  const sent = () => send.mock.calls.map(([w]) => w.path)
  const post = (path: string, replaceKey?: string) => box.enqueue({ kind: 'answer', method: 'POST', path, body: { path }, replaceKey })

  beforeEach(() => {
    store = memoryStore()
    user = 'bryan'
    ids = 0
    send = vi.fn(async () => ok())
    box = createOutbox({ store, user: () => user, send, now: () => 1000, newId: () => `id-${++ids}` })
    box.register('answer', { what: 'an answer' })
  })

  test('writes are sent oldest first, and the queue is empty when they are', async () => {
    send.mockResolvedValue(unreachable)
    await post('/a')
    await post('/b')
    await post('/c')
    await box.drain()
    expect(await stored()).toEqual(['/a', '/b', '/c'])
    send.mockClear()
    send.mockResolvedValue(ok())

    await box.drain()

    expect(sent()).toEqual(['/a', '/b', '/c'])
    expect(await stored()).toEqual([])
    expect(box.getState()).toMatchObject({ writes: 0, answers: 0, stalled: false })
  })

  test('the state counts the waiting writes by kind, and the writes of one kind can be read back in order', async () => {
    send.mockResolvedValue(unreachable)
    box.register('quiz-progress', { what: 'your quiz progress' })
    await post('/a')
    await box.enqueue({ kind: 'quiz-progress', method: 'PUT', path: '/quiz/1', body: {}, replaceKey: 'quiz/1' })
    await post('/b')
    await box.drain()

    expect(box.getState().kinds).toEqual({ answer: 2, 'quiz-progress': 1 })
    expect((await box.queued('answer')).map(w => w.path)).toEqual(['/a', '/b'])
    expect(await box.queued('mock-result')).toEqual([])

    send.mockResolvedValue(ok())
    await box.drain()
    expect(box.getState().kinds).toEqual({})
    expect(await box.queued('answer')).toEqual([])

    // nobody signed in has no queue to read
    user = null
    expect(await box.queued('answer')).toEqual([])
  })

  test('a queued write is stored before enqueue resolves, with the id and time the outbox gave it', async () => {
    send.mockResolvedValue(unreachable)
    await post('/a')
    expect(await store.get(`${userPrefix('bryan')}outbox`)).toEqual([
      { id: 'id-1', kind: 'answer', method: 'POST', path: '/a', body: { path: '/a' }, replaceKey: null, queuedAt: 1000 },
    ])
  })

  test('a newer write with the same replace key replaces the older one, and only it is sent', async () => {
    send.mockResolvedValue(unreachable)
    await box.enqueue({ kind: 'answer', method: 'PUT', path: '/quiz/1', body: { answers: 1 }, replaceKey: 'quiz/1' })
    await box.enqueue({ kind: 'answer', method: 'PUT', path: '/quiz/1', body: { answers: 2 }, replaceKey: 'quiz/1' })
    await box.drain()
    expect((await box.waiting('quiz/1'))?.body).toEqual({ answers: 2 })
    send.mockClear()
    send.mockResolvedValue(ok())

    await box.drain()

    expect(send.mock.calls.map(([w]) => w.body)).toEqual([{ answers: 2 }])
    expect(await box.waiting('quiz/1')).toBeUndefined()
  })

  test('a write replaced while it was being sent is not lost: the newer one follows it', async () => {
    let release: (result: SendResult) => void = () => {}
    send.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await box.enqueue({ kind: 'answer', method: 'PUT', path: '/quiz/1', body: { answers: 1 }, replaceKey: 'quiz/1' })
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await box.enqueue({ kind: 'answer', method: 'PUT', path: '/quiz/1', body: { answers: 2 }, replaceKey: 'quiz/1' })

    release(ok())
    await box.drain()

    expect(send.mock.calls.map(([w]) => w.body)).toEqual([{ answers: 1 }, { answers: 2 }])
    expect(await stored()).toEqual([])
  })

  test('a 401 stops the drain and keeps the whole queue for the next sign-in', async () => {
    send.mockResolvedValue(status(401))
    await post('/a')
    await post('/b')
    await box.drain()

    expect(sent().every(path => path === '/a')).toBe(true)
    expect(await stored()).toEqual(['/a', '/b'])
    expect(box.getState()).toMatchObject({ writes: 2, stalled: true, dropped: [] })
  })

  test('a write the server refuses is dropped and reported, and the ones behind it still go', async () => {
    const onDropped = vi.fn()
    box.register('answer', { what: 'an answer', onDropped })
    send.mockResolvedValue(unreachable)
    await post('/gone')
    await post('/b')
    await box.drain()
    send.mockClear()
    send.mockResolvedValueOnce(status(404, "That isn't there any more. It may have been deleted.")).mockResolvedValue(ok())

    await box.drain()

    expect(sent()).toEqual(['/gone', '/b'])
    expect(await stored()).toEqual([])
    expect(box.getState().dropped).toEqual([
      "Study OS could not sync an answer. That isn't there any more. It may have been deleted.",
    ])
    expect(onDropped).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: '/gone' }), "That isn't there any more. It may have been deleted.")

    box.dismissDropped()
    expect(box.getState().dropped).toEqual([])
  })

  test('a network failure stops the drain with everything still queued, in order', async () => {
    send.mockResolvedValueOnce(ok()).mockResolvedValue(unreachable)
    await post('/a')
    await box.drain()
    await post('/b')
    await post('/c')
    await box.drain()

    expect(sent().filter(path => path === '/c')).toEqual([])
    expect(await stored()).toEqual(['/b', '/c'])
    expect(box.getState()).toMatchObject({ writes: 2, stalled: true })
  })

  test('a server that cannot take a write yet leaves it at the head for the next try', async () => {
    send.mockResolvedValue(status(503))
    await post('/a')
    await box.drain()
    expect(await stored()).toEqual(['/a'])
    send.mockResolvedValue(ok())

    await box.drain()
    expect(await stored()).toEqual([])
    expect(box.getState().stalled).toBe(false)
  })

  test('only one drain runs at a time: a second call joins the first, and never sends alongside it', async () => {
    let inFlight = 0
    let most = 0
    const releases: (() => void)[] = []
    send.mockImplementation(() => new Promise<SendResult>(resolve => {
      inFlight += 1
      most = Math.max(most, inFlight)
      releases.push(() => { inFlight -= 1; resolve(ok()) })
    }))
    await post('/a')
    await post('/b')
    const first = box.drain()
    const second = box.drain()
    expect(second).toBe(first)

    await vi.waitFor(() => expect(releases).toHaveLength(1))
    releases[0]()
    await vi.waitFor(() => expect(releases).toHaveLength(2))
    releases[1]()
    await first

    expect(most).toBe(1)
    expect(sent()).toEqual(['/a', '/b'])
  })

  test('a drain shared across tabs runs inside the lock it is given', async () => {
    const order: string[] = []
    const locked = createOutbox({
      store, user: () => user, send: async w => { order.push(`send ${w.path}`); return ok() }, now: () => 0, newId: () => `x-${++ids}`,
      exclusive: async work => { order.push('lock'); await work(); order.push('unlock') },
    })
    await locked.enqueue({ kind: 'answer', method: 'POST', path: '/a' })
    await locked.drain()
    // the drain enqueue started and the one asked for here each take the lock; the send is inside one
    expect(order.slice(0, 3)).toEqual(['lock', 'send /a', 'unlock'])
    expect(order.filter(step => step.startsWith('send'))).toHaveLength(1)
  })

  test('the server\'s answer is handed to the write\'s kind', async () => {
    const onSent = vi.fn()
    box.register('answer', { what: 'an answer', onSent })
    send.mockResolvedValue(ok({ attemptId: 7 }))
    await post('/a')
    await box.drain()
    expect(onSent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: '/a' }), { attemptId: 7 })
  })

  test('the state counts the answers waiting, as each kind counts its own', async () => {
    box.register('run', { what: 'your quiz progress', answers: w => (w.body as { answers: number }).answers })
    send.mockResolvedValue(unreachable)
    await post('/a')
    await box.enqueue({ kind: 'run', method: 'PUT', path: '/quiz/1', body: { answers: 4 }, replaceKey: 'quiz/1' })
    await box.drain()
    expect(box.getState()).toMatchObject({ writes: 2, answers: 5 })
  })

  test('listeners hear every change, and stop hearing after they unsubscribe', async () => {
    const heard = vi.fn()
    const stop = box.subscribe(heard)
    await post('/a')
    await box.drain()
    expect(heard).toHaveBeenCalled()
    stop()
    heard.mockClear()
    await post('/b')
    await box.drain()
    expect(heard).not.toHaveBeenCalled()
  })

  test('nobody signed in: a write is turned down, and a drain sends nothing', async () => {
    user = null
    await expect(post('/a')).rejects.toThrow('Your sign-in ended. Sign in again.')
    await box.drain()
    expect(send).not.toHaveBeenCalled()
  })

  test('an account that leaves while a write is out keeps its queue as it was', async () => {
    let release: (result: SendResult) => void = () => {}
    send.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await post('/a')
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    user = null
    release(ok())
    await box.drain()
    expect(await stored()).toEqual(['/a'])
  })

  test('reload reads the signed-in account\'s queue, and nobody\'s when nobody is signed in', async () => {
    send.mockResolvedValue(unreachable)
    await post('/a')
    await box.drain()
    const again = createOutbox({ store, user: () => user, send, now: () => 0, newId: () => 'n' })
    expect(again.getState().writes).toBe(0)
    await again.reload()
    expect(again.getState().writes).toBe(1)
    user = null
    await again.reload()
    expect(again.getState().writes).toBe(0)
  })
})

describe('sending a queued write', () => {
  beforeEach(() => {
    setStore(memoryStore())
    setUser('bryan')
    reportOutcome('answered')
    vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  })

  afterEach(() => {
    setUser(null)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test('the CSRF token is read from the cookie when the write is sent, and is never stored', async () => {
    document.cookie = 'XSRF-TOKEN=when-queued; path=/'
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    outbox.register('answer', { what: 'an answer' })
    await outbox.enqueue({ kind: 'answer', method: 'POST', path: '/api/study/answer', body: { questionId: 5 } })
    await outbox.drain()
    expect(JSON.stringify(await memoryKeysAndValues())).not.toContain('when-queued')

    // signing in again replaces the token while the write waits
    document.cookie = 'XSRF-TOKEN=when-sent; path=/'
    fetchMock.mockReset()
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: 1 }), { status: 200, headers: { 'content-type': 'application/json' } }))
    await outbox.drain()

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/study/answer')
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('X-XSRF-TOKEN')).toBe('when-sent')
    expect(JSON.parse(init.body as string)).toEqual({ questionId: 5 })
    expect(outbox.getState().writes).toBe(0)
  })
})

async function memoryKeysAndValues(): Promise<unknown[]> {
  const { getStore } = await import('./store')
  const store = getStore()
  const keys = await store.keys()
  return Promise.all(keys.map(async key => [key, await store.get(key)]))
}

describe('a new write and the connection', () => {
  test('while the server cannot be reached a write only waits; a drain asked for by name still tries', async () => {
    const store = memoryStore()
    let reachable = false
    const send = vi.fn(async (): Promise<SendResult> => ok())
    const box = createOutbox({ store, user: () => 'bryan', send, now: () => 0, newId: () => 'one', reachable: () => reachable })

    await box.enqueue({ kind: 'answer', method: 'POST', path: '/a' })
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()
    expect(box.getState().writes).toBe(1)

    reachable = true
    await box.drain()
    expect(send).toHaveBeenCalledTimes(1)
    expect(box.getState().writes).toBe(0)
  })
})
