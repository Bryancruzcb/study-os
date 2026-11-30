import { afterEach, beforeEach, vi } from 'vitest'
import { setUser } from '../auth'
import { ApiFailure } from '../errors'
import { getConnection, reportOutcome } from './connection'
import { request } from './transport'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  setUser('bryan')
  reportOutcome('answered')
})

afterEach(() => {
  setUser(null)
  reportOutcome('answered')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/* headers at once, then a body that never ends, until the request is given up on */
function stalledBody() {
  return vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('[{"id":'))
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('The operation was aborted.', 'AbortError')))
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
  })
}

test('a body that stalls after its headers is given up on at the request\'s limit, as a waking server', async () => {
  vi.stubGlobal('fetch', stalledBody())
  const ended = vi.fn()
  const reading = request('/api/courses/1/reviews', {}, 1_000).then(res => res.json())
  reading.then(ended, ended)

  await vi.advanceTimersByTimeAsync(999)
  expect(ended).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)

  expect(ended).toHaveBeenCalledTimes(1)
  expect(ended.mock.calls[0][0]).toBeInstanceOf(ApiFailure)
  expect((ended.mock.calls[0][0] as ApiFailure).kind).toBe('waking')
  expect(getConnection()).toBe('waking')
})

test('an answer that arrives whole is handed over as it came: status, headers and body', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () =>
    new Response(JSON.stringify({ id: 7 }), { status: 201, headers: { 'content-type': 'application/json', 'x-kept': 'yes' } })))

  const res = await request('/api/courses', { method: 'POST', body: '{}' })

  expect(res.status).toBe(201)
  expect(res.ok).toBe(true)
  expect(res.headers.get('x-kept')).toBe('yes')
  await expect(res.json()).resolves.toEqual({ id: 7 })
})

test.each([204, 304])('an answer with no body (%i) is handed over with none', async status => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(null, { status })))
  const res = await request('/api/courses/1/quiz/progress')
  expect(res.status).toBe(status)
  await expect(res.text()).resolves.toBe('')
})

test('a connection lost part-way through the body is no answer at all', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.error(new TypeError('network error')) },
  }), { status: 200, headers: { 'content-type': 'application/json' } })))

  await expect(request('/api/courses/overview')).rejects.toMatchObject({ kind: 'offline' })
  expect(getConnection()).toBe('offline')
})

test('a background read that is held past its limit fails without saying the server is waking', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')))
  })))
  const ended = vi.fn()
  request('/api/courses/1/reviews', {}, 1_000, { quiet: true }).then(ended, ended)

  await vi.advanceTimersByTimeAsync(1_000)

  expect((ended.mock.calls[0][0] as ApiFailure).kind).toBe('waking')
  expect(getConnection()).toBe('online')
})
