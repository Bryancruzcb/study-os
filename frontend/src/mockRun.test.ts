import { afterEach, beforeEach, vi } from 'vitest'
import { newRun, withAnswer } from './mock'
import { clearOtherRuns, clearRun, clearRuns, loadRun, mockRunKey, saveRun } from './mockRun'

const run = (examId: number) => withAnswer(newRun('8c1f0b6e-0000-4000-8000-000000000001', examId, [9, 10], 30, 1_000), 9, { picked: 2, text: '' })

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

test('a run is kept under the account and the exam, and comes back as it was', () => {
  saveRun('bryan', run(4))
  expect(mockRunKey('bryan', 4)).toBe('studyos.mock.bryan:4')
  expect(localStorage.getItem('studyos.mock.bryan:4')).not.toBeNull()
  expect(loadRun('bryan', 4)).toEqual(run(4))
})

test('another account, and another exam, have no run to pick up', () => {
  saveRun('bryan', run(4))
  expect(loadRun('ana', 4)).toBeNull()
  expect(loadRun('bryan', 5)).toBeNull()
})

test('a name that needs escaping cannot reach another account\'s runs', () => {
  saveRun('bryan:4', run(7))
  expect(mockRunKey('bryan:4', 7)).toBe('studyos.mock.bryan%3A4:7')
  expect(loadRun('bryan', 4)).toBeNull()
})

test.each([
  ['not JSON', '{{'],
  ['another shape', JSON.stringify({ order: 'all' })],
  ['an answer that is not one', JSON.stringify({ ...run(4), answers: { 9: { picked: 'c' } } })],
  ['a run for another exam', JSON.stringify(run(5))],
])('%s under the key is no run', (_what, stored) => {
  localStorage.setItem(mockRunKey('bryan', 4), stored)
  expect(loadRun('bryan', 4)).toBeNull()
})

test('finishing clears the exam\'s run and leaves the others', () => {
  saveRun('bryan', run(4))
  saveRun('bryan', run(5))
  clearRun('bryan', 4)
  expect(loadRun('bryan', 4)).toBeNull()
  expect(loadRun('bryan', 5)).toEqual(run(5))
})

test('signing out takes that account\'s runs, and only those', () => {
  saveRun('bryan', run(4))
  saveRun('bryan', run(5))
  saveRun('ana', run(4))
  localStorage.setItem('studyos.theme', 'dark')
  clearRuns('bryan')
  expect(loadRun('bryan', 4)).toBeNull()
  expect(loadRun('bryan', 5)).toBeNull()
  expect(loadRun('ana', 4)).toEqual(run(4))
  expect(localStorage.getItem('studyos.theme')).toBe('dark')
})

test('signing in takes every other account\'s runs and keeps this one\'s', () => {
  saveRun('bryan', run(4))
  saveRun('ana', run(4))
  localStorage.setItem('studyos.theme', 'dark')
  clearOtherRuns('bryan')
  expect(loadRun('ana', 4)).toBeNull()
  expect(loadRun('bryan', 4)).toEqual(run(4))
  expect(localStorage.getItem('studyos.theme')).toBe('dark')
})

test('with nobody signed in nothing is kept or read', () => {
  saveRun(null, run(4))
  expect(localStorage.length).toBe(0)
  expect(loadRun(null, 4)).toBeNull()
  clearRun(null, 4)
})

test('storage that throws costs the reload, not the sitting', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  expect(() => saveRun('bryan', run(4))).not.toThrow()
  expect(loadRun('bryan', 4)).toBeNull()
})
