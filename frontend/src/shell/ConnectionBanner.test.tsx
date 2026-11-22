import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, vi } from 'vitest'
import { setUser } from '../auth'
import { reportOutcome } from '../offline/connection'
import { outbox } from '../offline/outbox'
import { read, resetStale } from '../offline/saved'
import { ApiFailure } from '../errors'
import { memoryStore, setStore } from '../offline/store'
import { BANNER_SETTLE_MS } from '../offline/timing'
import ConnectionBanner from './ConnectionBanner'

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(BANNER_SETTLE_MS) })
const banner = () => screen.getByRole('status')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 10, 21, 14, 30))
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  setStore(memoryStore())
  setUser('bryan')
  reportOutcome('answered')
  resetStale()
})

afterEach(async () => {
  await outbox.reload()
  setUser(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

test('online, the status region is there and empty, so its first line will be read out', async () => {
  render(<ConnectionBanner />)
  await settle()
  expect(banner()).toBeEmptyDOMElement()
})

test('offline says so once the loss has lasted, and clears at once when the connection is back', async () => {
  render(<ConnectionBanner />)
  act(() => reportOutcome('unreachable'))
  // a blip does not flash the banner
  await act(async () => { await vi.advanceTimersByTimeAsync(BANNER_SETTLE_MS - 1) })
  expect(banner()).toBeEmptyDOMElement()

  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(banner()).toHaveTextContent("You're offline.")

  act(() => reportOutcome('answered'))
  expect(banner()).toBeEmptyDOMElement()
})

test('a request that fails and is answered on the next try never shows the banner', async () => {
  render(<ConnectionBanner />)
  act(() => reportOutcome('timeout'))
  await act(async () => { await vi.advanceTimersByTimeAsync(BANNER_SETTLE_MS - 100) })
  act(() => reportOutcome('answered'))
  await settle()
  expect(banner()).toBeEmptyDOMElement()
})

test('a waking server gets its own sentence', async () => {
  render(<ConnectionBanner />)
  act(() => reportOutcome('timeout'))
  await settle()
  expect(banner()).toHaveTextContent('Waking the server. This can take a minute.')
})

test('offline with a saved copy on screen, the line says when it was saved', async () => {
  await read('/api/courses/overview', async () => ['CS 149'])
  vi.setSystemTime(new Date(2026, 10, 21, 16, 0))
  render(<ConnectionBanner />)
  act(() => reportOutcome('unreachable'))
  await act(async () => {
    await read('/api/courses/overview', () => Promise.reject(new ApiFailure('offline', 'no answer')))
  })
  await settle()
  expect(banner()).toHaveTextContent("You're offline. Showing what was saved today at 2:30 PM.")
})

test('answers that have not reached the server are counted while offline', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
  outbox.register('test-answer', { what: 'an answer' })
  render(<ConnectionBanner />)
  await act(async () => {
    await outbox.enqueue({ kind: 'test-answer', method: 'POST', path: '/api/study/answer', body: { n: 1 } })
    await outbox.enqueue({ kind: 'test-answer', method: 'POST', path: '/api/study/answer', body: { n: 2 } })
    await outbox.drain()
  })
  await settle()
  expect(banner()).toHaveTextContent("You're offline. 2 answers waiting to sync.")
})

test('a saved change the server refused is reported as an alert that can be dismissed', async () => {
  vi.useRealTimers()
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () =>
    new Response(JSON.stringify({ error: 'That question was retired.' }), { status: 409, headers: { 'content-type': 'application/json' } })))
  outbox.register('test-answer', { what: 'an answer' })
  render(<ConnectionBanner />)
  await act(async () => {
    await outbox.enqueue({ kind: 'test-answer', method: 'POST', path: '/api/study/answer', body: { n: 1 } })
    await outbox.drain()
  })

  expect(screen.getByRole('alert')).toHaveTextContent('Study OS could not sync an answer. That question was retired.')
  await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
