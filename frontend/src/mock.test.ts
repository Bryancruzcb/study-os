import type { Exam, QuestionReview, QuizQuestion } from './api'
import {
  breakdown, byQuestion, caughtUp, chosenExam, clock, deadlineOf, defaultMinutes, drawMock, examPool, finishedRun,
  isAnswered, markMock, minutesFor, movedTo, navLabel, navRows, newRun, questionCount, ranOut, saveLine, saveState,
  score, setupDefaults, sittingLine, spokenTime, timeLeft, timeUsed, timeWarning, toSave, unanswered, unansweredLine,
  said, unmarked, withAnswer, withMark, written, DEFAULT_QUESTIONS, MAX_QUESTIONS, TIME_RAN_OUT, type MockRun,
} from './mock'
import { ANSWER_MAX_CHARS } from './study'

const question = (id: number, conceptId: number, lectureId: number, type: 'MC' | 'SHORT_ANSWER' = 'MC'): QuizQuestion => ({
  id, conceptId, lectureId, topic: `Topic ${conceptId}`, lecture: `Lecture ${lectureId}.pdf`, type,
  prompt: `Question ${id}`, options: type === 'MC' ? ['a', 'b', 'c'] : [], sourcePages: null,
})

/* five topics across lectures 1 and 2, three questions each, and a third lecture the exam leaves out */
const covered = Array.from({ length: 15 }, (_, i) => question(i + 1, 100 + (i % 5), i % 2 === 0 ? 1 : 2))
const outside = Array.from({ length: 5 }, (_, i) => question(50 + i, 200 + i, 3))
const bank = [...covered, ...outside]
const topicOf = new Map(bank.map(q => [q.id, q.conceptId]))
const lectureOfQuestion = new Map(bank.map(q => [q.id, q.lectureId]))

/* a small seeded generator, so a draw can be repeated */
function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

const counts = (ids: number[]) => {
  const perTopic = new Map<number, number>()
  for (const id of ids) perTopic.set(topicOf.get(id)!, (perTopic.get(topicOf.get(id)!) ?? 0) + 1)
  return [...perTopic.values()]
}

describe('the draw', () => {
  test('asks only what the exam\'s lectures hold', () => {
    const ids = drawMock(bank, [1, 2], 15, seeded(7))
    expect(ids).toHaveLength(15)
    expect(ids.every(id => lectureOfQuestion.get(id) !== 3)).toBe(true)
    expect(drawMock(bank, [3], 20, seeded(7)).every(id => lectureOfQuestion.get(id) === 3)).toBe(true)
  })

  test.each([1, 2, 3, 4, 5, 9, 10])('with %i questions no topic gets a second before every topic has one', count => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const perTopic = counts(drawMock(bank, [1, 2], count, seeded(seed)))
      // five topics: up to five questions are five different topics, and after that the
      // fullest topic is never more than one ahead of the emptiest
      expect(perTopic).toHaveLength(Math.min(count, 5))
      expect(Math.max(...perTopic) - Math.min(...perTopic)).toBeLessThanOrEqual(1)
    }
  })

  test('never asks a question twice, and never more than the pool holds', () => {
    const ids = drawMock(bank, [1, 2], 50, seeded(3))
    expect(ids).toHaveLength(15)
    expect(new Set(ids).size).toBe(15)
  })

  test('stops at what the server takes in one mock', () => {
    const big = Array.from({ length: MAX_QUESTIONS + 40 }, (_, i) => question(1000 + i, 500 + (i % 30), 1))
    expect(drawMock(big, [1], 500, seeded(1))).toHaveLength(MAX_QUESTIONS)
  })

  test('is the same draw for the same random numbers, and another for others', () => {
    expect(drawMock(bank, [1, 2], 8, seeded(11))).toEqual(drawMock(bank, [1, 2], 8, seeded(11)))
    expect(drawMock(bank, [1, 2], 8, seeded(11))).not.toEqual(drawMock(bank, [1, 2], 8, seeded(12)))
  })

  test('an exam with no lectures, or lectures with no questions, draws nothing', () => {
    expect(drawMock(bank, [], 20, seeded(1))).toEqual([])
    expect(drawMock(bank, [99], 20, seeded(1))).toEqual([])
    expect(examPool(bank, [3])).toEqual(outside)
  })
})

describe('the setup\'s numbers', () => {
  test('the count is what was asked, held between one and the pool', () => {
    expect(questionCount(20, 15)).toBe(15)
    expect(questionCount(8, 15)).toBe(8)
    expect(questionCount(0, 15)).toBe(1)
    expect(questionCount(-3, 15)).toBe(1)
    expect(questionCount(7.6, 15)).toBe(8)
    expect(questionCount(Number.NaN, 40)).toBe(DEFAULT_QUESTIONS)
    expect(questionCount(20, 0)).toBe(0)
    expect(questionCount(900, 900)).toBe(MAX_QUESTIONS)
  })

  test('the time limit defaults to a minute and a half a question, rounded up', () => {
    expect(defaultMinutes(20)).toBe(30)
    expect(defaultMinutes(1)).toBe(2)
    expect(defaultMinutes(3)).toBe(5)
    expect(defaultMinutes(0)).toBe(1)
    expect(defaultMinutes(MAX_QUESTIONS * 3)).toBe(600)
  })

  test('a typed limit is held to what the server takes, and anything else is the default', () => {
    expect(minutesFor(45, 20)).toBe(45)
    expect(minutesFor(0, 20)).toBe(1)
    expect(minutesFor(9000, 20)).toBe(600)
    expect(minutesFor(Number.NaN, 20)).toBe(30)
  })

  test('it opens on twenty questions, or on the exam\'s last mock when there is one', () => {
    expect(setupDefaults(40, null)).toEqual({ count: 20, minutes: 30 })
    expect(setupDefaults(12, null)).toEqual({ count: 12, minutes: 18 })
    expect(setupDefaults(40, { total: 10, minutes: 25 })).toEqual({ count: 10, minutes: 25 })
    // the bank shrank since the last mock, so its limit no longer fits the count
    expect(setupDefaults(6, { total: 10, minutes: 25 })).toEqual({ count: 6, minutes: 9 })
  })

  test('"20 questions · 30 minutes"', () => {
    expect(sittingLine(20, 30)).toBe('20 questions · 30 minutes')
    expect(sittingLine(1, 1)).toBe('1 question · 1 minute')
  })
})

const exam = (id: number, date: string, status: Exam['status'] = 'upcoming'): Exam =>
  ({ id, name: `Exam ${id}`, date, lectureIds: [1], status, plan: null })

describe('which exam a mock is for', () => {
  const exams = [exam(1, '2026-10-01', 'past'), exam(2, '2026-12-10'), exam(3, '2026-12-01')]

  test('the nearest exam ahead is the default', () => {
    expect(chosenExam(exams, null)?.id).toBe(3)
  })

  test('the address picks another, as long as it is still ahead', () => {
    expect(chosenExam(exams, '2')?.id).toBe(2)
    expect(chosenExam(exams, '1')?.id).toBe(3)
    expect(chosenExam(exams, 'nonsense')?.id).toBe(3)
  })

  test('an exam with a sitting in progress comes before the nearest', () => {
    expect(chosenExam(exams, null, [2])?.id).toBe(2)
    expect(chosenExam(exams, '3', [2])?.id).toBe(3)
  })

  test('with no exam ahead there is none', () => {
    expect(chosenExam([exam(1, '2026-10-01', 'past')], null)).toBeNull()
    expect(chosenExam([], '4')).toBeNull()
  })
})

const START = Date.UTC(2026, 10, 21, 18, 0, 0)
const MINUTE = 60_000
const run = (over: Partial<MockRun> = {}): MockRun => ({ ...newRun('mock-1', 3, [1, 2, 3], 30, START), ...over })

describe('the clock', () => {
  test('the deadline is the start plus the limit, and the time left never goes below none', () => {
    const deadline = deadlineOf(run())
    expect(deadline).toBe(START + 30 * MINUTE)
    expect(timeLeft(deadline, START)).toBe(30 * MINUTE)
    expect(timeLeft(deadline, deadline - 1)).toBe(1)
    expect(timeLeft(deadline, deadline)).toBe(0)
    expect(timeLeft(deadline, deadline + 5 * MINUTE)).toBe(0)
  })

  test('it reads in whole seconds, a started second counting as a whole one', () => {
    expect(clock(30 * MINUTE)).toBe('30:00')
    expect(clock(30 * MINUTE - 1)).toBe('30:00')
    expect(clock(29 * MINUTE + 59_000)).toBe('29:59')
    expect(clock(1)).toBe('0:01')
    expect(clock(0)).toBe('0:00')
    expect(clock(-50)).toBe('0:00')
    expect(clock(65 * MINUTE + 9_000)).toBe('1:05:09')
  })

  test('in words, for a screen reader that asks', () => {
    expect(spokenTime(27 * MINUTE + 40_000)).toBe('27 minutes 40 seconds left')
    expect(spokenTime(5 * MINUTE)).toBe('5 minutes left')
    expect(spokenTime(1_000)).toBe('1 second left')
    expect(spokenTime(0)).toBe('0 seconds left')
    expect(spokenTime(65 * MINUTE + 9_000)).toBe('1 hour 5 minutes left')
  })

  test('it is read out at five minutes and at one minute, and at no other time', () => {
    const limit = 30 * MINUTE
    expect(timeWarning(limit, limit)).toBe('')
    expect(timeWarning(5 * MINUTE + 1, limit)).toBe('')
    expect(timeWarning(5 * MINUTE, limit)).toBe('Five minutes left.')
    expect(timeWarning(MINUTE + 1, limit)).toBe('Five minutes left.')
    expect(timeWarning(MINUTE, limit)).toBe('One minute left.')
    expect(timeWarning(0, limit)).toBe('One minute left.')
  })

  test('an exam shorter than a mark never says it', () => {
    expect(timeWarning(3 * MINUTE, 3 * MINUTE)).toBe('')
    expect(timeWarning(MINUTE, 3 * MINUTE)).toBe('One minute left.')
    expect(timeWarning(30_000, MINUTE)).toBe('')
  })

  test('the time used reads in minutes and seconds', () => {
    expect(timeUsed(START, START + 27 * MINUTE + 40_000)).toBe('27 min 40 s')
    expect(timeUsed(START, START + 42_000)).toBe('42 s')
    expect(timeUsed(START, START + 95 * MINUTE)).toBe('1 h 35 min')
    expect(timeUsed(START, START - 5)).toBe('0 s')
  })
})

describe('sitting', () => {
  test('an answer is an option or some text; blanks are not one', () => {
    expect(isAnswered(undefined)).toBe(false)
    expect(isAnswered({ picked: null, text: '   ' })).toBe(false)
    expect(isAnswered({ picked: 0, text: '' })).toBe(true)
    expect(isAnswered({ picked: null, text: 'fork' })).toBe(true)
  })

  test('answering and moving leave the run that was passed in alone', () => {
    const before = run()
    const after = movedTo(withAnswer(before, 2, { picked: 1, text: '' }), 2)
    expect(before.answers).toEqual({})
    expect(before.at).toBe(0)
    expect(after.answers).toEqual({ 2: { picked: 1, text: '' } })
    expect(after.at).toBe(2)
  })

  test('a move off either end stays on the nearest question', () => {
    expect(movedTo(run(), -1).at).toBe(0)
    expect(movedTo(run(), 99).at).toBe(2)
  })

  test('the navigator names every question and says which is answered and which is on screen', () => {
    const questions = [question(1, 100, 1), question(2, 101, 1), question(3, 102, 1, 'SHORT_ANSWER')]
    const sat = movedTo(withAnswer(run(), 1, { picked: 2, text: '' }), 1)
    const rows = navRows(sat, questions)
    expect(rows).toEqual([
      { id: 1, n: 1, answered: true, current: false },
      { id: 2, n: 2, answered: false, current: true },
      { id: 3, n: 3, answered: false, current: false },
    ])
    expect(rows.map(navLabel)).toEqual(['Question 1, answered', 'Question 2, not answered', 'Question 3, not answered'])
    expect(unanswered(sat, questions).map(q => q.id)).toEqual([2, 3])
  })

  test('Finish exam says how many are unanswered', () => {
    expect(unansweredLine(1)).toBe('1 question is unanswered. An unanswered question is marked wrong.')
    expect(unansweredLine(4)).toBe('4 questions are unanswered. An unanswered question is marked wrong.')
  })

  test('finishing closes the run at that moment, and never after its deadline or before its start', () => {
    expect(finishedRun(run(), START + 10 * MINUTE).finishedAt).toBe(START + 10 * MINUTE)
    expect(finishedRun(run(), START + 3 * 60 * MINUTE).finishedAt).toBe(START + 30 * MINUTE)
    expect(finishedRun(run(), START - MINUTE).finishedAt).toBe(START)
  })

  test('a run is caught up with the clock: open before its deadline, over at it and after it', () => {
    const open = run()
    expect(caughtUp(open, START + 29 * MINUTE + 59_999)).toBe(open)
    expect(caughtUp(open, START + 30 * MINUTE).finishedAt).toBe(START + 30 * MINUTE)
    // found a day later, in a tab that was shut
    expect(caughtUp(open, START + 24 * 60 * MINUTE).finishedAt).toBe(START + 30 * MINUTE)
    const closed = finishedRun(open, START + 4 * MINUTE)
    expect(caughtUp(closed, START + 24 * 60 * MINUTE)).toBe(closed)
  })

  test('running out of time is told apart from finishing early', () => {
    expect(ranOut(run())).toBe(false)
    expect(ranOut(finishedRun(run(), START + 4 * MINUTE))).toBe(false)
    expect(ranOut(caughtUp(run(), START + 31 * MINUTE))).toBe(true)
  })
})

/* an exam of five: two multiple choice in lecture 1, one in lecture 2, and two written in lecture 2 */
const exam5 = [
  question(1, 100, 1), question(2, 101, 1), question(3, 102, 2),
  question(4, 103, 2, 'SHORT_ANSWER'), question(5, 104, 2, 'SHORT_ANSWER'),
]
const review = (id: number, correctIndex: number | null): QuestionReview => ({
  id, correctIndex, modelAnswer: correctIndex === null ? 'the model answer' : null, rubric: null,
  explanation: null, optionExplanations: [], diagram: null,
})
const keys = byQuestion([review(1, 0), review(2, 1), review(3, 2), review(4, null), review(5, null)])

describe('marking', () => {
  // 1 right, 2 wrong, 3 left blank, 4 written and marked right, 5 written and marked wrong
  const sat: MockRun = {
    ...newRun('mock-1', 3, [1, 2, 3, 4, 5], 30, START),
    answers: {
      1: { picked: 0, text: '' }, 2: { picked: 0, text: '' },
      4: { picked: null, text: ' a child process ' }, 5: { picked: null, text: 'not sure' },
    },
    marks: { 4: true, 5: false },
    finishedAt: START + 12 * MINUTE,
  }

  test('multiple choice is right when the pick is the key, and an unanswered question is wrong', () => {
    const marked = markMock(sat, exam5, keys)
    expect(marked.answers[1]).toEqual({ picked: 0, text: '', correct: true })
    expect(marked.answers[2]).toEqual({ picked: 0, text: '', correct: false })
    expect(marked.answers[3]).toEqual({ picked: null, text: '', correct: false })
    expect(marked.finished).toBe(true)
    expect(marked.order).toEqual([1, 2, 3, 4, 5])
  })

  test('a written answer is right when the student marked it so', () => {
    const marked = markMock(sat, exam5, keys)
    expect(marked.answers[4]).toEqual({ picked: null, text: 'a child process', correct: true })
    expect(marked.answers[5]).toEqual({ picked: null, text: 'not sure', correct: false })
  })

  test('a written answer nobody marked, a blank one, and a question with no key are all wrong', () => {
    const unmarkedRun = { ...sat, marks: {}, answers: { ...sat.answers, 5: { picked: null, text: '  ' } } }
    const marked = markMock(unmarkedRun, exam5, byQuestion([review(2, 1)]))
    expect(marked.answers[4].correct).toBe(false)
    expect(marked.answers[5]).toEqual({ picked: null, text: '', correct: false })
    expect(marked.answers[1].correct).toBe(false)
    // a mark left on a blank answer does not make it right
    expect(markMock({ ...unmarkedRun, marks: { 5: true } }, exam5, keys).answers[5].correct).toBe(false)
  })

  test('only an answered written question is the student\'s to mark', () => {
    const blank = { ...sat, marks: {}, answers: { ...sat.answers, 5: { picked: null, text: '' } } }
    expect(written(blank, exam5).map(q => q.id)).toEqual([4])
    expect(unmarked(blank, exam5).map(q => q.id)).toEqual([4])
    expect(unmarked(withMark(blank, 4, false), exam5)).toEqual([])
    expect(withMark(blank, 4, false).marks).toEqual({ 4: false })
    expect(blank.marks).toEqual({})
  })

  test('the score counts every question, and a half rounds up as the server\'s does', () => {
    expect(score(markMock(sat, exam5, keys), exam5)).toEqual({ right: 2, total: 5, percent: 40 })
    const eight = Array.from({ length: 8 }, (_, i) => question(i + 1, 100 + i, 1))
    const oneRight = { ...newRun('m', 3, eight.map(q => q.id), 30, START), answers: { 1: { picked: 0, text: '' } } }
    expect(score(markMock(oneRight, eight, byQuestion([review(1, 0)])), eight)).toEqual({ right: 1, total: 8, percent: 13 })
    expect(score(markMock(run({ order: [] }), [], keys), [])).toEqual({ right: 0, total: 0, percent: 0 })
  })

  test('the breakdown lists each lecture weakest first, unanswered questions included', () => {
    // lecture 1: 1 of 2 right. lecture 2: 1 of 3 right, with its blank question counted
    expect(breakdown(markMock(sat, exam5, keys), exam5)).toEqual([
      { lecture: 'Lecture 2.pdf', right: 1, answered: 3 },
      { lecture: 'Lecture 1.pdf', right: 1, answered: 2 },
    ])
  })

  test('lectures that tie on their share are ordered by size, then by name', () => {
    const tied = [question(1, 100, 4), question(2, 101, 5), question(3, 102, 5), question(4, 103, 2)]
    const blank = newRun('m', 3, [1, 2, 3, 4], 30, START)
    expect(breakdown(markMock(blank, tied, keys), tied).map(row => row.lecture))
      .toEqual(['Lecture 5.pdf', 'Lecture 2.pdf', 'Lecture 4.pdf'])
  })

  test('the result goes to the server in exam order, with only a written answer carrying a mark', () => {
    expect(toSave(sat, exam5, markMock(sat, exam5, keys))).toEqual({
      startedAt: '2026-11-21T18:00:00.000Z',
      finishedAt: '2026-11-21T18:12:00.000Z',
      minutes: 30,
      answers: [
        { questionId: 1, picked: 0, text: null, correct: null },
        { questionId: 2, picked: 0, text: null, correct: null },
        { questionId: 3, picked: null, text: null, correct: null },
        { questionId: 4, picked: null, text: 'a child process', correct: true },
        { questionId: 5, picked: null, text: 'not sure', correct: false },
      ],
    })
  })

  test('a written answer longer than the server keeps is cut to what it keeps, so the whole result is not refused', () => {
    const long = { ...sat, answers: { ...sat.answers, 4: { picked: null, text: 'x'.repeat(ANSWER_MAX_CHARS + 500) } } }
    const sent = toSave(long, exam5, markMock(long, exam5, keys)).answers[3]
    expect(sent.text).toHaveLength(ANSWER_MAX_CHARS)
    expect(sent.correct).toBe(true)
  })

  test('a blank written answer carries no mark and no text', () => {
    const blank = { ...sat, answers: { ...sat.answers, 5: { picked: null, text: '   ' } } }
    expect(toSave(blank, exam5, markMock(blank, exam5, keys)).answers[4])
      .toEqual({ questionId: 5, picked: null, text: null, correct: null })
  })
})

describe('where the result stands', () => {
  const saved = { saved: true, mock: null, readiness: null } as const
  const refused = { saved: false, reason: 'That isn\'t there any more. It may have been deleted.' } as const

  test('the server\'s answer decides once there is one', () => {
    expect(saveState(saved, 'offline', true)).toBe('saved')
    expect(saveState(refused, 'online', false)).toBe('refused')
  })

  test('until then it is on its way while online, and waiting on this device otherwise', () => {
    expect(saveState(null, 'online', false)).toBe('sending')
    expect(saveState(null, 'online', true)).toBe('waiting')
    expect(saveState(null, 'offline', false)).toBe('waiting')
    expect(saveState(null, 'waking', false)).toBe('waiting')
  })

  test('a result the server kept failing on is set aside on this device, whatever the connection', () => {
    expect(saveState(null, 'online', false, true)).toBe('aside')
    expect(saveState(null, 'offline', true, true)).toBe('aside')
    // the server's answer still decides once there is one
    expect(saveState(saved, 'online', false, true)).toBe('saved')
    expect(saveLine('aside', null)).toBe('Saved on this device. The server kept failing on it, so it has not synced.')
  })

  test('each state has its sentence', () => {
    expect(saveLine('saved', saved)).toBe('Saved to your account.')
    expect(saveLine('sending', null)).toBe('Saving to your account…')
    expect(saveLine('waiting', null)).toBe('Saved on this device. It will sync when Study OS can reach the server.')
    expect(saveLine('refused', refused))
      .toBe('Study OS could not save this mock exam. That isn\'t there any more. It may have been deleted.')
  })
})

describe('what a screen reader is told as the exam goes', () => {
  const sitting = newRun('m', 3, [1, 2], 10, START)

  test('nothing with no exam open, and the time marks while one is being sat', () => {
    expect(said(null, 0)).toBe('')
    expect(said(sitting, 10 * MINUTE)).toBe('')
    expect(said(sitting, 5 * MINUTE)).toBe('Five minutes left.')
    expect(said(sitting, MINUTE)).toBe('One minute left.')
  })

  test('that the time ran out, once it has, for as long as that exam is open', () => {
    const ended = caughtUp(sitting, START + 10 * MINUTE)
    expect(said(ended, 0)).toBe(TIME_RAN_OUT)
    expect(TIME_RAN_OUT).toBe('Time ran out, so the exam finished by itself.')
  })

  test('nothing when the student finished it themselves', () => {
    expect(said(finishedRun(sitting, START + 3 * MINUTE), 7 * MINUTE)).toBe('')
  })
})
