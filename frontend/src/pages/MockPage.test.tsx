import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, vi } from 'vitest'
import { api, type Exam, type MockExam, type MockSaveOutcome, type QuestionReview, type QuizQuestion, type Readiness } from '../api'
import { setUser } from '../auth'
import { NOT_SAVED, OFFLINE } from '../errors'
import { CLOCK_TICK_MS } from '../mock'
import { loadRun, mockRunKey } from '../mockRun'
import { reportOutcome } from '../offline/connection'
import CourseLayout from '../shell/CourseLayout'
import { UploadQueueProvider } from '../shell/UploadQueue'
import MockPage from './MockPage'

vi.mock('../api', () => ({
  api: {
    overview: vi.fn(), quiz: vi.fn(), exams: vi.fn(), mocks: vi.fn(), readiness: vi.fn(), reviews: vi.fn(),
    saveMock: vi.fn(), review: vi.fn(),
  },
}))

// jsdom cannot lay out an SVG, so the diagram stands in as a figure carrying its label
vi.mock('./Diagram', () => ({
  default: ({ label }: { label: string }) => <figure aria-label={label} />,
}))

const course = { id: 1, name: 'CS 149', term: 'Fall 2026', concepts: 4, questions: 4, dueToday: 2, archived: false }
const START = new Date('2026-11-21T18:00:00Z')
const MINUTE = 60_000

const plan = { daysLeft: 14, reviewDays: 3, lastNewDay: '2026-12-01', topics: 3, topicsLeft: 1, newToday: 2, reviewsToday: 5 }
const midterm: Exam = { id: 4, name: 'Midterm', date: '2026-12-05', lectureIds: [7], status: 'upcoming', plan }
const final: Exam = { id: 5, name: 'Final', date: '2026-12-18', lectureIds: [7, 8], status: 'upcoming', plan }
const old: Exam = { id: 3, name: 'Quiz 1', date: '2026-10-01', lectureIds: [7], status: 'past', plan: null }

// the midterm covers lecture 7: two multiple choice and one written. The paging question is lecture 8's.
const handshake: QuizQuestion = {
  id: 9, conceptId: 1, lectureId: 7, topic: 'TCP handshake', lecture: 'Lecture 3.pdf', lectureTitle: 'TCP connections', type: 'MC',
  prompt: 'How many segments open a TCP connection?', options: ['One', 'Two', 'Three', 'Four'], sourcePages: '3',
}
const written: QuizQuestion = {
  id: 10, conceptId: 2, lectureId: 7, topic: 'Connection setup', lecture: 'Lecture 3.pdf', lectureTitle: 'TCP connections', type: 'SHORT_ANSWER',
  prompt: 'Describe the handshake.', options: [], sourcePages: '3,4',
}
const teardown: QuizQuestion = {
  id: 12, conceptId: 4, lectureId: 7, topic: 'Teardown', lecture: 'Lecture 3.pdf', lectureTitle: 'TCP connections', type: 'MC',
  prompt: 'Which flag closes a connection?', options: ['SYN', 'FIN'], sourcePages: '9',
}
const paging: QuizQuestion = {
  id: 11, conceptId: 3, lectureId: 8, topic: 'Paging', lecture: 'Paging.pdf', type: 'MC',
  prompt: 'What does the TLB cache?', options: ['Translations', 'Pages'], sourcePages: '12',
}

const reviews: QuestionReview[] = [
  {
    id: 9, correctIndex: 2, modelAnswer: null, rubric: null, explanation: 'Slide 3 shows SYN, SYN-ACK and ACK.',
    optionExplanations: ['Only the SYN.', 'Stops before the ACK.', 'All three on slide 3.', 'Slide 3 never shows a fourth.'], diagram: null,
  },
  {
    id: 10, correctIndex: null, modelAnswer: 'SYN, then SYN-ACK, then ACK.', rubric: 'Names all three segments, in order.',
    explanation: 'Slides 3 and 4 name the three segments.', optionExplanations: [], diagram: null,
  },
  { id: 11, correctIndex: 0, modelAnswer: null, rubric: null, explanation: null, optionExplanations: [], diagram: null },
  { id: 12, correctIndex: 1, modelAnswer: null, rubric: null, explanation: 'FIN ends it, on slide 9.', optionExplanations: [], diagram: null },
]

const readiness = (percent: number): Readiness => ({
  examId: 4, percent, topics: 3, secure: 1, shaky: 1, weak: 1, notStarted: 0, weakest: [], mocks: 0, lastMock: null,
})
const savedMock: MockExam = {
  id: 'x', examId: 4, startedAt: '2026-11-21T18:00:00Z', finishedAt: '2026-11-21T18:02:00Z', minutes: 5, total: 3, correct: 2, percent: 67,
}

// how the save ends is each test's to decide: left alone, the result waits
let settle: (outcome: MockSaveOutcome) => void

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  vi.clearAllMocks()
  localStorage.clear()
  setUser('bryan')
  reportOutcome('answered')
  // no swaps: the exam asks in bank order, so each test knows which question comes next
  vi.spyOn(Math, 'random').mockReturnValue(0.999)
  vi.mocked(api.overview).mockResolvedValue([course])
  vi.mocked(api.quiz).mockResolvedValue([handshake, written, paging, teardown])
  vi.mocked(api.exams).mockResolvedValue([midterm])
  vi.mocked(api.mocks).mockResolvedValue([])
  vi.mocked(api.readiness).mockResolvedValue([readiness(50)])
  vi.mocked(api.reviews).mockResolvedValue(reviews)
  vi.mocked(api.saveMock).mockImplementation(async () => ({
    settled: new Promise<MockSaveOutcome>(resolve => { settle = resolve }),
  }))
})

afterEach(() => {
  // the page reads who is signed in, so it is taken down before the account is
  cleanup()
  setUser(null)
  reportOutcome('answered')
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/* lets every promise the page is waiting on land, without moving the clock */
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

async function open(search = '') {
  const view = render(
    <MemoryRouter initialEntries={[`/courses/1/mock${search}`]}>
      <Routes>
        <Route path="/courses/:courseId" element={<CourseLayout />}>
          <Route path="mock" element={<MockPage />} />
          <Route path="dashboard" element={<p>the dashboard</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
    { wrapper: UploadQueueProvider },
  )
  await flush()
  await flush()
  return view
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const startButton = () => screen.getByRole('button', { name: /^Start the exam/ })
const timer = () => screen.getByRole('timer')
const navigator = () => within(screen.getByRole('navigation', { name: 'Questions' }))
const option = (name: string) => screen.getByRole('button', { name })
const prompt = () => document.querySelector<HTMLElement>('.prompt')!
const warning = () => document.querySelector<HTMLElement>('.quiz-top [role="status"]')!
const saveLine = () => document.querySelector<HTMLElement>('.mock-save')!
const tiles = () => within(document.querySelector<HTMLElement>('.quiz-summary .figures')!)

async function start() {
  await open()
  fireEvent.click(startButton())
  await flush()
}

/* the three questions answered: the first right, the written one in words, the last wrong */
function answerAll() {
  click('Three')
  click('Next question')
  fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'SYN, SYN-ACK, ACK' } })
  click('Next question')
  click('SYN')
}

describe('the setup', () => {
  test('says which exam, what it covers, and opens on twenty questions capped at the pool, a minute and a half each', async () => {
    await open()
    expect(screen.getByRole('heading', { name: 'Mock exam' })).toBeInTheDocument()
    expect(screen.getByText('Midterm')).toBeInTheDocument()
    expect(screen.getByText('It covers 1 lecture, 3 questions')).toBeInTheDocument()
    expect(screen.getByText('TCP connections')).toBeInTheDocument()
    // the paging lecture is not the midterm's
    expect(screen.queryByText('Paging')).not.toBeInTheDocument()
    expect(screen.getByRole('spinbutton', { name: 'Questions, of 3' })).toHaveValue(3)
    expect(screen.getByRole('spinbutton', { name: 'Minutes' })).toHaveValue(5)
    expect(startButton()).toHaveTextContent('Start the exam · 3 questions · 5 minutes')
    expect(api.mocks).toHaveBeenCalledWith(4)
  })

  test('opens on the exam\'s last mock when there is one', async () => {
    vi.mocked(api.mocks).mockResolvedValue([{ ...savedMock, total: 2, minutes: 12 }, { ...savedMock, total: 3, minutes: 30 }])
    await open()
    expect(screen.getByRole('spinbutton', { name: 'Questions, of 3' })).toHaveValue(2)
    expect(screen.getByRole('spinbutton', { name: 'Minutes' })).toHaveValue(12)
    expect(startButton()).toHaveTextContent('Start the exam · 2 questions · 12 minutes')
  })

  test('the minutes follow the count until they are typed, and both are held to what an exam can be', async () => {
    await open()
    const count = screen.getByRole('spinbutton', { name: 'Questions, of 3' })
    const minutes = screen.getByRole('spinbutton', { name: 'Minutes' })
    fireEvent.change(count, { target: { value: '2' } })
    expect(minutes).toHaveValue(3)
    fireEvent.change(count, { target: { value: '40' } })
    expect(startButton()).toHaveTextContent('Start the exam · 3 questions · 5 minutes')
    fireEvent.change(minutes, { target: { value: '9' } })
    fireEvent.change(count, { target: { value: '1' } })
    expect(startButton()).toHaveTextContent('Start the exam · 1 question · 9 minutes')
    fireEvent.change(minutes, { target: { value: '' } })
    expect(startButton()).toHaveTextContent('Start the exam · 1 question · 2 minutes')
  })

  test('the nearest exam ahead is the default, and the address or the picker chooses another', async () => {
    vi.mocked(api.exams).mockResolvedValue([old, final, midterm])
    await open()
    expect(screen.getByRole('radio', { name: 'Midterm' })).toBeChecked()
    expect(screen.queryByRole('radio', { name: 'Quiz 1' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Final' }))
    await flush()
    expect(screen.getByRole('radio', { name: 'Final' })).toBeChecked()
    // the final covers both lectures
    expect(screen.getByText('It covers 2 lectures, 4 questions')).toBeInTheDocument()
    expect(api.mocks).toHaveBeenCalledWith(5)
  })

  test('?exam= opens on that exam', async () => {
    vi.mocked(api.exams).mockResolvedValue([midterm, final])
    await open('?exam=5')
    expect(screen.getByRole('radio', { name: 'Final' })).toBeChecked()
    expect(screen.getByText('It covers 2 lectures, 4 questions')).toBeInTheDocument()
  })

  test('with no exam ahead it says so and links to adding one', async () => {
    vi.mocked(api.exams).mockResolvedValue([])
    await open()
    expect(screen.getByText(/This course has no exam yet\./)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Add an exam' })).toHaveAttribute('href', '/courses/1/dashboard')
    expect(screen.queryByRole('button', { name: /^Start the exam/ })).not.toBeInTheDocument()
  })

  test('with only past exams it says they have passed', async () => {
    vi.mocked(api.exams).mockResolvedValue([old])
    await open()
    expect(screen.getByText(/Every exam in this course has passed\./)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Add an exam' })).toBeInTheDocument()
  })

  test('an exam whose lectures have no questions cannot be sat, and says what to do', async () => {
    vi.mocked(api.exams).mockResolvedValue([{ ...midterm, lectureIds: [99] }])
    await open()
    expect(screen.getByText(/This exam's lectures have no questions yet\./)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Start the exam/ })).not.toBeInTheDocument()
  })

  test('an exam whose answers cannot be fetched does not start, and says why', async () => {
    vi.mocked(api.reviews).mockRejectedValue(new Error(OFFLINE))
    await open()
    fireEvent.click(startButton())
    await flush()
    expect(screen.getByRole('alert')).toHaveTextContent(OFFLINE)
    expect(screen.queryByRole('timer')).not.toBeInTheDocument()
    expect(loadRun('bryan', 4)).toBeNull()
  })

  test('a question whose key was not saved with the rest could not be marked, so it is not asked', async () => {
    // the quiz list and the reviews were saved at different times, and the bank grew in between
    vi.mocked(api.reviews).mockResolvedValue(reviews.filter(review => review.id !== teardown.id))
    await start()
    expect(screen.getByText(/1 of 2$/, { selector: '.quiz-count' })).toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem(mockRunKey('bryan', 4))!).order).toEqual([9, 10])
  })

  test('with no key saved for any of its questions the exam does not start, and says the course is not saved', async () => {
    vi.mocked(api.reviews).mockResolvedValue([])
    await open()
    fireEvent.click(startButton())
    await flush()
    expect(screen.getByRole('alert')).toHaveTextContent(NOT_SAVED)
    expect(screen.queryByRole('timer')).not.toBeInTheDocument()
    expect(loadRun('bryan', 4)).toBeNull()
  })

  test('a page that fails to load shows the alert', async () => {
    vi.mocked(api.quiz).mockRejectedValue(new Error(OFFLINE))
    await open()
    expect(screen.getByRole('alert')).toHaveTextContent(OFFLINE)
  })
})

describe('the sitting', () => {
  test('starting fetches the keys and shows the first question under a clock that counts down', async () => {
    await start()
    expect(api.reviews).toHaveBeenCalledWith(1)
    expect(prompt()).toHaveTextContent(handshake.prompt)
    expect(screen.getByText(/1 of 3$/, { selector: '.quiz-count' })).toHaveTextContent('Question 1 of 3')
    expect(timer()).toHaveTextContent('5:00')
    await pass(1000)
    expect(timer()).toHaveTextContent('4:59')
    await pass(59_000)
    expect(timer()).toHaveTextContent('4:00')
  })

  test('nothing on the page gives an answer away before the exam is finished', async () => {
    await start()
    answerAll()
    for (const name of ['Question 1, answered', 'Question 2, answered', 'Question 3, answered']) {
      fireEvent.click(navigator().getByRole('button', { name }))
      const page = document.body.textContent ?? ''
      for (const review of reviews) {
        for (const secret of [review.explanation, review.modelAnswer, review.rubric, ...review.optionExplanations]) {
          if (secret) expect(page).not.toContain(secret)
        }
      }
      expect(page).not.toMatch(/Correct|Incorrect|Right answer|Model answer/)
      expect(document.querySelector('.is-key, .is-miss, .quiz-verdict, .why')).not.toBeInTheDocument()
      // no topic and no slide either: an exam does not say where to look
      expect(page).not.toMatch(/slide \d/)
    }
    // the right option and a wrong one are drawn alike
    fireEvent.click(navigator().getByRole('button', { name: 'Question 1, answered' }))
    expect(option('Three').className).toBe('opt is-picked')
    click('Two')
    expect(option('Two').className).toBe('opt is-picked')
    expect(option('Three').className).toBe('opt')
  })

  test('an answer can change or be taken back, and moving away and back keeps it', async () => {
    await start()
    click('Two')
    expect(option('Two')).toHaveAttribute('aria-pressed', 'true')
    click('Three')
    expect(option('Two')).toHaveAttribute('aria-pressed', 'false')
    expect(option('Three')).toHaveAttribute('aria-pressed', 'true')

    click('Next question')
    expect(prompt()).toHaveTextContent(written.prompt)
    fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'three segments' } })
    click('Previous')
    expect(option('Three')).toHaveAttribute('aria-pressed', 'true')
    click('Next question')
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveValue('three segments')

    click('Previous')
    click('Three')
    expect(option('Three')).toHaveAttribute('aria-pressed', 'false')
    expect(navigator().getByRole('button', { name: 'Question 1, not answered' })).toBeInTheDocument()
  })

  test('the navigator names every question, says which are answered and which is on screen, and jumps to any', async () => {
    await start()
    const names = () => navigator().getAllByRole('button').map(button => button.getAttribute('aria-label'))
    expect(names()).toEqual(['Question 1, not answered', 'Question 2, not answered', 'Question 3, not answered'])
    expect(navigator().getByRole('button', { name: 'Question 1, not answered' })).toHaveAttribute('aria-current', 'step')

    click('Three')
    fireEvent.click(navigator().getByRole('button', { name: 'Question 3, not answered' }))
    expect(prompt()).toHaveTextContent(teardown.prompt)
    expect(names()).toEqual(['Question 1, answered', 'Question 2, not answered', 'Question 3, not answered'])
    expect(navigator().getByRole('button', { name: 'Question 3, not answered' })).toHaveAttribute('aria-current', 'step')
    expect(navigator().getByRole('button', { name: 'Question 1, answered' })).not.toHaveAttribute('aria-current')
    // answered is a check as well as a word, so the colour is not what says it
    expect(navigator().getByRole('button', { name: 'Question 1, answered' }).querySelector('svg')).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'This mock exam' })).toHaveTextContent('1 answered · 2 to go')
    expect(screen.getByRole('progressbar', { name: 'Questions answered' })).toHaveAttribute('aria-valuenow', '1')
  })

  test('the caret follows the exam to each new question, and the way to the navigator takes it there', async () => {
    await start()
    expect(prompt()).toHaveFocus()
    click('Next question')
    expect(prompt()).toHaveTextContent(written.prompt)
    expect(prompt()).toHaveFocus()
    click('All questions')
    expect(screen.getByRole('navigation', { name: 'Questions' })).toHaveFocus()
    fireEvent.click(navigator().getByRole('button', { name: 'Question 1, not answered' }))
    expect(prompt()).toHaveFocus()
  })

  test('a number key picks an option and Enter goes to the next question, but not while writing an answer', async () => {
    await start()
    fireEvent.keyDown(window, { key: '3' })
    expect(option('Three')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.keyDown(window, { key: '9' })
    expect(option('Three')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.keyDown(window, { key: '2', ctrlKey: true })
    expect(option('Two')).toHaveAttribute('aria-pressed', 'false')

    fireEvent.keyDown(window, { key: 'Enter' })
    expect(prompt()).toHaveTextContent(written.prompt)
    const box = screen.getByRole('textbox', { name: 'Your answer' })
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.keyDown(box, { key: '1' })
    expect(prompt()).toHaveTextContent(written.prompt)

    fireEvent.keyDown(window, { key: 'Enter' })
    expect(prompt()).toHaveTextContent(teardown.prompt)
    // the last question has nowhere further to go
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(prompt()).toHaveTextContent(teardown.prompt)
    expect(screen.queryByRole('button', { name: 'Next question' })).not.toBeInTheDocument()
  })

  test('the timer can be read on demand and is announced only at five minutes and at one', async () => {
    await open()
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Minutes' }), { target: { value: '7' } })
    fireEvent.click(startButton())
    await flush()
    // a timer is not a live region, so its ticking is not read out; its name is the time in words
    expect(timer()).not.toHaveAttribute('aria-live')
    expect(timer()).toHaveAccessibleName('7 minutes left')
    expect(warning()).toBeEmptyDOMElement()

    await pass(2 * MINUTE - 1000)
    expect(timer()).toHaveAccessibleName('5 minutes 1 second left')
    expect(warning()).toBeEmptyDOMElement()
    await pass(1000)
    expect(warning()).toHaveTextContent('Five minutes left.')
    await pass(3 * MINUTE)
    expect(warning()).toHaveTextContent('Five minutes left.')
    await pass(MINUTE)
    expect(warning()).toHaveTextContent('One minute left.')
  })

  test('the clock is one interval, and leaving the page stops it', async () => {
    const started = vi.spyOn(globalThis, 'setInterval')
    const stopped = vi.spyOn(globalThis, 'clearInterval')
    const clocks = () => started.mock.results.filter((_, i) => started.mock.calls[i][1] === CLOCK_TICK_MS)
    const view = await open()
    expect(clocks()).toHaveLength(0)
    fireEvent.click(startButton())
    await flush()
    expect(clocks()).toHaveLength(1)
    // answering, moving and the ticks themselves start no second one
    click('Three')
    click('Next question')
    await pass(20 * CLOCK_TICK_MS)
    expect(clocks()).toHaveLength(1)
    expect(stopped).not.toHaveBeenCalledWith(clocks()[0].value)

    view.unmount()
    expect(stopped).toHaveBeenCalledWith(clocks()[0].value)
  })

  test('the interval stops when the exam does', async () => {
    const started = vi.spyOn(globalThis, 'setInterval')
    const stopped = vi.spyOn(globalThis, 'clearInterval')
    await start()
    const clock = started.mock.results.find((_, i) => started.mock.calls[i][1] === CLOCK_TICK_MS)!
    click('Finish exam')
    click('Finish anyway')
    await flush()
    expect(stopped).toHaveBeenCalledWith(clock.value)
    expect(started.mock.calls.filter(([, ms]) => ms === CLOCK_TICK_MS)).toHaveLength(1)
  })
})

describe('a reload', () => {
  test('picks the sitting up where it was, with the clock still running from its deadline', async () => {
    const view = await open()
    fireEvent.click(startButton())
    await flush()
    click('Three')
    click('Next question')
    fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'three segments' } })
    await pass(MINUTE)

    const kept = JSON.parse(localStorage.getItem(mockRunKey('bryan', 4))!)
    expect(kept).toMatchObject({
      examId: 4, startedAt: START.getTime(), minutes: 5, order: [9, 10, 12], at: 1, finishedAt: null,
      answers: { 9: { picked: 2, text: '' }, 10: { picked: null, text: 'three segments' } },
    })

    view.unmount()
    // the tab is shut for a minute and a half
    vi.setSystemTime(START.getTime() + 2.5 * MINUTE)
    await open()
    expect(prompt()).toHaveTextContent(written.prompt)
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveValue('three segments')
    expect(timer()).toHaveTextContent('2:30')
    expect(navigator().getByRole('button', { name: 'Question 1, answered' })).toBeInTheDocument()
    // the keys come back with it, so it can be marked
    expect(api.reviews).toHaveBeenCalledTimes(2)
    await pass(1000)
    expect(timer()).toHaveTextContent('2:29')
  })

  test('a sitting picked up without the key to one question still ends: that question says its explanation could not be loaded', async () => {
    const view = await open()
    fireEvent.click(startButton())
    await flush()
    answerAll()
    view.unmount()
    // the saved reviews no longer hold the last question
    vi.mocked(api.reviews).mockResolvedValue(reviews.filter(review => review.id !== teardown.id))
    await open()
    fireEvent.click(screen.getAllByRole('button', { name: 'Finish exam' })[0])
    await flush()
    click('I got it right')
    await flush()

    const missed = within(document.querySelector<HTMLElement>('.quiz-missed')!)
    expect(missed.getByText('You picked A: SYN')).toBeInTheDocument()
    expect(missed.getByText('The answer and explanation for this question could not be loaded.')).toBeInTheDocument()
    expect(missed.queryByText('Loading why…')).not.toBeInTheDocument()
    fireEvent.click(missed.getByText(teardown.prompt))
    await flush()
    expect(missed.queryByText('Loading why…')).not.toBeInTheDocument()
    expect(api.review).not.toHaveBeenCalled()
  })

  test('a sitting whose time ran out while the tab was shut is finished at its deadline', async () => {
    const view = await open()
    fireEvent.click(startButton())
    await flush()
    click('Three')
    view.unmount()

    vi.setSystemTime(START.getTime() + 3 * 60 * MINUTE)
    await open()
    await flush()
    expect(screen.getByRole('heading', { name: 'Mock exam result' })).toBeInTheDocument()
    expect(screen.getByText('Time ran out, so the exam finished by itself.')).toBeInTheDocument()
    expect(vi.mocked(api.saveMock).mock.calls[0][3]).toMatchObject({
      startedAt: '2026-11-21T18:00:00.000Z', finishedAt: '2026-11-21T18:05:00.000Z', minutes: 5,
    })
  })

  test('another account on this browser does not see the sitting', async () => {
    const view = await open()
    fireEvent.click(startButton())
    await flush()
    view.unmount()

    setUser('ana')
    await open()
    expect(screen.getByRole('heading', { name: 'Mock exam' })).toBeInTheDocument()
    expect(screen.queryByRole('timer')).not.toBeInTheDocument()
  })
})

describe('finishing', () => {
  test('at zero the exam finishes by itself, with what was answered', async () => {
    await start()
    click('Three')
    await pass(5 * MINUTE - CLOCK_TICK_MS)
    expect(timer()).toHaveTextContent('0:01')
    expect(api.saveMock).not.toHaveBeenCalled()

    await pass(CLOCK_TICK_MS)
    await flush()
    expect(screen.queryByRole('timer')).not.toBeInTheDocument()
    const result = screen.getByRole('heading', { name: 'Mock exam result' })
    expect(result).toHaveFocus()
    expect(screen.getByText('Time ran out, so the exam finished by itself.')).toBeInTheDocument()
    expect(tiles().getByText('1 / 3')).toBeInTheDocument()
    expect(tiles().getByText('5 min 0 s')).toBeInTheDocument()
    expect(api.saveMock).toHaveBeenCalledTimes(1)
    const [courseId, examId, mockId, body] = vi.mocked(api.saveMock).mock.calls[0]
    expect([courseId, examId]).toEqual([1, 4])
    expect(mockId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(body).toEqual({
      startedAt: '2026-11-21T18:00:00.000Z', finishedAt: '2026-11-21T18:05:00.000Z', minutes: 5,
      answers: [
        { questionId: 9, picked: 2, text: null, correct: null },
        { questionId: 10, picked: null, text: null, correct: null },
        { questionId: 12, picked: null, text: null, correct: null },
      ],
    })
  })

  test('Finish exam asks once when questions are unanswered, and keeps going on a no', async () => {
    await start()
    click('Three')
    click('Finish exam')
    const ask = screen.getByRole('group', { name: '2 questions are unanswered. An unanswered question is marked wrong.' })
    expect(ask).toHaveFocus()

    fireEvent.click(within(ask).getByRole('button', { name: 'Keep going' }))
    expect(screen.queryByRole('group', { name: /unanswered/ })).not.toBeInTheDocument()
    expect(prompt()).toHaveFocus()
    expect(timer()).toBeInTheDocument()
    expect(api.saveMock).not.toHaveBeenCalled()

    click('Finish exam')
    click('Finish anyway')
    await flush()
    expect(screen.getByRole('heading', { name: 'Mock exam result' })).toBeInTheDocument()
    expect(screen.getByText('2 questions left unanswered, marked wrong.')).toBeInTheDocument()
    expect(api.saveMock).toHaveBeenCalledTimes(1)
  })

  test('with every question answered it finishes without asking', async () => {
    await start()
    answerAll()
    // the last question's own button and the top bar's both finish
    fireEvent.click(screen.getAllByRole('button', { name: 'Finish exam' })[1])
    expect(screen.queryByRole('group', { name: /unanswered/ })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Mark your written answers' })).toBeInTheDocument()
  })

  test('the student marks each written answer against the model answer, and only then is the result saved', async () => {
    await start()
    answerAll()
    await pass(2 * MINUTE)
    fireEvent.click(screen.getAllByRole('button', { name: 'Finish exam' })[0])
    await flush()

    expect(screen.getByText('Written answer 1 of 1')).toHaveFocus()
    expect(screen.getByText(written.prompt)).toBeInTheDocument()
    expect(screen.getByText('SYN, SYN-ACK, ACK')).toBeInTheDocument()
    expect(screen.getByText('SYN, then SYN-ACK, then ACK.')).toBeInTheDocument()
    expect(screen.getByText('Names all three segments, in order.')).toBeInTheDocument()
    expect(api.saveMock).not.toHaveBeenCalled()
    // the marking survives a reload too: the run is still kept, now closed
    expect(loadRun('bryan', 4)).toMatchObject({ finishedAt: START.getTime() + 2 * MINUTE, marks: {} })

    click('I got it right')
    await flush()
    expect(screen.getByRole('heading', { name: 'Mock exam result' })).toHaveFocus()
    expect(vi.mocked(api.saveMock).mock.calls[0][3]).toEqual({
      startedAt: '2026-11-21T18:00:00.000Z', finishedAt: '2026-11-21T18:02:00.000Z', minutes: 5,
      answers: [
        { questionId: 9, picked: 2, text: null, correct: null },
        { questionId: 10, picked: null, text: 'SYN, SYN-ACK, ACK', correct: true },
        { questionId: 12, picked: 0, text: null, correct: null },
      ],
    })
  })

  test('a written answer marked wrong counts as wrong, and a blank one is never asked about', async () => {
    await start()
    click('Three')
    click('Next question')
    fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: '   ' } })
    click('Finish exam')
    click('Finish anyway')
    await flush()
    // nothing to mark: straight to the result
    expect(screen.getByRole('heading', { name: 'Mock exam result' })).toBeInTheDocument()
    expect(vi.mocked(api.saveMock).mock.calls[0][3].answers[1]).toEqual({ questionId: 10, picked: null, text: null, correct: null })
    expect(tiles().getByText('1 / 3')).toBeInTheDocument()
  })
})

describe('the result', () => {
  async function finishWith(mark: 'I got it right' | 'I got it wrong') {
    await start()
    answerAll()
    await pass(2 * MINUTE)
    fireEvent.click(screen.getAllByRole('button', { name: 'Finish exam' })[0])
    await flush()
    click(mark)
    await flush()
  }

  test('shows the score, the time used, each lecture and every missed question with its explanation', async () => {
    await finishWith('I got it wrong')
    expect(tiles().getByText('1 / 3')).toBeInTheDocument()
    expect(tiles().getByText('33%')).toBeInTheDocument()
    expect(tiles().getByText('2 min 0 s')).toBeInTheDocument()
    expect(tiles().getByText('of 5 minutes used')).toBeInTheDocument()

    expect(screen.getByRole('heading', { name: 'By lecture, weakest first' })).toBeInTheDocument()
    expect(document.querySelector('.quiz-scores')).toHaveTextContent('TCP connections1 / 3')

    const missed = within(document.querySelector<HTMLElement>('.quiz-missed')!)
    expect(missed.getAllByRole('listitem')).toHaveLength(2)
    expect(missed.getByText('You wrote: SYN, SYN-ACK, ACK')).toBeInTheDocument()
    expect(missed.getByText('You picked A: SYN')).toBeInTheDocument()
    // the keys are on the page now that the exam is over
    expect(missed.getByText('B: FIN')).toBeInTheDocument()
    expect(missed.getByText('FIN ends it, on slide 9.')).toBeInTheDocument()
    expect(missed.getByText('SYN, then SYN-ACK, then ACK.')).toBeInTheDocument()
    expect(api.review).not.toHaveBeenCalled()
  })

  test('once the server has it, it says saved and shows the exam\'s readiness with the mock counted', async () => {
    await finishWith('I got it right')
    expect(saveLine()).toHaveTextContent('Saving to your account…')
    expect(document.querySelector('.ready')).not.toBeInTheDocument()

    await act(async () => { settle({ saved: true, mock: savedMock, readiness: [readiness(67)] }) })
    expect(saveLine()).toHaveTextContent('Saved to your account.')
    expect(saveLine()).toHaveAttribute('role', 'status')
    const ready = document.querySelector<HTMLElement>('.ready')!
    expect(ready).toHaveTextContent('67%')
    expect(ready).toHaveTextContent('ready for Midterm, up from 50%')
    // the sitting is over, so nothing is left to pick up
    expect(loadRun('bryan', 4)).toBeNull()
  })

  test('with no connection it says the result is saved on this device and will sync', async () => {
    await start()
    answerAll()
    act(() => reportOutcome('unreachable'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Finish exam' })[0])
    await flush()
    click('I got it right')
    await flush()

    expect(tiles().getByText('2 / 3')).toBeInTheDocument()
    expect(saveLine()).toHaveTextContent('Saved on this device. It will sync when Study OS can reach the server.')
    expect(api.saveMock).toHaveBeenCalledTimes(1)
    expect(loadRun('bryan', 4)).toBeNull()

    // the connection returns and the outbox sends it
    act(() => reportOutcome('answered'))
    await act(async () => { settle({ saved: true, mock: savedMock, readiness: null }) })
    expect(saveLine()).toHaveTextContent('Saved to your account.')
  })

  test('a result the server refuses says so, with the server\'s reason', async () => {
    await finishWith('I got it right')
    await act(async () => { settle({ saved: false, reason: 'That isn\'t there any more. It may have been deleted.' }) })
    expect(saveLine()).toHaveTextContent('Study OS could not save this mock exam. That isn\'t there any more. It may have been deleted.')
  })

  test('a result this browser could not keep stays on screen, and can be tried again', async () => {
    vi.mocked(api.saveMock).mockRejectedValueOnce(new Error('Your sign-in ended. Sign in again.'))
    await finishWith('I got it right')
    expect(saveLine()).toHaveTextContent('Study OS could not keep this mock exam. Your sign-in ended. Sign in again.')
    // the run is still there for the next try
    expect(loadRun('bryan', 4)).not.toBeNull()

    fireEvent.click(within(saveLine()).getByRole('button', { name: 'Try again' }))
    await flush()
    expect(api.saveMock).toHaveBeenCalledTimes(2)
    expect(saveLine()).toHaveTextContent('Saving to your account…')
  })

  test('New mock exam goes back to the setup, pre-filled from the mocks read again', async () => {
    await finishWith('I got it right')
    vi.mocked(api.mocks).mockResolvedValue([{ ...savedMock, total: 3, minutes: 5 }])
    click('New mock exam')
    await flush()
    expect(screen.getByRole('heading', { name: 'Mock exam' })).toHaveFocus()
    expect(startButton()).toHaveTextContent('Start the exam · 3 questions · 5 minutes')
    expect(api.mocks).toHaveBeenCalledTimes(2)

    fireEvent.click(startButton())
    await flush()
    expect(timer()).toHaveTextContent('5:00')
    expect(navigator().getAllByRole('button').map(button => button.getAttribute('aria-label')))
      .toEqual(['Question 1, not answered', 'Question 2, not answered', 'Question 3, not answered'])
  })
})
