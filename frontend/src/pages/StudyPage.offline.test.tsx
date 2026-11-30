import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, vi } from 'vitest'
import { api, type AnswerQueued, type QuestionReview, type StudyQuestion, type StudyQueue } from '../api'
import { ANSWER_NOT_SAVED, ApiFailure, NOT_SAVED, OFFLINE, WAKING } from '../errors'
import { reportOutcome } from '../offline/connection'
import type { AnswerOutcome } from '../study'
import { renderInCourse } from '../test/render'
import StudyPage from './StudyPage'

/* The study page without the server: the saved queue, marking on this device, the outbox, and the
   way back when the connection returns. api.ts is a stand-in here; the flows through the real
   outbox are in offline/flows.test.ts. */

const course = { id: 1, name: 'CS 158A', term: 'Fall 2026', concepts: 39, questions: 139, dueToday: 16, archived: false }

vi.mock('../api', () => ({
  api: {
    overview: vi.fn(), next: vi.fn(), answer: vi.fn(), override: vi.fn(), selfGrade: vi.fn(), review: vi.fn(), lectures: vi.fn(),
    studyQueue: vi.fn(), reviews: vi.fn(), queueAnswer: vi.fn(), leaveQueue: vi.fn(),
  },
}))

const handshake: StudyQuestion = {
  id: 9, conceptId: 1, topic: 'TCP handshake', lecture: 'Lecture 3.pdf', lectureId: 4, type: 'MC', prompt: 'Steps in the TCP handshake?', options: ['1', '2', '3', '4'], sourcePages: '3',
}
const written: StudyQuestion = {
  id: 10, conceptId: 2, topic: 'Connection setup', lecture: 'Lecture 3.pdf', lectureId: 4, type: 'SHORT_ANSWER', prompt: 'Describe the handshake.', options: [], sourcePages: '3,4',
}
const teardown: StudyQuestion = {
  id: 12, conceptId: 3, topic: 'Teardown', lecture: 'Lecture 3.pdf', lectureId: 4, type: 'MC', prompt: 'Which flag closes a connection?', options: ['SYN', 'FIN'], sourcePages: '9',
}

const reviews: QuestionReview[] = [
  {
    id: 9, correctIndex: 2, modelAnswer: null, rubric: null, explanation: 'Slide 3 shows SYN, SYN-ACK and ACK.',
    optionExplanations: ['Only the SYN.', 'Stops before the ACK.', 'All three on slide 3.', 'Slide 3 never shows a fourth.'],
    diagram: null,
  },
  {
    id: 10, correctIndex: null, modelAnswer: 'SYN, then SYN-ACK, then ACK.', rubric: '- names all three segments\n- in order',
    explanation: 'Slides 3 and 4 name the three segments in order.', optionExplanations: [], diagram: null,
  },
]

const queue = (...questions: StudyQuestion[]): StudyQueue => ({ day: '2026-11-21', questions })

/* an answer in the outbox, and the handle that says the server has answered for it */
function inOutbox(clientId: string) {
  let settle!: (outcome: AnswerOutcome) => void
  const queued: AnswerQueued = { clientId, settled: new Promise(resolve => { settle = resolve }) }
  vi.mocked(api.queueAnswer).mockResolvedValueOnce(queued)
  return settle
}

const goOffline = () => reportOutcome('unreachable')
const comeBack = () => act(() => { reportOutcome('answered') })
const left = () => screen.getByText('left today').previousElementSibling
const marked = () => screen.getByRole('list', { name: 'Why each option is right or wrong' })
const option = (text: string) => within(marked()).getByText(text).closest('li')!

beforeEach(() => {
  vi.clearAllMocks()
  reportOutcome('answered')
  vi.mocked(api.overview).mockResolvedValue([course])
  vi.mocked(api.lectures).mockResolvedValue([])
  vi.mocked(api.next).mockResolvedValue(handshake)
  vi.mocked(api.review).mockImplementation(async id => reviews.find(review => review.id === id)!)
  vi.mocked(api.reviews).mockResolvedValue(reviews)
  vi.mocked(api.studyQueue).mockResolvedValue(queue(handshake, written))
  vi.mocked(api.queueAnswer).mockResolvedValue({ clientId: 'c', settled: new Promise(() => {}) })
})

async function renderOffline() {
  goOffline()
  renderInCourse(<StudyPage />, 'study')
  await screen.findByText(/handshake\?|the handshake\.|closes a connection/)
}

describe('with no connection', () => {
  test('the question comes from the saved queue, the server is not asked, and the head counts what is saved', async () => {
    await renderOffline()

    expect(screen.getByText('Steps in the TCP handshake?')).toBeInTheDocument()
    expect(api.studyQueue).toHaveBeenCalledWith(1)
    expect(api.next).not.toHaveBeenCalled()
    expect(left()).toHaveTextContent('2')
  })

  test('a pick is marked here and reads exactly as it does online: the verdict, every option with why, the explanation', async () => {
    await renderOffline()

    await userEvent.click(screen.getByRole('button', { name: '3' }))

    const verdict = await screen.findByText('Correct')
    expect(verdict.compareDocumentPosition(marked()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(marked()).getAllByRole('listitem')).toHaveLength(4)
    expect(option('3')).toHaveTextContent('Your answer, right')
    expect(option('3')).toHaveTextContent('All three on slide 3.')
    expect(option('1')).toHaveTextContent('Only the SYN.')
    const why = screen.getByRole('region', { name: 'Why, from the slides' })
    expect(why).toHaveTextContent('Slide 3 shows SYN, SYN-ACK and ACK.')
    expect(within(why).getByRole('link', { name: 'Open slide 3' })).toHaveAttribute('href', '/api/materials/4/pdf#page=3')
    // the verdict takes the caret, as it does online
    expect(verdict).toHaveFocus()
    // marked without the server: neither the answer nor the review was asked of it
    expect(api.answer).not.toHaveBeenCalled()
    expect(api.review).not.toHaveBeenCalled()
  })

  test('a wrong pick is marked wrong against the saved key', async () => {
    await renderOffline()

    await userEvent.click(screen.getByRole('button', { name: '1' }))

    expect(await screen.findByText('Incorrect')).toBeInTheDocument()
    expect(option('1')).toHaveClass('is-miss')
    expect(option('3')).toHaveTextContent('Right answer')
  })

  test('every answer goes to the outbox, for its course and topic, and the head figure goes down', async () => {
    await renderOffline()

    await userEvent.click(screen.getByRole('button', { name: '3' }))
    await screen.findByText('Correct')

    expect(api.queueAnswer).toHaveBeenCalledExactlyOnceWith(1, 1, { questionId: 9, answerIndex: 2 })
    expect(left()).toHaveTextContent('1')
    // the overview cannot have moved, so it is not asked again
    expect(api.overview).toHaveBeenCalledTimes(1)
  })

  test('changing the verdict is off, and says why, until the answer has reached the server', async () => {
    const settle = inOutbox('first')
    await renderOffline()
    await userEvent.click(screen.getByRole('button', { name: '1' }))
    await screen.findByText('Incorrect')

    const change = screen.getByRole('button', { name: 'I was actually right' })
    expect(change).toBeDisabled()
    expect(change).toHaveAccessibleDescription('This answer has not synced yet. You can change its verdict once it has.')
    expect(screen.getByRole('button', { name: 'Next question' })).toBeEnabled()

    // the connection is back and the outbox has sent it: the server's attempt takes its place
    await comeBack()
    await act(async () => { settle({ sent: true, attempt: { id: 41, verdict: 'INCORRECT', score: 0, feedback: null, answerKey: '3' } }) })

    expect(screen.getByRole('button', { name: 'I was actually right' })).toBeEnabled()
    expect(screen.queryByText(/has not synced yet/)).not.toBeInTheDocument()
    vi.mocked(api.override).mockResolvedValueOnce({ id: 41, verdict: 'CORRECT', score: 1, feedback: null })
    await userEvent.click(screen.getByRole('button', { name: 'I was actually right' }))
    expect(api.override).toHaveBeenCalledWith(41)
    expect(await screen.findByText('Correct')).toBeInTheDocument()
  })

  test('an answer the server turned down says so on its card, and its verdict stays as it is', async () => {
    const settle = inOutbox('first')
    await renderOffline()
    await userEvent.click(screen.getByRole('button', { name: '3' }))
    await screen.findByText('Correct')

    await act(async () => { settle({ sent: false, reason: 'That isn\'t there any more. It may have been deleted.' }) })

    const change = screen.getByRole('button', { name: 'I was actually wrong' })
    expect(change).toBeDisabled()
    expect(change).toHaveAccessibleDescription(
      'Study OS could not sync this answer, so there is no verdict to change. That isn\'t there any more. It may have been deleted.')
  })

  test('Next question takes the next saved question, and an answered one can be looked back on', async () => {
    await renderOffline()
    await userEvent.click(screen.getByRole('button', { name: '3' }))
    vi.mocked(api.studyQueue).mockResolvedValue(queue(written))

    await userEvent.click(await screen.findByRole('button', { name: 'Next question' }))

    expect(await screen.findByText('Describe the handshake.')).toBeInTheDocument()
    expect(api.next).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(option('3')).toHaveTextContent('Your answer, right')
    expect(screen.getByRole('button', { name: 'I was actually wrong' })).toBeDisabled()
  })

  test('a written answer shows the model answer and what a right answer needs, and the student marks it', async () => {
    vi.mocked(api.studyQueue).mockResolvedValue(queue(written))
    await renderOffline()

    await userEvent.type(screen.getByRole('textbox'), '  SYN then SYN-ACK ')
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))

    const model = (await screen.findByText('Model answer')).closest('.answer-key')!
    expect(model).toHaveTextContent('SYN, then SYN-ACK, then ACK.')
    expect(screen.getByText('What a right answer needs').closest('.answer-key')).toHaveTextContent('names all three segments')
    expect(screen.getByRole('region', { name: 'Why, from the slides' })).toHaveTextContent('Slides 3 and 4 name the three segments in order.')
    expect(screen.getByText('SYN then SYN-ACK')).toBeInTheDocument()
    // nothing is recorded until the student has said how it went, and no grader is asked
    expect(api.queueAnswer).not.toHaveBeenCalled()
    expect(api.answer).not.toHaveBeenCalled()
    expect(screen.queryByText(/Correct|Incorrect/)).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'I got it right' }))

    expect(await screen.findByText('Correct')).toBeInTheDocument()
    expect(api.queueAnswer).toHaveBeenCalledExactlyOnceWith(1, 2, { questionId: 10, answerText: 'SYN then SYN-ACK', selfCorrect: true })
    expect(screen.getByText('SYN then SYN-ACK')).toBeInTheDocument()
    expect(model).toHaveTextContent('SYN, then SYN-ACK, then ACK.')
    expect(screen.getByRole('button', { name: 'I was actually wrong' })).toBeDisabled()
  })

  test('the student marking a written answer wrong queues it as wrong', async () => {
    vi.mocked(api.studyQueue).mockResolvedValue(queue(written))
    await renderOffline()
    await userEvent.type(screen.getByRole('textbox'), 'SYN')
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))

    await userEvent.click(await screen.findByRole('button', { name: 'I got it wrong' }))

    expect(await screen.findByText('Incorrect')).toBeInTheDocument()
    expect(api.queueAnswer).toHaveBeenCalledWith(1, 2, { questionId: 10, answerText: 'SYN', selfCorrect: false })
  })

  test('a question the saved reviews cannot mark is passed over for the next one that can be', async () => {
    vi.mocked(api.studyQueue).mockResolvedValue(queue(teardown, handshake))
    await renderOffline()

    expect(screen.getByText('Steps in the TCP handshake?')).toBeInTheDocument()
    expect(screen.queryByText('Which flag closes a connection?')).not.toBeInTheDocument()
  })

  test('when the saved queue runs out the page says what that means, with the answered ones a step back', async () => {
    vi.mocked(api.studyQueue).mockResolvedValue(queue(handshake))
    await renderOffline()
    await userEvent.click(screen.getByRole('button', { name: '3' }))
    vi.mocked(api.studyQueue).mockResolvedValue(queue())

    await userEvent.click(await screen.findByRole('button', { name: 'Next question' }))

    expect(await screen.findByText('Nothing else is due in what this device has saved.')).toBeInTheDocument()
    expect(left()).toHaveTextContent('0')
    expect(screen.getByText('2 of 2')).toBeInTheDocument()
  })

  test('a course that was never saved says so, in a sentence', async () => {
    vi.mocked(api.studyQueue).mockResolvedValue(null)
    goOffline()
    renderInCourse(<StudyPage />, 'study')

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(NOT_SAVED))
    expect(api.next).not.toHaveBeenCalled()
  })

  test('a queue saved without its answers is no use either', async () => {
    vi.mocked(api.reviews).mockRejectedValue(new ApiFailure('offline', OFFLINE))
    goOffline()
    renderInCourse(<StudyPage />, 'study')

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(NOT_SAVED))
  })
})

describe('when the connection returns', () => {
  test('the question on the table stays where it is, and its answer goes straight to the server', async () => {
    await renderOffline()
    vi.mocked(api.answer).mockResolvedValue({ id: 5, verdict: 'CORRECT', score: 1, feedback: null, answerKey: '3' })

    await comeBack()

    expect(screen.getByText('Steps in the TCP handshake?')).toBeInTheDocument()
    expect(api.next).not.toHaveBeenCalled()
    // the head's figure is the server's again
    await waitFor(() => expect(left()).toHaveTextContent('16'))

    await userEvent.click(screen.getByRole('button', { name: '3' }))
    expect(await screen.findByText('Correct')).toBeInTheDocument()
    expect(api.answer).toHaveBeenCalledWith({ questionId: 9, answerIndex: 2 })
    expect(api.queueAnswer).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'I was actually wrong' })).toBeEnabled()
  })

  test('what was answered offline is still one step back, and Next question asks the server', async () => {
    await renderOffline()
    await userEvent.click(screen.getByRole('button', { name: '3' }))
    await screen.findByText('Correct')
    vi.mocked(api.next).mockResolvedValue(teardown)

    await comeBack()
    expect(option('3')).toHaveTextContent('Your answer, right')
    await userEvent.click(screen.getByRole('button', { name: 'Next question' }))

    expect(await screen.findByText('Which flag closes a connection?')).toBeInTheDocument()
    expect(api.next).toHaveBeenCalledWith(1)
    await userEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(option('3')).toHaveTextContent('Your answer, right')
  })

  test('a written answer waiting for the student\'s mark is sent with that mark, and no grader is asked', async () => {
    vi.mocked(api.studyQueue).mockResolvedValue(queue(written))
    await renderOffline()
    await userEvent.type(screen.getByRole('textbox'), 'SYN')
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    await screen.findByText('Model answer')
    vi.mocked(api.answer).mockResolvedValue({ id: 6, verdict: 'CORRECT', score: 1, feedback: null, answerKey: 'SYN, then SYN-ACK, then ACK.' })

    await comeBack()
    await userEvent.click(screen.getByRole('button', { name: 'I got it right' }))

    expect(await screen.findByText('Correct')).toBeInTheDocument()
    expect(api.answer).toHaveBeenCalledWith({ questionId: 10, answerText: 'SYN', selfCorrect: true })
    expect(api.queueAnswer).not.toHaveBeenCalled()
  })

  test('with the saved queue run out, the page asks the server what is due', async () => {
    vi.mocked(api.studyQueue).mockResolvedValue(queue())
    goOffline()
    renderInCourse(<StudyPage />, 'study')
    await screen.findByText('Nothing else is due in what this device has saved.')

    await comeBack()

    expect(await screen.findByText('Steps in the TCP handshake?')).toBeInTheDocument()
    expect(api.next).toHaveBeenCalledTimes(1)
  })

  test('a course that had nothing saved loads as soon as the server can be asked', async () => {
    vi.mocked(api.studyQueue).mockResolvedValue(null)
    goOffline()
    renderInCourse(<StudyPage />, 'study')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(NOT_SAVED))

    await comeBack()

    expect(await screen.findByText('Steps in the TCP handshake?')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('when the connection goes', () => {
  test('a question the server gave stays on the table and is marked here', async () => {
    renderInCourse(<StudyPage />, 'study')
    await screen.findByText('Steps in the TCP handshake?')

    await act(async () => { goOffline() })
    expect(screen.getByText('Steps in the TCP handshake?')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '3' }))

    expect(await screen.findByText('Correct')).toBeInTheDocument()
    expect(api.answer).not.toHaveBeenCalled()
    expect(api.queueAnswer).toHaveBeenCalledWith(1, 1, { questionId: 9, answerIndex: 2 })
  })

  test('a question whose answer is not in what was saved says so, and nothing is queued', async () => {
    vi.mocked(api.next).mockResolvedValue(teardown)
    renderInCourse(<StudyPage />, 'study')
    await screen.findByText('Which flag closes a connection?')

    await act(async () => { goOffline() })
    await userEvent.click(screen.getByRole('button', { name: 'FIN' }))

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(ANSWER_NOT_SAVED))
    expect(api.queueAnswer).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'FIN' })).toBeEnabled()
  })

  test('an empty queue the server reported stays empty', async () => {
    vi.mocked(api.next).mockResolvedValue(null)
    renderInCourse(<StudyPage />, 'study')
    await screen.findByText('Nothing due. Come back tomorrow.')

    await act(async () => { goOffline() })

    expect(screen.getByText('Nothing due. Come back tomorrow.')).toBeInTheDocument()
  })
})

describe('a request that fails for a network reason while the app thinks it is online', () => {
  test('the next question comes from the saved queue instead', async () => {
    vi.mocked(api.next).mockRejectedValue(new ApiFailure('offline', OFFLINE))
    renderInCourse(<StudyPage />, 'study')

    expect(await screen.findByText('Steps in the TCP handshake?')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(api.studyQueue).toHaveBeenCalledWith(1)
  })

  test('with nothing saved, the failure is what the page says', async () => {
    vi.mocked(api.next).mockRejectedValue(new ApiFailure('waking', WAKING, 503))
    vi.mocked(api.studyQueue).mockResolvedValue(null)
    renderInCourse(<StudyPage />, 'study')

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(WAKING))
  })

  test('a refusal is not a network reason: it shows, and the saved queue is left alone', async () => {
    vi.mocked(api.next).mockRejectedValue(new ApiFailure('refused', 'That isn\'t there any more. It may have been deleted.', 404))
    renderInCourse(<StudyPage />, 'study')

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('That isn\'t there any more.'))
    expect(api.studyQueue).not.toHaveBeenCalled()
  })

  test('an answer whose POST got no answer is marked here and queued, so it is never asked for twice', async () => {
    vi.mocked(api.answer).mockRejectedValue(new ApiFailure('waking', WAKING))
    renderInCourse(<StudyPage />, 'study')
    await screen.findByText('Steps in the TCP handshake?')

    await userEvent.click(screen.getByRole('button', { name: '3' }))

    expect(await screen.findByText('Correct')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(api.answer).toHaveBeenCalledExactlyOnceWith({ questionId: 9, answerIndex: 2 })
    // the same answer, which api.ts sends under the id the POST carried
    expect(api.queueAnswer).toHaveBeenCalledExactlyOnceWith(1, 1, { questionId: 9, answerIndex: 2 })
    expect(screen.getByRole('button', { name: 'I was actually wrong' })).toBeDisabled()
  })

  test('a written answer whose POST got no answer shows the model answer for the student to mark', async () => {
    vi.mocked(api.next).mockResolvedValue(written)
    vi.mocked(api.answer).mockRejectedValue(new ApiFailure('offline', OFFLINE))
    renderInCourse(<StudyPage />, 'study')
    await screen.findByText('Describe the handshake.')
    await userEvent.type(screen.getByRole('textbox'), 'SYN')
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))

    expect((await screen.findByText('Model answer')).closest('.answer-key')).toHaveTextContent('SYN, then SYN-ACK, then ACK.')
    expect(api.queueAnswer).not.toHaveBeenCalled()
  })

  test('with no saved review to mark it by, the failure shows and the question can be answered again', async () => {
    vi.mocked(api.answer).mockRejectedValue(new ApiFailure('offline', OFFLINE))
    vi.mocked(api.reviews).mockRejectedValue(new ApiFailure('offline', OFFLINE))
    renderInCourse(<StudyPage />, 'study')
    await screen.findByText('Steps in the TCP handshake?')

    await userEvent.click(screen.getByRole('button', { name: '3' }))

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(OFFLINE))
    expect(api.queueAnswer).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '3' })).toBeEnabled()
  })
})

describe('the saved queue kept true while online', () => {
  test('an answer the server marked takes its topic out of the saved queue', async () => {
    vi.mocked(api.answer).mockResolvedValue({ id: 1, verdict: 'INCORRECT', score: 0, feedback: null, answerKey: '3' })
    renderInCourse(<StudyPage />, 'study')
    await screen.findByText('Steps in the TCP handshake?')

    await userEvent.click(screen.getByRole('button', { name: '1' }))
    await screen.findByText('Incorrect')

    expect(api.leaveQueue).toHaveBeenCalledExactlyOnceWith(1, 1)
    expect(api.queueAnswer).not.toHaveBeenCalled()
  })

  test('an answer still waiting for its grade leaves the queue only once it has one', async () => {
    vi.mocked(api.next).mockResolvedValue(written)
    vi.mocked(api.answer).mockResolvedValue({ id: 2, verdict: 'PENDING', score: null, feedback: null, answerKey: 'SYN, SYN-ACK, ACK' })
    vi.mocked(api.selfGrade).mockResolvedValue({ id: 2, verdict: 'CORRECT', score: 1, feedback: null })
    renderInCourse(<StudyPage />, 'study')
    await screen.findByText('Describe the handshake.')
    await userEvent.type(screen.getByRole('textbox'), 'SYN')
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    await screen.findByText('Grader unavailable. Grade this one yourself')
    expect(api.leaveQueue).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'I got it right' }))

    await waitFor(() => expect(api.leaveQueue).toHaveBeenCalledExactlyOnceWith(1, 2))
  })
})
