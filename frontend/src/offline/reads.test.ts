import { afterEach, beforeEach, vi } from 'vitest'
import { ApiFailure } from '../errors'
import { cachedRead, savedKey, type ReadDeps, type Saved } from './reads'
import { memoryStore, type Store } from './store'

const GRACE = 500
const KEY = '/api/courses/overview'

let store: Store
let user: string | null
let writtenAt: number
let backOnline: boolean
let online: boolean
let announce: ReturnType<typeof vi.fn<ReadDeps['announce']>>
let noteStale: ReturnType<typeof vi.fn<ReadDeps['noteStale']>>

const deps = (): ReadDeps => ({
  store,
  user: () => user,
  now: Date.now,
  graceMs: GRACE,
  writtenAt: () => writtenAt,
  untilOnline: async () => backOnline,
  online: () => online,
  announce,
  noteStale,
})

/* a request whose answer the test lands when it chooses */
function slow<T>() {
  let land: (value: T) => void = () => {}
  let fail: (error: unknown) => void = () => {}
  const load = vi.fn(() => new Promise<T>((resolve, reject) => { land = resolve; fail = reject }))
  return { load, land: (value: T) => land(value), fail: (error: unknown) => fail(error) }
}

/* what a promise has come to so far, without waiting for it */
function watch<T>(promise: Promise<T>) {
  const seen: { value?: T; error?: unknown; done: boolean } = { done: false }
  promise.then(value => { seen.value = value; seen.done = true }, error => { seen.error = error; seen.done = true })
  return seen
}

const saved = () => store.get<Saved<string[]>>(savedKey('bryan', KEY))
const save = (value: string[], savedAt = Date.now()) => store.set(savedKey('bryan', KEY), { value, savedAt })

const offline = () => new ApiFailure('offline', 'no answer')
const waking = () => new ApiFailure('waking', 'still waking', 503)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-21T18:00:00Z'))
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  store = memoryStore()
  user = 'bryan'
  writtenAt = 0
  backOnline = false
  online = true
  announce = vi.fn()
  noteStale = vi.fn()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('with nothing saved, the read waits for the network however long it takes, then saves the answer', async () => {
  const { load, land } = slow<string[]>()
  const seen = watch(cachedRead(KEY, load, deps()))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(seen.done).toBe(false)

  land(['CS 149'])
  await vi.advanceTimersByTimeAsync(0)

  expect(seen.value).toEqual(['CS 149'])
  expect(await saved()).toEqual({ value: ['CS 149'], savedAt: Date.parse('2026-11-21T18:00:00Z') })
  expect(announce).not.toHaveBeenCalled()
})

test('with nothing saved, a failure is thrown, since there is nothing to show in its place', async () => {
  const failed = offline()
  await expect(cachedRead(KEY, () => Promise.reject(failed), deps())).rejects.toBe(failed)
  expect(await saved()).toBeUndefined()
  expect(noteStale).not.toHaveBeenCalled()
})

test('with nothing saved and the server waking, the read waits for it and asks once more', async () => {
  backOnline = true
  const load = vi.fn<() => Promise<string[]>>().mockRejectedValueOnce(waking()).mockResolvedValueOnce(['CS 149'])

  await expect(cachedRead(KEY, load, deps())).resolves.toEqual(['CS 149'])
  expect(load).toHaveBeenCalledTimes(2)
})

test('a server that does not wake within the read\'s patience fails the read', async () => {
  backOnline = false
  const failed = waking()
  const load = vi.fn<() => Promise<string[]>>().mockRejectedValue(failed)

  await expect(cachedRead(KEY, load, deps())).rejects.toBe(failed)
  expect(load).toHaveBeenCalledTimes(1)
})

test('with a saved copy and a fast network, the network\'s answer is returned and saved', async () => {
  await save(['old'])
  const { load, land } = slow<string[]>()
  const seen = watch(cachedRead(KEY, load, deps()))
  await vi.advanceTimersByTimeAsync(GRACE - 1)
  expect(seen.done).toBe(false)

  land(['new'])
  await vi.advanceTimersByTimeAsync(0)

  expect(seen.value).toEqual(['new'])
  expect((await saved())?.value).toEqual(['new'])
  expect(announce).not.toHaveBeenCalled()
})

test('with a saved copy and a slow network, the copy is returned after a short wait and the answer is announced when it lands', async () => {
  await save(['old'])
  const { load, land } = slow<string[]>()
  const seen = watch(cachedRead(KEY, load, deps()))

  await vi.advanceTimersByTimeAsync(GRACE)
  expect(seen.value).toEqual(['old'])
  expect(announce).not.toHaveBeenCalled()

  land(['new'])
  await vi.advanceTimersByTimeAsync(0)
  expect(announce).toHaveBeenCalledExactlyOnceWith(KEY, ['new'])
  expect((await saved())?.value).toEqual(['new'])
  expect(noteStale).not.toHaveBeenCalled()
})

test('a late answer that says what the copy said is saved but not announced', async () => {
  await save(['same'])
  const { load, land } = slow<string[]>()
  const seen = watch(cachedRead(KEY, load, deps()))
  await vi.advanceTimersByTimeAsync(GRACE)
  expect(seen.value).toEqual(['same'])
  const before = (await saved())?.savedAt

  vi.setSystemTime(new Date('2026-11-21T18:05:00Z'))
  land(['same'])
  await vi.advanceTimersByTimeAsync(0)

  expect(announce).not.toHaveBeenCalled()
  // saved under the time its request was sent, which is still the first moment
  expect((await saved())?.savedAt).toBe(before)
})

test.each([
  ['no answer at all', () => new ApiFailure('offline', 'no answer')],
  ['a server still waking', () => new ApiFailure('waking', 'still waking', 503)],
  ['a server error', () => new ApiFailure('server', 'a problem on the server', 500)],
])('with a saved copy, %s returns the copy and notes when it was saved', async (_what, failure) => {
  const savedAt = Date.parse('2026-11-21T09:30:00Z')
  await save(['old'], savedAt)

  await expect(cachedRead(KEY, () => Promise.reject(failure()), deps())).resolves.toEqual(['old'])

  expect(noteStale).toHaveBeenCalledExactlyOnceWith(KEY, savedAt, expect.any(Function))
  expect((await saved())?.value).toEqual(['old'])
})

test('the note carries the way to ask again, which announces the answer once the server is back', async () => {
  await save(['old'])
  const load = vi.fn<() => Promise<string[]>>().mockRejectedValueOnce(offline()).mockResolvedValueOnce(['new'])
  await cachedRead(KEY, load, deps())
  const again = noteStale.mock.calls[0][2]

  await again()

  expect(announce).toHaveBeenCalledExactlyOnceWith(KEY, ['new'])
  expect((await saved())?.value).toEqual(['new'])
})

test('asking again while the server is still gone notes the copy as stale again', async () => {
  await save(['old'])
  const load = vi.fn<() => Promise<string[]>>().mockRejectedValue(offline())
  await cachedRead(KEY, load, deps())

  await noteStale.mock.calls[0][2]()

  expect(noteStale).toHaveBeenCalledTimes(2)
  expect(announce).not.toHaveBeenCalled()
})

test('a slow request that fails in the end leaves the copy on screen, noted as stale', async () => {
  await save(['old'])
  const { load, fail } = slow<string[]>()
  const seen = watch(cachedRead(KEY, load, deps()))
  await vi.advanceTimersByTimeAsync(GRACE)
  expect(seen.value).toEqual(['old'])

  fail(waking())
  await vi.advanceTimersByTimeAsync(0)

  expect(noteStale).toHaveBeenCalledTimes(1)
  expect(announce).not.toHaveBeenCalled()
})

test('a refusal means the thing is gone, so the copy is dropped and the refusal thrown', async () => {
  await save(['old'])
  const refused = new ApiFailure('refused', "That isn't there any more.", 404)

  await expect(cachedRead(KEY, () => Promise.reject(refused), deps())).rejects.toBe(refused)
  expect(await saved()).toBeUndefined()
})

test('a 401 is thrown and the copy is kept for when the account signs back in', async () => {
  await save(['old'])
  const signedOut = new ApiFailure('signed-out', 'Your sign-in ended.', 401)

  await expect(cachedRead(KEY, () => Promise.reject(signedOut), deps())).rejects.toBe(signedOut)
  expect((await saved())?.value).toEqual(['old'])
})

test('a copy older than this visit\'s last write is not trusted: the read waits for the network in full', async () => {
  await save(['before the write'])
  vi.setSystemTime(new Date('2026-11-21T18:00:10Z'))
  writtenAt = Date.now()
  const { load, land } = slow<string[]>()
  const seen = watch(cachedRead(KEY, load, deps()))

  await vi.advanceTimersByTimeAsync(GRACE * 10)
  expect(seen.done).toBe(false)

  land(['after the write'])
  await vi.advanceTimersByTimeAsync(0)
  expect(seen.value).toEqual(['after the write'])
})

test('and when that network fails, the copy still stands in', async () => {
  await save(['before the write'])
  writtenAt = Date.now() + 1

  await expect(cachedRead(KEY, () => Promise.reject(offline()), deps())).resolves.toEqual(['before the write'])
  expect(noteStale).toHaveBeenCalledTimes(1)
})

test('with the server already known not to be answering, that copy is shown at once and the answer follows', async () => {
  await save(['before the write'])
  vi.setSystemTime(new Date('2026-11-21T18:00:10Z'))
  writtenAt = Date.now()
  online = false
  const { load, land } = slow<string[]>()
  const seen = watch(cachedRead(KEY, load, deps()))

  // no wait at all: not the grace, and not the request's own timeout
  await vi.advanceTimersByTimeAsync(0)
  expect(seen.value).toEqual(['before the write'])
  expect(load).toHaveBeenCalledTimes(1)

  land(['after the write'])
  await vi.advanceTimersByTimeAsync(0)
  expect(announce).toHaveBeenCalledExactlyOnceWith(KEY, ['after the write'])
  expect((await saved())?.value).toEqual(['after the write'])
})

test('and when that request fails too, the copy is noted as stale', async () => {
  await save(['before the write'])
  writtenAt = Date.now() + 1
  online = false
  const { load, fail } = slow<string[]>()
  const seen = watch(cachedRead(KEY, load, deps()))
  await vi.advanceTimersByTimeAsync(0)
  expect(seen.value).toEqual(['before the write'])

  fail(waking())
  await vi.advanceTimersByTimeAsync(0)
  expect(noteStale).toHaveBeenCalledTimes(1)
})

describe('a read that has to come from the server', () => {
  test('waits for the network however fresh the copy is, and returns its answer', async () => {
    await save(['this device, earlier'])
    const { load, land } = slow<string[]>()
    const seen = watch(cachedRead(KEY, load, deps(), { fromServer: true }))

    await vi.advanceTimersByTimeAsync(GRACE * 10)
    expect(seen.done).toBe(false)

    land(['another device, since'])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.value).toEqual(['another device, since'])
    expect((await saved())?.value).toEqual(['another device, since'])
  })

  test.each([
    ['no answer at all', offline],
    ['a waking server', waking],
    ['a server error', () => new ApiFailure('server', 'broken', 500)],
  ])('falls back to the copy on a real failure: %s', async (_what, failure) => {
    await save(['this device, earlier'])
    await expect(cachedRead(KEY, () => Promise.reject(failure()), deps(), { fromServer: true })).resolves.toEqual(['this device, earlier'])
    expect(noteStale).toHaveBeenCalledTimes(1)
  })

  test('with the server known not to be answering, the copy is all there is, and a later answer is announced', async () => {
    await save(['this device, earlier'])
    online = false
    const { load, land } = slow<string[]>()
    const seen = watch(cachedRead(KEY, load, deps(), { fromServer: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.value).toEqual(['this device, earlier'])

    land(['another device, since'])
    await vi.advanceTimersByTimeAsync(0)
    expect(announce).toHaveBeenCalledExactlyOnceWith(KEY, ['another device, since'])
  })
})

test('with nobody signed in nothing is saved', async () => {
  user = null
  await expect(cachedRead(KEY, async () => ['CS 149'], deps())).resolves.toEqual(['CS 149'])
  expect(await store.keys()).toEqual([])
})

test('each account has its own copies', async () => {
  await cachedRead(KEY, async () => ['bryan\'s'], deps())
  user = 'ana'
  const { load } = slow<string[]>()
  const seen = watch(cachedRead(KEY, load, deps()))
  await vi.advanceTimersByTimeAsync(GRACE * 4)

  // ana has no copy, so she is not handed bryan's
  expect(seen.done).toBe(false)
  expect(await store.keys()).toEqual([savedKey('bryan', KEY)])
})

test('an answer that lands after the account changed is not saved', async () => {
  const { load, land } = slow<string[]>()
  const seen = watch(cachedRead(KEY, load, deps()))
  await vi.advanceTimersByTimeAsync(0)
  user = 'ana'

  land(['bryan\'s'])
  await vi.advanceTimersByTimeAsync(0)

  expect(seen.value).toEqual(['bryan\'s'])
  expect(await store.keys()).toEqual([])
})

test('an older request that lands last does not overwrite a newer answer', async () => {
  const first = slow<string[]>()
  const reading = watch(cachedRead(KEY, first.load, deps()))
  await vi.advanceTimersByTimeAsync(0)
  vi.setSystemTime(new Date('2026-11-21T18:00:05Z'))
  await cachedRead(KEY, async () => ['newer'], deps())

  first.land(['older'])
  await vi.advanceTimersByTimeAsync(0)

  expect(reading.value).toEqual(['older'])
  expect((await saved())?.value).toEqual(['newer'])
})
