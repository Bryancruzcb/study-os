import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, vi } from 'vitest'
import { setUser } from '../auth'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reportOutcome } from '../offline/connection'
import { PARK_AFTER_SERVER_ERRORS, outbox } from '../offline/outbox'
import { read, resetStale } from '../offline/saved'
import { ApiFailure } from '../errors'
import { memoryStore, setStore } from '../offline/store'
import { BANNER_SETTLE_MS } from '../offline/timing'
import { LATEST, cacheNames } from '../sw/routes'
import { reloadForUpdate, reportMissingFile, resetUpdate } from '../offline/update'
import ConnectionBanner from './ConnectionBanner'

// the reload itself is the browser's; everything else in the module is the real thing
vi.mock('../offline/update', async original => ({
  ...(await original<typeof import('../offline/update')>()),
  reloadForUpdate: vi.fn(),
}))

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(BANNER_SETTLE_MS) })
const banner = () => screen.getByRole('status')
// the bar a sighted student reads, which carries the count the spoken line leaves out
const bar = () => document.querySelector<HTMLElement>('p.banner')!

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
  expect(bar()).toHaveTextContent("You're offline. 2 answers waiting to sync.")
})

test('the count is on the bar and not in what is read out, so each answer given offline is not announced over again', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
  outbox.register('test-answer', { what: 'an answer' })
  render(<ConnectionBanner />)
  const queue = (n: number) => act(async () => {
    await outbox.enqueue({ kind: 'test-answer', method: 'POST', path: '/api/study/answer', body: { n } })
    await outbox.drain()
  })
  await queue(1)
  await settle()
  const said = banner().textContent
  expect(said).toBe("You're offline. Answers waiting to sync.")
  expect(bar()).toHaveTextContent("You're offline. 1 answer waiting to sync.")

  // a live region is read out again whenever its text changes; this one's does not
  const changes: MutationRecord[] = []
  const watching = new MutationObserver(records => changes.push(...records))
  watching.observe(banner(), { childList: true, characterData: true, subtree: true })
  await queue(2)
  await queue(3)
  await settle()
  changes.push(...watching.takeRecords())
  watching.disconnect()

  expect(bar()).toHaveTextContent("You're offline. 3 answers waiting to sync.")
  expect(banner().textContent).toBe(said)
  expect(changes).toEqual([])
})

test('the region that is read out is never taken out of the accessibility tree while it is empty', async () => {
  render(<ConnectionBanner />)
  await settle()
  // it is the same element before and after its first line, and it is not the bar that collapses
  const region = banner()
  expect(region).toBeEmptyDOMElement()
  expect(region).not.toHaveClass('banner')
  expect([...region.classList]).toEqual(['visually-hidden'])
  act(() => reportOutcome('unreachable'))
  await settle()
  expect(banner()).toBe(region)
  expect(region).toHaveTextContent("You're offline.")

  // jsdom loads no stylesheet, so the rule itself is read: hidden from sight, not from a screen reader
  const styles = join(dirname(fileURLToPath(import.meta.url)), '..', 'styles')
  const rule = /\.visually-hidden[^{]*\{([^}]*)\}/.exec(readFileSync(join(styles, 'base.css'), 'utf8'))?.[1] ?? ''
  expect(rule).toContain('clip-path')
  expect(rule).not.toMatch(/display:\s*none|visibility:\s*hidden/)
  const everyRule = ['base.css', 'shell.css'].map(file => readFileSync(join(styles, file), 'utf8')).join('\n')
  for (const hidden of everyRule.matchAll(/([^{}]*)\{[^}]*display:\s*none[^}]*\}/g)) {
    expect(hidden[1]).not.toMatch(/visually-hidden|\[role=.?status/)
  }
})

test('a write the server kept failing on is reported with a way to try it again', async () => {
  vi.useRealTimers()
  let failing = true
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
    if (url === '/api/auth/me') return new Response(JSON.stringify({ username: 'bryan' }), { status: 200, headers: { 'content-type': 'application/json' } })
    return failing ? new Response(null, { status: 500 }) : new Response(JSON.stringify({ id: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  outbox.register('test-answer', { what: 'an answer' })
  render(<ConnectionBanner />)
  await act(async () => {
    await outbox.enqueue({ kind: 'test-answer', method: 'POST', path: '/api/study/answer', body: { n: 1 } })
    for (let n = 0; n < PARK_AFTER_SERVER_ERRORS; n++) await outbox.drain()
  })

  const alert = screen.getByRole('alert')
  expect(alert).toHaveTextContent('Study OS could not sync an answer. The server kept failing on it, so it is kept on this device.')

  failing = false
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  expect(outbox.getState()).toMatchObject({ writes: 0, parked: [] })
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

test('a newer version that a missing file brought to light is offered with a Reload, and nothing reloads until it is pressed', async () => {
  vi.useRealTimers()
  // this page loaded the old build's script; the newest build installed here is another
  document.head.innerHTML = '<script type="module" src="/assets/index-old.js"></script>'
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: async () => ({ installing: null, waiting: {}, update: async () => undefined }) },
  })
  const kept: Record<string, Record<string, string>> = {
    [LATEST.cache]: { [LATEST.key]: 'next' },
    [cacheNames('next').shell]: { '/index.html': '', '/assets/index-next.js': '' },
  }
  vi.stubGlobal('caches', {
    open: async (name: string) => ({
      match: async (key: string) => (kept[name]?.[key] === undefined ? undefined : new Response(kept[name][key])),
      keys: async () => Object.keys(kept[name] ?? {}).map(path => new Request(`http://localhost${path}`)),
    }),
  })
  resetUpdate()
  render(<ConnectionBanner />)
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument()

  await act(async () => { await reportMissingFile() })

  expect(screen.getByRole('alert')).toHaveTextContent('A new version of Study OS is ready. Reload to use it.')
  expect(reloadForUpdate).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Reload' }))
  expect(reloadForUpdate).toHaveBeenCalledTimes(1)

  resetUpdate()
  Reflect.deleteProperty(navigator, 'serviceWorker')
  document.head.innerHTML = ''
})
