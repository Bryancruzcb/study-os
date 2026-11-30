import type { Readiness, WeakTopic } from './api'
import {
  focusEmpty, focusMore, focusTitle, forExam, HOW_READY, lastMockLine, mocksLine, parts, readyAfter, readyLine, topicLine,
} from './readiness'

const topic = (over: Partial<WeakTopic> = {}): WeakTopic => ({
  conceptId: 91, name: 'fork() semantics', lectureId: 7, lecture: 'lec07.pdf', lectureTitle: 'Processes',
  sourcePages: '12,13', standing: 'WEAK', attempts: 4, correct: 1, ...over,
})

const readiness = (over: Partial<Readiness> = {}): Readiness => ({
  examId: 3, percent: 68, topics: 40, secure: 22, shaky: 10, weak: 5, notStarted: 3,
  weakest: [topic()], mocks: 0, lastMock: null, ...over,
})

// noon in UTC is the same calendar day in every timezone the tests run in
const lastMock = { id: 'a', finishedAt: '2026-11-20T12:00:00Z', correct: 14, total: 20, percent: 70 }

test('an exam\'s readiness is found by its id, and there is none while loading or after a failure', () => {
  const list = [readiness({ examId: 3 }), readiness({ examId: 4, percent: 10 })]
  expect(forExam(list, 4)?.percent).toBe(10)
  expect(forExam(list, 9)).toBeNull()
  expect(forExam('loading', 3)).toBeNull()
  expect(forExam('failed', 3)).toBeNull()
  expect(forExam(undefined, 3)).toBeNull()
})

test('"68% ready"', () => {
  expect(readyLine(readiness())).toBe('68% ready')
  expect(readyLine(readiness({ percent: 0 }))).toBe('0% ready')
})

test('the bar has four parts, best first, each with its count in words and its own icon', () => {
  expect(parts(readiness())).toEqual([
    { part: 'secure', count: 22, label: '22 secure', icon: 'circle-check' },
    { part: 'shaky', count: 10, label: '10 shaky', icon: 'circle-dot' },
    { part: 'weak', count: 5, label: '5 weak', icon: 'refresh-cw' },
    { part: 'new', count: 3, label: '3 not started', icon: 'circle-dashed' },
  ])
  // no two parts share an icon, so the colour is never what tells them apart
  expect(new Set(parts(readiness()).map(part => part.icon)).size).toBe(4)
})

test('an exam with no topics still has its four parts, all empty', () => {
  const empty = parts(readiness({ topics: 0, secure: 0, shaky: 0, weak: 0, notStarted: 0 }))
  expect(empty.map(part => part.label)).toEqual(['0 secure', '0 shaky', '0 weak', '0 not started'])
})

test('how it is worked out takes two sentences and names every standing', () => {
  expect(HOW_READY.match(/\.( |$)/g)).toHaveLength(2)
  for (const word of ['secure', 'shaky', 'weak', 'mock exam', 'half']) expect(HOW_READY).toContain(word)
})

test('the last mock reads as a score and the day it was sat', () => {
  expect(lastMockLine(lastMock)).toBe('14 of 20 right (70%) on Fri, Nov 20')
})

test('the mocks line is there once one is saved, and says when it is one of several', () => {
  expect(mocksLine(readiness())).toBeNull()
  expect(mocksLine(readiness({ mocks: 1, lastMock }))).toBe('Your mock exam: 14 of 20 right (70%) on Fri, Nov 20.')
  expect(mocksLine(readiness({ mocks: 3, lastMock }))).toBe('The last of 3 mock exams: 14 of 20 right (70%) on Fri, Nov 20.')
})

test('the card of topics says whose it is', () => {
  expect(focusTitle('Midterm')).toBe('Work on these next for Midterm')
})

test('a listed topic says where it stands and the answers behind that', () => {
  expect(topicLine(topic())).toBe('weak · 1 of 4 right')
  expect(topicLine(topic({ standing: 'SHAKY', attempts: 3, correct: 2 }))).toBe('shaky · 2 of 3 right')
})

test('the card counts the weak and shaky topics it does not list', () => {
  expect(focusMore(readiness({ weak: 5, shaky: 10, weakest: [topic(), topic(), topic(), topic(), topic()] })))
    .toBe('10 more topics to work on for this exam.')
  expect(focusMore(readiness({ weak: 1, shaky: 1, weakest: [topic()] }))).toBe('1 more topic to work on for this exam.')
  expect(focusMore(readiness({ weak: 1, shaky: 0, weakest: [topic()] }))).toBeNull()
})

test('with no topic to list, the card says why', () => {
  const none = { weakest: [] }
  expect(focusEmpty(readiness({ ...none, topics: 0, secure: 0, shaky: 0, weak: 0, notStarted: 0 })))
    .toBe('This exam\'s lectures have no topics with questions yet.')
  expect(focusEmpty(readiness({ ...none, topics: 8, secure: 0, shaky: 0, weak: 0, notStarted: 8 })))
    .toBe('Answer a few questions and the topics to work on for this exam will show up here.')
  expect(focusEmpty(readiness({ ...none, topics: 8, secure: 5, shaky: 0, weak: 0, notStarted: 3 })))
    .toBe('Nothing weak or shaky: every topic you have started for this exam is secure.')
})

test('after a mock the figure says which way it moved, and only when it did', () => {
  const after = readiness({ percent: 72 })
  expect(readyAfter(after, 'Midterm', readiness({ percent: 68 }))).toBe('ready for Midterm, up from 68%')
  expect(readyAfter(after, 'Midterm', readiness({ percent: 80 }))).toBe('ready for Midterm, down from 80%')
  expect(readyAfter(after, 'Midterm', readiness({ percent: 72 }))).toBe('ready for Midterm')
  expect(readyAfter(after, 'Midterm', null)).toBe('ready for Midterm')
})
