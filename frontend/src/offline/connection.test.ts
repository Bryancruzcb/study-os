import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'
import {
  getConnection, getReconnects, nextConnection, onConnectionChange, outcomeOfStatus, reportOutcome,
  untilOnline, useConnection, watchConnection, type Connection, type Outcome,
} from './connection'
import { PING_RETRY_MS } from './timing'

describe('the next value of the cell', () => {
  const all: Connection[] = ['online', 'offline', 'waking']

  test.each(all)('from %s, an answered request means online', from => {
    expect(nextConnection(from, { type: 'request', outcome: 'answered' })).toBe('online')
  })

  test.each(all)('from %s, a request with no answer at all means offline', from => {
    expect(nextConnection(from, { type: 'request', outcome: 'unreachable' })).toBe('offline')
  })

  test.each(all)('from %s, a request held past its timeout, or the host\'s 503, means waking', from => {
    expect(nextConnection(from, { type: 'request', outcome: 'timeout' })).toBe('waking')
    expect(nextConnection(from, { type: 'request', outcome: 'waking' })).toBe('waking')
  })

  test.each(all)('from %s, the browser losing its network means offline', from => {
    expect(nextConnection(from, { type: 'browser', online: false })).toBe('offline')
  })

  test.each(all)('from %s, the browser getting its network back proves nothing about the server', from => {
    expect(nextConnection(from, { type: 'browser', online: true })).toBe(from)
  })

  test('only a 503 is the host saying the service is starting', () => {
    expect(outcomeOfStatus(503)).toBe('waking')
    expect([200, 204, 401, 404, 500, 502].map(outcomeOfStatus)).toEqual(Array(6).fill('answered'))
  })
})

describe('the cell', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    reportOutcome('answered')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('listeners hear a change, not a repeat of the same value, and stop after they unsubscribe', () => {
    const heard = vi.fn()
    const stop = onConnectionChange(heard)
    reportOutcome('unreachable')
    reportOutcome('unreachable')
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
    reportOutcome('answered')
    expect(heard).toHaveBeenCalledTimes(1)
  })

  test('each time the connection comes back is counted, for pages that load again when it does', () => {
    const before = getReconnects()
    reportOutcome('timeout')
    reportOutcome('answered')
    reportOutcome('answered')
    expect(getReconnects()).toBe(before + 1)
  })

  test('a component reads the cell and repaints when it changes', () => {
    const { result } = renderHook(() => useConnection())
    expect(result.current).toBe('online')
    act(() => reportOutcome('timeout'))
    expect(result.current).toBe('waking')
  })

  test('untilOnline resolves true the moment the connection is back, and false when patience runs out', async () => {
    await expect(untilOnline(1000)).resolves.toBe(true)

    reportOutcome('unreachable')
    const back = untilOnline(1000)
    reportOutcome('answered')
    await expect(back).resolves.toBe(true)

    reportOutcome('unreachable')
    const never = untilOnline(1000)
    await vi.advanceTimersByTimeAsync(1000)
    await expect(never).resolves.toBe(false)
  })

  describe('watched', () => {
    let answers: Outcome[]
    let ping: ReturnType<typeof vi.fn<() => Promise<Outcome>>>
    let stop: () => void

    beforeEach(() => {
      answers = []
      ping = vi.fn(async () => answers.shift() ?? 'timeout')
      stop = watchConnection(ping)
    })

    afterEach(() => stop())

    test('while online nothing is pinged', async () => {
      await vi.advanceTimersByTimeAsync(PING_RETRY_MS * 5)
      expect(ping).not.toHaveBeenCalled()
    })

    test('a waking server is pinged at once and then on the interval until it answers, and then no more', async () => {
      answers = ['timeout', 'waking', 'answered']
      reportOutcome('timeout')
      await vi.advanceTimersByTimeAsync(0)
      expect(ping).toHaveBeenCalledTimes(1)
      expect(getConnection()).toBe('waking')

      await vi.advanceTimersByTimeAsync(PING_RETRY_MS - 1)
      expect(ping).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(ping).toHaveBeenCalledTimes(2)
      expect(getConnection()).toBe('waking')

      await vi.advanceTimersByTimeAsync(PING_RETRY_MS)
      expect(ping).toHaveBeenCalledTimes(3)
      expect(getConnection()).toBe('online')

      await vi.advanceTimersByTimeAsync(PING_RETRY_MS * 5)
      expect(ping).toHaveBeenCalledTimes(3)
    })

    test('the browser going offline sets the cell, and coming back asks the server before believing it', async () => {
      answers = ['unreachable', 'answered']
      window.dispatchEvent(new Event('offline'))
      expect(getConnection()).toBe('offline')
      await vi.advanceTimersByTimeAsync(0)
      expect(ping).toHaveBeenCalledTimes(1)
      expect(getConnection()).toBe('offline')

      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(0)
      expect(ping).toHaveBeenCalledTimes(2)
      expect(getConnection()).toBe('online')
    })

    test('a request that is answered in the meantime ends the polling', async () => {
      reportOutcome('timeout')
      await vi.advanceTimersByTimeAsync(0)
      expect(ping).toHaveBeenCalledTimes(1)

      reportOutcome('answered')
      await vi.advanceTimersByTimeAsync(PING_RETRY_MS * 3)
      expect(ping).toHaveBeenCalledTimes(1)
    })

    test('after teardown nothing is pinged and the browser\'s events are ignored', async () => {
      stop()
      reportOutcome('timeout')
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(PING_RETRY_MS * 3)
      expect(ping).not.toHaveBeenCalled()

      reportOutcome('answered')
      window.dispatchEvent(new Event('offline'))
      expect(getConnection()).toBe('online')
    })
  })

  test('a visit that starts offline is pinged without waiting for a request to fail', async () => {
    reportOutcome('unreachable')
    const ping = vi.fn(async (): Promise<Outcome> => 'answered')
    const stop = watchConnection(ping)
    await vi.advanceTimersByTimeAsync(0)
    expect(ping).toHaveBeenCalledTimes(1)
    expect(getConnection()).toBe('online')
    stop()
  })
})
