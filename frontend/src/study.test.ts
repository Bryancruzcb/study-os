import type { QuestionReview, StudyQuestion, StudyQueue } from './api'
import {
  carriesAnswer, markedHere, needsGrader, stillOpen, unanswered, unsent, withAttempt, withSettled, withoutTopics,
  type AnsweredCard, type Visit,
} from './study'

const question = (id: number, conceptId: number): StudyQuestion => ({
  id, conceptId, topic: `Topic ${conceptId}`, lecture: 'Lecture 3.pdf', lectureId: 4, type: 'MC', prompt: `Question ${id}?`,
  options: ['1', '2', '3'], sourcePages: '3',
})

const review = (over: Partial<QuestionReview> = {}): QuestionReview => ({
  id: 9, correctIndex: 2, modelAnswer: null, rubric: null, explanation: null, optionExplanations: [], diagram: null, ...over,
})

const answered = (id: number, conceptId: number, over: Partial<AnsweredCard> = {}): AnsweredCard =>
  ({ ...unanswered(question(id, conceptId)), attempt: { id, verdict: 'CORRECT', score: 1, feedback: null }, ...over })

const visit = (over: Partial<Visit> = {}): Visit =>
  ({ courseId: 1, answered: [], live: null, done: false, fromSaved: false, ...over })

describe('whether an answer says anything', () => {
  test.each([
    [{ questionId: 1, answerIndex: 0 }, true],
    [{ questionId: 1, answerText: 'because' }, true],
    [{ questionId: 1, selfCorrect: false }, true],
    [{ questionId: 1, answerText: '', selfCorrect: true }, true],
    [{ questionId: 1 }, false],
    [{ questionId: 1, answerText: '' }, false],
    [{ questionId: 1, answerText: '  \n ' }, false],
  ])('%j carries an answer: %s', (answer, carries) => {
    expect(carriesAnswer(answer)).toBe(carries)
  })

  test('only a written answer with no mark of its own waits for the grader', () => {
    expect(needsGrader({ questionId: 1, answerText: 'because' })).toBe(true)
    expect(needsGrader({ questionId: 1, answerText: 'because', selfCorrect: true })).toBe(false)
    expect(needsGrader({ questionId: 1, answerIndex: 0 })).toBe(false)
  })
})

describe('marking on this device', () => {
  test('a pick is right when it is the saved key, the first option included', () => {
    expect(markedHere({ questionId: 9, answerIndex: 2 }, review())).toBe(true)
    expect(markedHere({ questionId: 9, answerIndex: 0 }, review())).toBe(false)
    expect(markedHere({ questionId: 9, answerIndex: 0 }, review({ correctIndex: 0 }))).toBe(true)
  })

  test('a pick on a question with no key is wrong, never right by accident', () => {
    expect(markedHere({ questionId: 9, answerIndex: 0 }, review({ correctIndex: null }))).toBe(false)
  })

  test('a written answer is marked by the student, and has no mark until they give one', () => {
    const written = review({ correctIndex: null, modelAnswer: 'SYN, SYN-ACK, ACK.' })
    expect(markedHere({ questionId: 9, answerText: 'syn' }, written)).toBeNull()
    expect(markedHere({ questionId: 9, answerText: 'syn', selfCorrect: true }, written)).toBe(true)
    expect(markedHere({ questionId: 9, answerText: 'syn', selfCorrect: false }, written)).toBe(false)
  })

  test('the mark is an attempt with a verdict and no id', () => {
    expect(unsent(true)).toEqual({ id: null, verdict: 'CORRECT', score: 1, feedback: null })
    expect(unsent(false)).toEqual({ id: null, verdict: 'INCORRECT', score: 0, feedback: null })
  })
})

describe('the visit', () => {
  test('an attempt lands on the question on the table, or on the answered card named', () => {
    const start = visit({ answered: [answered(1, 1)], live: unanswered(question(2, 2)) })
    const mark = { id: 7, verdict: 'INCORRECT' as const, score: 0, feedback: null }

    expect(withAttempt(start, null, mark).live?.attempt).toEqual(mark)
    expect(withAttempt(start, 0, mark).answered[0].attempt).toEqual(mark)
    // the visit handed in is left as it was
    expect(start.live?.attempt).toBeNull()
    expect(start.answered[0].attempt.verdict).toBe('CORRECT')
  })

  test('with no question on the table there is nothing for a live attempt to land on', () => {
    const empty = visit()
    expect(withAttempt(empty, null, unsent(true))).toBe(empty)
  })

  test('a verdict stays open until its concept is answered again later in the visit', () => {
    const twice = visit({ answered: [answered(1, 1), answered(2, 2), answered(3, 1)] })
    expect(stillOpen(twice, 0)).toBe(false)
    expect(stillOpen(twice, 1)).toBe(true)
    expect(stillOpen(twice, 2)).toBe(true)

    const onTable = visit({ answered: [answered(1, 1)], live: { ...unanswered(question(4, 1)), attempt: unsent(true) } })
    expect(stillOpen(onTable, 0)).toBe(false)
    // a question of the same concept that is only on the table has not been answered yet
    expect(stillOpen({ ...onTable, live: unanswered(question(4, 1)) }, 0)).toBe(true)
  })

  test('a queued answer the server took gets the server\'s attempt, on whichever card holds it', () => {
    const waiting = visit({
      answered: [answered(1, 1, { attempt: unsent(true), clientId: 'a' }), answered(2, 2, { attempt: unsent(false), clientId: 'b' })],
      live: { ...unanswered(question(3, 3)), attempt: unsent(true), clientId: 'c' },
    })
    const saved = { id: 41, verdict: 'INCORRECT' as const, score: 0, feedback: null, answerKey: '3' }

    const settled = withSettled(waiting, 'b', { sent: true, attempt: saved })

    expect(settled.answered[1].attempt).toEqual({ id: 41, verdict: 'INCORRECT', score: 0, feedback: null })
    expect(settled.answered[1].answerKey).toBe('3')
    expect(settled.answered[0].attempt.id).toBeNull()
    expect(settled.live?.attempt?.id).toBeNull()
    expect(withSettled(waiting, 'c', { sent: true, attempt: saved }).live?.attempt?.id).toBe(41)
  })

  test('one the server answered with no body keeps this device\'s mark', () => {
    const waiting = visit({ answered: [answered(1, 1, { attempt: unsent(true), clientId: 'a' })] })
    expect(withSettled(waiting, 'a', { sent: true, attempt: null }).answered[0].attempt).toEqual(unsent(true))
  })

  test('one the server turned down keeps its mark and carries the reason', () => {
    const waiting = visit({ answered: [answered(1, 1, { attempt: unsent(true), clientId: 'a' })] })
    const settled = withSettled(waiting, 'a', { sent: false, reason: 'That isn\'t there any more.' })
    expect(settled.answered[0].refused).toBe('That isn\'t there any more.')
    expect(settled.answered[0].attempt.id).toBeNull()
  })

  test('an id no card holds changes nothing', () => {
    const waiting = visit({ answered: [answered(1, 1, { attempt: unsent(true), clientId: 'a' })] })
    expect(withSettled(waiting, 'z', { sent: false, reason: 'no' })).toEqual(waiting)
  })
})

describe('the saved queue', () => {
  const queue: StudyQueue = { day: '2026-11-21', questions: [question(1, 1), question(2, 2), question(3, 3)] }

  test('answered topics leave it, and the rest keep their order', () => {
    expect(withoutTopics(queue, new Set([2])).questions.map(q => q.id)).toEqual([1, 3])
    expect(withoutTopics(queue, new Set([1, 2, 3])).questions).toEqual([])
    expect(queue.questions).toHaveLength(3)
  })

  test('with nothing answered it is the same queue', () => {
    expect(withoutTopics(queue, new Set())).toBe(queue)
    expect(withoutTopics(queue, new Set([9])).questions).toEqual(queue.questions)
  })
})
