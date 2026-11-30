import { afterEach, beforeEach, vi } from 'vitest'
import { setUser } from '../auth'
import {
  PARK_AFTER_SERVER_ERRORS, byKind, createOutbox, enqueued, failedOnce, outbox, parkedIn, replayOutcome, unparked, waiting, waitingFor,
  without, type Outbox, type Queue, type QueuedWrite, type SendResult, type TabMessage, type Tabs,
} from './outbox'
import { reportOutcome } from './connection'
import { userPrefix } from './reads'
import { getStore as getStoreNow, memoryStore, setStore, type Store } from './store'
import { isExpectedAnswer } from './transport'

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
    [408, 'later'], [429, 'later'], [502, 'later'], [503, 'later'], [504, 'later'],
    // the server itself answered and failed on the write, which is counted
    [500, 'failed'], [501, 'failed'], [507, 'failed'],
  ] as const)('a %i means %s', (status, outcome) => {
    expect(replayOutcome(status)).toBe(outcome)
  })

  test('each server error a write gets is counted on it, and on no other', () => {
    const queue: Queue = [write('a'), write('b')]
    const once = failedOnce(queue, 'a')
    expect(once.map(w => w.failures ?? 0)).toEqual([1, 0])
    expect(failedOnce(once, 'a').map(w => w.failures ?? 0)).toEqual([2, 0])
    expect(queue[0].failures).toBeUndefined()
  })

  test('a write set aside stays in the queue where it was, and is no longer one that waits to be sent', () => {
    const queue: Queue = [write('a'), write('b'), write('c')]
    const aside = parkedIn(queue, 'a')
    expect(aside.map(w => w.id)).toEqual(['a', 'b', 'c'])
    expect(waiting(aside).map(w => w.id)).toEqual(['b', 'c'])
    expect(byKind(waiting(aside))).toEqual({ answer: 2 })
  })

  test('trying again puts every write set aside back in line, one server error from being set aside again', () => {
    const aside = parkedIn(failedOnce([write('a'), write('b')], 'a'), 'a')
    const back = unparked(aside)
    expect(waiting(back).map(w => w.id)).toEqual(['a', 'b'])
    expect(back[0].failures).toBe(PARK_AFTER_SERVER_ERRORS - 1)
    expect(back[1].failures).toBeUndefined()
  })

  test('a newer write with the same replace key takes the place of one set aside', () => {
    const aside = parkedIn([write('run-1', { replaceKey: 'quiz/1' }), write('a')], 'run-1')
    expect(enqueued(aside, write('run-2', { replaceKey: 'quiz/1' })).map(w => w.id)).toEqual(['a', 'run-2'])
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

describe('a write the server keeps failing on', () => {
  let store: Store
  let send: ReturnType<typeof vi.fn<(write: QueuedWrite) => Promise<SendResult>>>
  let answering: ReturnType<typeof vi.fn<() => Promise<boolean>>>
  let box: Outbox
  let ids: number

  const queue = () => store.get<Queue>(`${userPrefix('bryan')}outbox`).then(kept => kept ?? [])
  const sent = () => send.mock.calls.map(([w]) => w.path)
  const post = (path: string) => box.enqueue({ kind: 'answer', method: 'POST', path, body: { path } })
  /* the answer the server gives each path, which a poison write keeps getting */
  const serverSays = (answers: Record<string, SendResult>) =>
    send.mockImplementation(async w => answers[w.path] ?? ok())
  /* as offline/sync.ts does while writes are stalled: try again, a set number of times */
  const retries = async (times: number) => { for (let n = 0; n < times; n++) await box.drain() }

  beforeEach(() => {
    store = memoryStore()
    ids = 0
    send = vi.fn(async () => unreachable)
    answering = vi.fn(async () => true)
    box = createOutbox({ store, user: () => 'bryan', send, answering, now: () => 1000, newId: () => `id-${++ids}`, reachable: () => false })
    box.register('answer', { what: 'an answer' })
  })

  test('it is set aside after a set number of server errors, kept and reported, and the later writes are sent in order', async () => {
    const onParked = vi.fn()
    box.register('answer', { what: 'an answer', onParked })
    await post('/poison')
    await post('/b')
    await post('/c')
    serverSays({ '/poison': status(500) })

    await retries(PARK_AFTER_SERVER_ERRORS - 1)
    // not yet: it is still at the head, and nothing behind it has gone
    expect(sent()).toEqual(Array(PARK_AFTER_SERVER_ERRORS - 1).fill('/poison'))
    expect(box.getState()).toMatchObject({ writes: 3, stalled: true, parked: [] })

    await box.drain()

    expect(sent().slice(-3)).toEqual(['/poison', '/b', '/c'])
    // kept, not deleted
    expect((await queue()).map(w => [w.path, w.parked ?? false])).toEqual([['/poison', true]])
    expect(box.getState()).toMatchObject({ writes: 0, answers: 0, kinds: {}, stalled: false, dropped: [] })
    expect(box.getState().parked).toEqual([expect.objectContaining({ what: 'an answer', answers: 1 })])
    expect(onParked).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: '/poison' }))
    // and it is not sent again by itself
    send.mockClear()
    await box.drain()
    expect(send).not.toHaveBeenCalled()
  })

  test('an outage parks nothing: no answer at all, however often', async () => {
    await post('/a')
    await post('/b')
    send.mockResolvedValue(unreachable)

    await retries(PARK_AFTER_SERVER_ERRORS * 4)

    expect((await queue()).map(w => [w.path, w.parked ?? false, w.failures ?? 0])).toEqual([['/a', false, 0], ['/b', false, 0]])
    expect(box.getState()).toMatchObject({ writes: 2, stalled: true, parked: [] })
  })

  test('an outage parks nothing: the host answering for a server that is not there', async () => {
    await post('/a')
    send.mockResolvedValue(status(502))
    await retries(PARK_AFTER_SERVER_ERRORS * 2)
    send.mockResolvedValue(status(503))
    await retries(PARK_AFTER_SERVER_ERRORS * 2)

    expect((await queue()).map(w => w.parked ?? false)).toEqual([false])
    expect(box.getState().parked).toEqual([])
  })

  test('an outage parks nothing: a server that fails on every request fails the question put to it too', async () => {
    await post('/a')
    await post('/b')
    send.mockResolvedValue(status(500))
    answering.mockResolvedValue(false)

    await retries(PARK_AFTER_SERVER_ERRORS * 4)

    // the head is the only write tried, and it is still the head
    expect(new Set(sent())).toEqual(new Set(['/a']))
    expect((await queue()).map(w => [w.path, w.parked ?? false])).toEqual([['/a', false], ['/b', false]])
    expect(box.getState()).toMatchObject({ writes: 2, stalled: true, parked: [] })

    // the outage ends, and everything goes in order
    send.mockClear()
    send.mockResolvedValue(ok())
    await box.drain()
    expect(sent()).toEqual(['/a', '/b'])
    expect(await queue()).toEqual([])
  })

  test('the server is asked whether it is answering only once a write has had its fill of errors', async () => {
    await post('/poison')
    serverSays({ '/poison': status(500) })
    await retries(PARK_AFTER_SERVER_ERRORS - 1)
    expect(answering).not.toHaveBeenCalled()
    await box.drain()
    expect(answering).toHaveBeenCalledTimes(1)
  })

  async function setAside() {
    await post('/poison')
    await post('/b')
    serverSays({ '/poison': status(500) })
    await retries(PARK_AFTER_SERVER_ERRORS)
    expect(box.getState().parked).toHaveLength(1)
    send.mockClear()
  }

  test('a write set aside can be tried again, and is sent when the server now takes it', async () => {
    await setAside()
    const onSent = vi.fn()
    box.register('answer', { what: 'an answer', onSent })
    serverSays({})

    await box.retryParked()

    expect(sent()).toEqual(['/poison'])
    expect(await queue()).toEqual([])
    expect(box.getState()).toMatchObject({ writes: 0, parked: [], dropped: [] })
    expect(onSent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: '/poison' }), null)
  })

  test('tried again and failed again, it is set aside and reported again after that one try', async () => {
    await setAside()

    await box.retryParked()

    expect(sent()).toEqual(['/poison'])
    expect((await queue()).map(w => [w.path, w.parked ?? false])).toEqual([['/poison', true]])
    expect(box.getState().parked).toHaveLength(1)
  })

  test('tried again and refused, it is dropped and the refusal is reported', async () => {
    await setAside()
    serverSays({ '/poison': status(400, 'A written answer is 8000 characters at most.') })

    await box.retryParked()

    expect(await queue()).toEqual([])
    expect(box.getState().parked).toEqual([])
    expect(box.getState().dropped).toEqual(['Study OS could not sync an answer. A written answer is 8000 characters at most.'])
  })

  test('a write set aside is still this browser\'s newest copy of what it replaces, and is not one of its kind waiting', async () => {
    await box.enqueue({ kind: 'answer', method: 'PUT', path: '/quiz/1', body: { answers: 2 }, replaceKey: 'quiz/1' })
    serverSays({ '/quiz/1': status(500) })
    await retries(PARK_AFTER_SERVER_ERRORS)

    expect((await box.waiting('quiz/1'))?.body).toEqual({ answers: 2 })
    expect(await box.queued('answer')).toEqual([])
  })

  test('reload reads what is set aside for the account back from the store', async () => {
    await setAside()
    const again = createOutbox({ store, user: () => 'bryan', send, now: () => 0, newId: () => 'n' })
    again.register('answer', { what: 'an answer' })
    await again.reload()
    expect(again.getState()).toMatchObject({ writes: 0, parked: [expect.objectContaining({ what: 'an answer' })] })
  })
})

/* two tabs: one store, and a channel that hands each message to every tab but the one that sent it */
function twoTabs() {
  const store = memoryStore()
  const heard: ((message: TabMessage) => void)[][] = [[], []]
  const tabs = (me: number): Tabs => ({
    post: message => heard.forEach((listeners, tab) => { if (tab !== me) listeners.forEach(listener => listener(structuredClone(message))) }),
    listen: listener => { heard[me].push(listener) },
  })
  let ids = 0
  const tab = (me: number, send: (write: QueuedWrite) => Promise<SendResult>) =>
    createOutbox({ store, user: () => 'bryan', send, now: () => 0, newId: () => `id-${++ids}`, tabs: tabs(me), reachable: () => false })
  return { store, tab }
}

describe('a write sent by another tab', () => {
  test('the tab that queued it hears how it ended, with the server\'s answer', async () => {
    const { tab } = twoTabs()
    const waitingTab = tab(0, async () => unreachable)
    const otherTab = tab(1, async () => ok({ attemptId: 7 }))
    const onSent = vi.fn()
    waitingTab.register('answer', { what: 'an answer', onSent })
    otherTab.register('answer', { what: 'an answer' })
    await waitingTab.enqueue({ kind: 'answer', method: 'POST', path: '/a', body: {}, replaceKey: 'answer:1:2:abc' })
    expect(waitingTab.getState().writes).toBe(1)

    // the connection is back, and the other tab's drain gets there first
    await otherTab.drain()

    await vi.waitFor(() => expect(onSent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ path: '/a', replaceKey: 'answer:1:2:abc' }), { attemptId: 7 }))
    await vi.waitFor(() => expect(waitingTab.getState().writes).toBe(0))
  })

  test('a refusal reaches the tab that queued it too, and its banner', async () => {
    const { tab } = twoTabs()
    const waitingTab = tab(0, async () => unreachable)
    const otherTab = tab(1, async () => status(400, 'That question is gone.'))
    const onDropped = vi.fn()
    waitingTab.register('answer', { what: 'an answer', onDropped })
    otherTab.register('answer', { what: 'an answer' })
    await waitingTab.enqueue({ kind: 'answer', method: 'POST', path: '/a' })

    await otherTab.drain()

    await vi.waitFor(() => expect(onDropped).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: '/a' }), 'That question is gone.'))
    expect(waitingTab.getState().dropped).toEqual(['Study OS could not sync an answer. That question is gone.'])
  })

  test('a write another tab set aside shows as set aside here', async () => {
    const { tab } = twoTabs()
    const waitingTab = tab(0, async () => unreachable)
    const otherTab = tab(1, async () => status(500))
    waitingTab.register('answer', { what: 'an answer' })
    otherTab.register('answer', { what: 'an answer' })
    await waitingTab.enqueue({ kind: 'answer', method: 'POST', path: '/a' })

    for (let n = 0; n < PARK_AFTER_SERVER_ERRORS; n++) await otherTab.drain()

    await vi.waitFor(() => expect(waitingTab.getState()).toMatchObject({ writes: 0, parked: [expect.objectContaining({ what: 'an answer' })] }))
  })

  test('a message about another account\'s write, or one that is not a message at all, is left alone', async () => {
    const store = memoryStore()
    let tell: (message: TabMessage) => void = () => {}
    const onSent = vi.fn()
    const box = createOutbox({
      store, user: () => 'bryan', send: async () => unreachable, now: () => 0, newId: () => 'one', reachable: () => false,
      tabs: { post: () => undefined, listen: listener => { tell = listener } },
    })
    box.register('answer', { what: 'an answer', onSent })

    tell({ type: 'sent', user: 'ana', write: write('a'), body: null })
    tell('hello' as unknown as TabMessage)
    tell(null as unknown as TabMessage)
    await Promise.resolve()

    expect(onSent).not.toHaveBeenCalled()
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

describe('what counts as the server taking a queued write', () => {
  beforeEach(() => {
    setStore(memoryStore())
    setUser('bryan')
    reportOutcome('answered')
    vi.spyOn(console, 'debug').mockImplementation(() => undefined)
    outbox.register('answer', { what: 'an answer' })
  })

  afterEach(async () => {
    setUser(null)
    await outbox.reload()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const html = () => new Response('<!doctype html><title>Study OS</title>', { status: 200, headers: { 'content-type': 'text/html' } })
  const queued = () => getStoreNow().get<Queue>(`${userPrefix('bryan')}outbox`).then(kept => (kept ?? []).length)

  test('a page of HTML with a 200 is not the server\'s answer: the write stays, and nothing is told it was sent', async () => {
    const onSent = vi.fn()
    outbox.register('answer', { what: 'an answer', onSent })
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => html()))
    await outbox.enqueue({ kind: 'answer', method: 'POST', path: '/api/study/answer', body: { questionId: 5 } })
    await outbox.drain()

    expect(await queued()).toBe(1)
    expect(outbox.getState()).toMatchObject({ writes: 1, stalled: true })
    expect(onSent).not.toHaveBeenCalled()
  })

  test('an empty 204 is the answer to a delete, and to nothing else', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(null, { status: 204 })))
    await outbox.enqueue({ kind: 'answer', method: 'POST', path: '/api/study/answer', body: { questionId: 5 } })
    await outbox.drain()
    expect(await queued()).toBe(1)

    // on a store of its own, so the post is not ahead of it in the line
    setStore(memoryStore())
    await outbox.reload()
    await outbox.enqueue({ kind: 'answer', method: 'DELETE', path: '/api/courses/1/quiz/progress' })
    await outbox.drain()
    expect(await queued()).toBe(0)
  })

  test.each([
    ['POST', 200, 'application/json', true],
    ['PUT', 200, 'application/json;charset=UTF-8', true],
    ['DELETE', 204, null, true],
    ['DELETE', 200, 'application/json', true],
    ['POST', 200, 'text/html', false],
    ['POST', 200, null, false],
    ['PUT', 204, null, false],
    ['POST', 204, null, false],
    ['DELETE', 200, 'text/html', false],
  ] as const)('%s answered %i %s: taken is %s', (method, status, type, taken) => {
    expect(isExpectedAnswer(method, status, type)).toBe(taken)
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
