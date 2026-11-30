import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, vi } from 'vitest'
import { api, type QuestionReview, type QuizQuestion } from '../api'
import { ANSWER_NOT_SAVED, ApiFailure, OFFLINE, SERVER_PROBLEM } from '../errors'
import { reportOutcome } from '../offline/connection'
import { renderInCourse } from '../test/render'
import QuizPage from './QuizPage'

/* The quiz without the server: it starts and goes on from what api.ts hands back from the saved
   copies, and marks from the course's saved reviews. The outbox's part is in offline/flows.test.ts. */

const course = { id: 1, name: 'CS 149', term: 'Fall 2026', concepts: 3, questions: 3, dueToday: 2, archived: false }

vi.mock('../api', () => ({
  api: {
    overview: vi.fn(), quiz: vi.fn(), review: vi.fn(), exams: vi.fn(), retire: vi.fn(), restore: vi.fn(),
    quizProgress: vi.fn(), saveQuizProgress: vi.fn(), clearQuizProgress: vi.fn(), reviews: vi.fn(),
  },
}))

vi.mock('./Diagram', () => ({
  default: ({ label }: { label: string }) => <figure aria-label={label} />,
}))

const mc: QuizQuestion = {
  id: 9, conceptId: 1, lectureId: 7, topic: 'TCP handshake', lecture: 'Lecture 3.pdf', lectureTitle: 'TCP connections', type: 'MC',
  prompt: 'How many segments open a TCP connection?', options: ['1', '2', '3', '4'], sourcePages: '3',
}
const sa: QuizQuestion = {
  id: 10, conceptId: 2, lectureId: 7, topic: 'Connection setup', lecture: 'Lecture 3.pdf', lectureTitle: 'TCP connections', type: 'SHORT_ANSWER',
  prompt: 'Describe the handshake.', options: [], sourcePages: '3,4',
}
const tlb: QuizQuestion = {
  id: 11, conceptId: 3, lectureId: 8, topic: 'Paging', lecture: 'Paging.pdf', type: 'MC',
  prompt: 'What does the TLB cache?', options: ['Translations', 'Pages'], sourcePages: '12',
}

const saved: QuestionReview[] = [
  {
    id: 9, correctIndex: 2, modelAnswer: null, rubric: null, explanation: 'Slide 3 shows SYN, SYN-ACK and ACK.',
    optionExplanations: ['Only the SYN.', 'Stops before the ACK.', 'All three on slide 3.', 'Slide 3 never shows a fourth.'], diagram: null,
  },
  {
    id: 10, correctIndex: null, modelAnswer: 'SYN, SYN-ACK, ACK', rubric: '- names all three segments\n- in order',
    explanation: 'Slides 3 and 4 name the three segments in order.', optionExplanations: [], diagram: null,
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  reportOutcome('answered')
  // no swaps: the quiz asks in bank order
  vi.spyOn(Math, 'random').mockReturnValue(0.999)
  vi.mocked(api.overview).mockResolvedValue([course])
  vi.mocked(api.quiz).mockResolvedValue([mc, sa, tlb])
  vi.mocked(api.quizProgress).mockResolvedValue(null)
  vi.mocked(api.saveQuizProgress).mockImplementation(async (_id, run) => run)
  vi.mocked(api.clearQuizProgress).mockResolvedValue(undefined)
  vi.mocked(api.review).mockRejectedValue(new ApiFailure('offline', OFFLINE))
  vi.mocked(api.reviews).mockResolvedValue(saved)
  vi.mocked(api.exams).mockResolvedValue([])
})

const marked = () => screen.getByRole('list', { name: 'Why each option is right or wrong' })
const option = (text: string) => within(marked()).getByText(text).closest('li')!

async function startOffline() {
  reportOutcome('unreachable')
  renderInCourse(<QuizPage />, 'quiz')
  await userEvent.click(await screen.findByRole('button', { name: 'Start the quiz · 3 questions' }))
  await screen.findByText(mc.prompt)
}

describe('with no connection', () => {
  test('a quiz starts from the saved list and its run is kept, as it is online', async () => {
    await startOffline()

    expect(screen.getByText('Question 1 of 3')).toBeInTheDocument()
    expect(api.saveQuizProgress).toHaveBeenCalledWith(1, { order: [9, 10, 11], answers: {}, finished: false })
  })

  test('a pick is marked from the saved reviews, and the server is not asked about the one question', async () => {
    await startOffline()

    await userEvent.click(screen.getByRole('button', { name: '1' }))

    expect(await screen.findByText('Incorrect')).toBeInTheDocument()
    expect(option('1')).toHaveClass('is-miss')
    expect(option('3')).toHaveTextContent('Right answer')
    expect(option('3')).toHaveTextContent('All three on slide 3.')
    expect(screen.getByRole('region', { name: 'Why, from the slides' })).toHaveTextContent('Slide 3 shows SYN, SYN-ACK and ACK.')
    expect(api.review).not.toHaveBeenCalled()
    expect(api.reviews).toHaveBeenCalledWith(1)
    expect(api.saveQuizProgress).toHaveBeenLastCalledWith(1, expect.objectContaining({
      answers: { 9: { picked: 0, text: '', correct: false } },
    }))
  })

  test('the saved reviews are read once for the visit, however many questions they mark', async () => {
    await startOffline()
    await userEvent.click(screen.getByRole('button', { name: '3' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Next question' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Show the answer' }))

    expect((await screen.findByText('Model answer')).closest('.answer-key')).toHaveTextContent('SYN, SYN-ACK, ACK')
    expect(screen.getByText('What a right answer needs').closest('.answer-key')).toHaveTextContent('names all three segments')
    expect(api.reviews).toHaveBeenCalledTimes(1)
  })

  test('a question the saved reviews do not hold says so, and stays answerable for when the connection is back', async () => {
    vi.mocked(api.quizProgress).mockResolvedValue({ order: [11, 9], answers: {}, finished: false })
    reportOutcome('unreachable')
    renderInCourse(<QuizPage />, 'quiz')
    await screen.findByText(tlb.prompt)

    await userEvent.click(screen.getByRole('button', { name: 'Translations' }))

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(ANSWER_NOT_SAVED))
    expect(screen.getByRole('button', { name: 'Translations' })).toBeEnabled()
    expect(screen.getByRole('progressbar', { name: 'Questions answered' })).toHaveAttribute('aria-valuenow', '0')
  })

  test('reporting a question is off, and says it needs a connection', async () => {
    await startOffline()

    const report = screen.getByRole('button', { name: 'Report question' })
    expect(report).toBeDisabled()
    expect(report).toHaveAccessibleDescription('Reporting a question needs a connection.')
    expect(api.retire).not.toHaveBeenCalled()

    await act(async () => { reportOutcome('answered') })
    expect(screen.getByRole('button', { name: 'Report question' })).toBeEnabled()
    expect(screen.queryByText('Reporting a question needs a connection.')).not.toBeInTheDocument()
  })

  test('a missed question whose explanation is not saved ends in a sentence, not in a wait', async () => {
    vi.mocked(api.quizProgress).mockResolvedValue({
      order: [11, 9], finished: true,
      answers: { 11: { picked: 1, text: '', correct: false }, 9: { picked: 0, text: '', correct: false } },
    })
    reportOutcome('unreachable')
    renderInCourse(<QuizPage />, 'quiz')
    await screen.findByRole('heading', { name: 'Quiz finished' })

    await userEvent.click(screen.getByText(tlb.prompt))
    const row = screen.getByText(tlb.prompt).closest('li')!
    expect(await within(row).findByText('The answer and explanation for this question could not be loaded.')).toBeInTheDocument()
    expect(within(row).queryByText('Loading why…')).not.toBeInTheDocument()

    // one the saved reviews do hold opens with its key and why
    await userEvent.click(screen.getByText(mc.prompt))
    const held = screen.getByText(mc.prompt).closest('li')!
    expect(await within(held).findByText('Right answer')).toBeInTheDocument()
    expect(held).toHaveTextContent('Slide 3 shows SYN, SYN-ACK and ACK.')
  })
})

describe('online, when the one question\'s review cannot be reached', () => {
  test('the saved reviews mark the answer instead', async () => {
    renderInCourse(<QuizPage />, 'quiz')
    await userEvent.click(await screen.findByRole('button', { name: 'Start the quiz · 3 questions' }))
    await screen.findByText(mc.prompt)

    await userEvent.click(screen.getByRole('button', { name: '3' }))

    expect(await screen.findByText('Correct')).toBeInTheDocument()
    expect(api.review).toHaveBeenCalledWith(9)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  test('with nothing saved for it, the failure is what the page says', async () => {
    vi.mocked(api.review).mockRejectedValue(new ApiFailure('server', SERVER_PROBLEM, 500))
    vi.mocked(api.reviews).mockRejectedValue(new ApiFailure('server', SERVER_PROBLEM, 500))
    renderInCourse(<QuizPage />, 'quiz')
    await userEvent.click(await screen.findByRole('button', { name: 'Start the quiz · 3 questions' }))
    await screen.findByText(mc.prompt)

    await userEvent.click(screen.getByRole('button', { name: '3' }))

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(SERVER_PROBLEM))
    expect(screen.getByRole('button', { name: '3' })).toBeEnabled()
  })

  test('a refusal is not papered over with a saved copy', async () => {
    vi.mocked(api.review).mockRejectedValue(new ApiFailure('refused', 'That isn\'t there any more. It may have been deleted.', 404))
    renderInCourse(<QuizPage />, 'quiz')
    await userEvent.click(await screen.findByRole('button', { name: 'Start the quiz · 3 questions' }))
    await screen.findByText(mc.prompt)

    await userEvent.click(screen.getByRole('button', { name: '3' }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('That isn\'t there any more.'))
    expect(api.reviews).not.toHaveBeenCalled()
  })
})
