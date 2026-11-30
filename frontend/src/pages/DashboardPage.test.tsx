import { act, screen, waitFor, within } from '@testing-library/react'
import { SERVER_PROBLEM } from '../errors'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import { api, type ConceptStats, type Exam, type Readiness } from '../api'
import { announceFresh } from '../offline/fresh'
import { readKeys } from '../offline/keys'
import { READY_FAILED } from '../readiness'
import { renderInCourse } from '../test/render'
import DashboardPage from './DashboardPage'

vi.mock('../api', () => ({
  api: {
    overview: vi.fn().mockResolvedValue([
      // deliberately not the schedule's own dueToday below: the figure reads the overview
      { id: 1, name: 'CS 158A', term: 'Fall 2026', concepts: 39, questions: 139, dueToday: 7, archived: false },
    ]),
    dashboard: vi.fn(),
    exams: vi.fn().mockResolvedValue([]),
    lectures: vi.fn().mockResolvedValue([]),
    readiness: vi.fn().mockResolvedValue([]),
    upload: vi.fn(),
    material: vi.fn(),
  },
}))

test('a lecture dropped on the dashboard reloads the numbers and the exams once it lands', async () => {
  vi.mocked(api.dashboard).mockResolvedValue({ dueToday: 0, concepts: [] })
  vi.mocked(api.upload).mockResolvedValueOnce({ id: 9, filename: 'week4.pptx', status: 'INGESTED', errorMessage: null })
  renderInCourse(<DashboardPage />, 'dashboard')
  await screen.findByText('No concepts yet.')
  const dashboards = vi.mocked(api.dashboard).mock.calls.length
  const lectureLoads = vi.mocked(api.lectures).mock.calls.length
  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], files: [new File(['PK'], 'week4.pptx')] } })
  window.dispatchEvent(drop)
  await waitFor(() => expect(api.upload).toHaveBeenCalledWith(1, expect.any(File)))
  await waitFor(() => expect(vi.mocked(api.dashboard).mock.calls.length).toBe(dashboards + 1))
  await waitFor(() => expect(vi.mocked(api.lectures).mock.calls.length).toBe(lectureLoads + 1))
})

const stats = (over: Partial<ConceptStats>): ConceptStats => ({
  conceptId: 1, name: 'Concept', lecture: 'Lecture 3.pdf', sourcePages: '3', streak: 0,
  attempts: 0, correct: 0, dueDate: '2026-09-05', neverAttempted: true, ...over,
})

/* two lectures: in the first a concept answered right last time and one never started, in the
   second two concepts whose last answer was wrong */
const concepts = [
  stats({ conceptId: 5, name: 'TCP', sourcePages: '3,4', streak: 1, attempts: 4, correct: 3, neverAttempted: false }),
  stats({ conceptId: 6, name: 'UDP', sourcePages: '7' }),
  stats({ conceptId: 7, name: 'Routing', lecture: 'Lecture 4.pdf', sourcePages: '12', attempts: 2, correct: 1, neverAttempted: false }),
  stats({ conceptId: 8, name: 'Congestion', lecture: 'Lecture 4.pdf', sourcePages: null, attempts: 1, correct: 0, neverAttempted: false }),
]

beforeEach(() => {
  vi.mocked(api.dashboard).mockResolvedValue({ dueToday: 2, concepts })
  // no exam ahead unless a test puts one there
  vi.mocked(api.exams).mockResolvedValue([])
  vi.mocked(api.readiness).mockResolvedValue([])
})

const figure = (label: string) => screen.getByText(label).closest('li')!
const lectureNames = () => [...document.querySelectorAll('.lecture-name')].map(el => el.textContent)
const lecture = (name: string) =>
  screen.getByRole('heading', { level: 3, name }).closest<HTMLElement>('.path-node')!
const section = async (title: string) => (await screen.findByRole('heading', { name: title })).closest('section')!
const path = () => screen.findByRole('heading', { name: /^Your path through/ })

test('the figures say what is due, how much is right, and what is left to do', async () => {
  renderInCourse(<DashboardPage />, 'dashboard')
  await waitFor(() => expect(figure('to work on')).toHaveTextContent('2'))
  expect(figure('due today')).toHaveTextContent('7')
  // four of the seven graded answers, with the answers it rests on
  expect(figure('correct, 4 of 7 answers')).toHaveTextContent('57%')
  expect(figure('not started')).toHaveTextContent('1')
})

test('nothing graded is no percent correct at all', async () => {
  vi.mocked(api.dashboard).mockResolvedValueOnce({ dueToday: 1, concepts: [stats({ conceptId: 6, name: 'UDP' })] })
  renderInCourse(<DashboardPage />, 'dashboard')
  await screen.findByText('Answer a few questions and the concepts to work on will show up here.')
  expect(screen.queryByText(/^correct/)).not.toBeInTheDocument()
})

test('the main button starts studying', async () => {
  renderInCourse(<DashboardPage />, 'dashboard')
  expect(await screen.findByRole('link', { name: 'Start studying' })).toHaveAttribute('href', '/courses/1/study')
})

test('the concepts to work on lead the page, weakest first, each with its lecture and slides', async () => {
  renderInCourse(<DashboardPage />, 'dashboard')
  const focus = await section('Work on these next')
  const links = within(focus).getAllByRole('link')
  expect(links.map(a => a.textContent)).toEqual(['Congestion', 'Routing'])
  expect(links[1]).toHaveAttribute('href', '/courses/1/bank/7')
  expect(within(focus).getByText('Routing and Congestion · slide 12')).toBeInTheDocument()
  expect(within(focus).getByText('0 of 1 right')).toBeInTheDocument()
  // right last time, or never tried, is not something to work on
  expect(within(focus).queryByText('TCP')).not.toBeInTheDocument()
  expect(within(focus).queryByText('UDP')).not.toBeInTheDocument()
})

test('with every tried concept right last time, there is nothing to work on', async () => {
  vi.mocked(api.dashboard).mockResolvedValueOnce({ dueToday: 1, concepts: [concepts[0], concepts[1]] })
  renderInCourse(<DashboardPage />, 'dashboard')
  expect(await screen.findByText(/^Nothing to work on/)).toBeInTheDocument()
})

test('only the five weakest lead the page, and a few more are named', async () => {
  const weak = Array.from({ length: 7 }, (_, i) =>
    stats({ conceptId: 20 + i, name: `Weak ${i}`, attempts: 2, correct: i % 2, neverAttempted: false }))
  vi.mocked(api.dashboard).mockResolvedValueOnce({ dueToday: 1, concepts: weak })
  renderInCourse(<DashboardPage />, 'dashboard')
  const focus = await section('Work on these next')
  expect(within(focus).getAllByRole('link')).toHaveLength(5)
  expect(within(focus).getByText('2 more to work on: Weak 3 (1 of 2 right) and Weak 5 (1 of 2 right).')).toBeInTheDocument()
})

test('many more than five are counted and left to the path', async () => {
  const weak = Array.from({ length: 10 }, (_, i) =>
    stats({ conceptId: 20 + i, name: `Weak ${i}`, attempts: 1, correct: 0, neverAttempted: false }))
  vi.mocked(api.dashboard).mockResolvedValueOnce({ dueToday: 1, concepts: weak })
  renderInCourse(<DashboardPage />, 'dashboard')
  const focus = await section('Work on these next')
  expect(within(focus).getByText('5 more concepts to work on, marked on the path below.')).toBeInTheDocument()
})

test('every lecture sits on the path: its share correct and how its concepts stand, in words', async () => {
  renderInCourse(<DashboardPage />, 'dashboard')
  expect(await path()).toHaveTextContent('Your path through 2 lectures')
  expect(screen.getByText('3 of 4 topics started.')).toBeInTheDocument()
  expect(screen.getByText('How this is counted')).toBeInTheDocument()
  // the files are only numbered, so each lecture goes by its first two topics, and its number
  // stays beside them
  expect(lectureNames()).toEqual(['TCP and UDP', 'Routing and Congestion'])
  const three = within(lecture('TCP and UDP'))
  expect(three.getByText('Lecture 3')).toBeInTheDocument()
  expect(three.getByText('2 topics')).toBeInTheDocument()
  expect(three.getByText('75% correct')).toBeInTheDocument()
  expect(three.getByText('1 right')).toBeInTheDocument()
  expect(three.getByText('0 to work on')).toBeInTheDocument()
  expect(three.getByText('1 not started')).toBeInTheDocument()
  const four = within(lecture('Routing and Congestion'))
  expect(four.getByText('33% correct')).toBeInTheDocument()
  expect(four.getByText('2 to work on')).toBeInTheDocument()
})

test('a lecture nobody has started says so, and the work picks up at the first lecture to work on', async () => {
  vi.mocked(api.dashboard).mockResolvedValueOnce({
    dueToday: 2,
    concepts: [stats({ conceptId: 9, name: 'Framing', lecture: 'Lecture 2.pdf' }), ...concepts],
  })
  renderInCourse(<DashboardPage />, 'dashboard')
  await path()
  expect(within(lecture('Framing')).getByText('not started')).toBeInTheDocument()
  expect(lecture('Framing')).not.toHaveClass('is-here')
  expect(lecture('Routing and Congestion')).toHaveClass('is-here')
  expect(within(lecture('Routing and Congestion')).getByText('Pick up here')).toBeInTheDocument()
  expect(screen.getAllByText('Pick up here')).toHaveLength(1)
})

test('a lecture opens to its own concepts, weakest first, each linked to its questions', async () => {
  renderInCourse(<DashboardPage />, 'dashboard')
  await path()
  const four = lecture('Routing and Congestion')
  expect(within(four).getByText('See its 2 concepts')).toBeInTheDocument()
  // the table is named for the lecture the concepts came from
  expect(within(four).getByRole('table', { name: 'Routing and Congestion' })).toBeInTheDocument()
  const names = within(four).getAllByRole('row').slice(1).map(tr => within(tr).getByRole('link').textContent)
  expect(names).toEqual(['Congestion', 'Routing'])
  expect(within(four).getByText('slide 12')).toBeInTheDocument()
  expect(within(four).getByText('Congestion').closest('tr')).toHaveClass('is-weak')
  expect(within(four).getAllByText('needs work')).toHaveLength(2)
  const three = lecture('TCP and UDP')
  expect(within(three).getByText('UDP').closest('tr')).toHaveClass('is-new')
  expect(within(three).getByText('new')).toBeInTheDocument()
  expect(within(three).getByRole('link', { name: 'TCP' })).toHaveAttribute('href', '/courses/1/bank/5')
  expect(within(three).getAllByText('Sat, Sep 5', { selector: 'td' })).toHaveLength(2)
})

test('a lecture goes by the title extraction gave it, with the number from its filename beside it', async () => {
  vi.mocked(api.dashboard).mockResolvedValueOnce({
    dueToday: 0,
    concepts: [
      stats({ conceptId: 30, name: 'Albedo', lecture: 'GEOG1 Lecture 3 Fall 2026.pptx', lectureTitle: 'Albedo and blackbody radiation' }),
      stats({ conceptId: 31, name: 'Seek time', lecture: 'Hard Disk Drives.pdf', lectureTitle: null }),
    ],
  })
  renderInCourse(<DashboardPage />, 'dashboard')
  await path()
  expect(lectureNames()).toEqual(['Albedo and blackbody radiation', 'Hard Disk Drives'])
  const albedo = lecture('Albedo and blackbody radiation')
  expect(within(albedo).getByText('Lecture 3')).toBeInTheDocument()
  expect(albedo).not.toHaveTextContent(/GEOG1|Fall 2026/)
  // a filename with no number has no second line to add
  expect(lecture('Hard Disk Drives').querySelector('.lecture-desc')!.firstElementChild).toHaveTextContent('1 topic')
})

test('every lecture is on one path, with no pages to turn', async () => {
  const many = Array.from({ length: 28 }, (_, i) =>
    stats({ conceptId: 40 + i, name: `Topic ${i}`, lecture: `Lecture ${i + 1}.pdf` }))
  vi.mocked(api.dashboard).mockResolvedValueOnce({ dueToday: 0, concepts: many })
  renderInCourse(<DashboardPage />, 'dashboard')
  expect(await path()).toHaveTextContent('Your path through 28 lectures')
  expect(lectureNames()).toHaveLength(28)
  expect(screen.queryByText(/^Page \d+ of/)).not.toBeInTheDocument()
})

test('an empty schedule says so and points at the bank', async () => {
  vi.mocked(api.dashboard).mockResolvedValueOnce({ dueToday: 0, concepts: [] })
  renderInCourse(<DashboardPage />, 'dashboard')
  expect(await screen.findByRole('heading', { name: 'No concepts yet.' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Add a lecture' })).toHaveAttribute('href', '/courses/1/bank')
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Work on these next' })).not.toBeInTheDocument()
})

test('while it loads, the page holds the shape of what lands', async () => {
  vi.mocked(api.dashboard).mockReturnValueOnce(new Promise(() => {}))
  renderInCourse(<DashboardPage />, 'dashboard')
  await waitFor(() => expect(document.querySelector('.plan[aria-busy="true"]')).toBeInTheDocument())
  expect(document.querySelectorAll('.skeleton').length).toBeGreaterThan(5)
})

test('shows an alert when the dashboard load fails, and tries again', async () => {
  vi.mocked(api.dashboard).mockRejectedValueOnce(new Error(SERVER_PROBLEM))
  renderInCourse(<DashboardPage />, 'dashboard')
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(SERVER_PROBLEM))
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await path()).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('a fresher dashboard that lands after a saved copy was shown repaints the numbers without a reload', async () => {
  renderInCourse(<DashboardPage />, 'dashboard')
  await waitFor(() => expect(figure('to work on')).toHaveTextContent('2'))
  const loads = vi.mocked(api.dashboard).mock.calls.length

  // Routing was answered right since the copy was saved
  const fresher = concepts.map(c => (c.conceptId === 7 ? { ...c, streak: 1, attempts: 3, correct: 2 } : c))
  act(() => announceFresh(readKeys.dashboard(1), { dueToday: 2, concepts: fresher }))

  expect(figure('to work on')).toHaveTextContent('1')
  expect(figure('correct, 5 of 8 answers')).toHaveTextContent('63%')
  expect(vi.mocked(api.dashboard).mock.calls.length).toBe(loads)
})

test('a fresher answer for another course is not this page\'s', async () => {
  renderInCourse(<DashboardPage />, 'dashboard')
  await waitFor(() => expect(figure('to work on')).toHaveTextContent('2'))

  act(() => announceFresh(readKeys.dashboard(2), { dueToday: 0, concepts: [] }))

  expect(figure('to work on')).toHaveTextContent('2')
})

test('fresher exams and lectures repaint the plan the same way', async () => {
  renderInCourse(<DashboardPage />, 'dashboard')
  await waitFor(() => expect(figure('to work on')).toHaveTextContent('2'))
  expect(screen.queryByText('Midterm 2')).not.toBeInTheDocument()

  act(() => announceFresh(readKeys.exams(1), [
    { id: 3, name: 'Midterm 2', date: '2099-05-01', lectureIds: [], status: 'upcoming', plan: null },
  ]))

  expect(await screen.findByText('Midterm 2')).toBeInTheDocument()
})

/* ---- readiness: how ready the student is for each exam ahead ---- */

const plan = { daysLeft: 14, reviewDays: 3, lastNewDay: '2099-04-27', topics: 4, topicsLeft: 1, newToday: 2, reviewsToday: 5 }
const midterm: Exam = { id: 4, name: 'Midterm', date: '2099-05-01', lectureIds: [11, 12], status: 'upcoming', plan }
const final: Exam = { id: 5, name: 'Final', date: '2099-06-01', lectureIds: [11, 12, 13], status: 'upcoming', plan }
const old: Exam = { id: 3, name: 'Quiz 1', date: '2026-01-10', lectureIds: [11], status: 'past', plan: null }

const ready = (over: Partial<Readiness> = {}): Readiness => ({
  examId: 4, percent: 68, topics: 40, secure: 22, shaky: 10, weak: 5, notStarted: 3,
  weakest: [
    { conceptId: 8, name: 'Congestion', lectureId: 12, lecture: 'Lecture 4.pdf', lectureTitle: null, sourcePages: '12', standing: 'WEAK', attempts: 4, correct: 1 },
    { conceptId: 5, name: 'TCP', lectureId: 11, lecture: 'Lecture 3.pdf', lectureTitle: null, sourcePages: '3,4', standing: 'SHAKY', attempts: 3, correct: 2 },
  ],
  mocks: 0, lastMock: null, ...over,
})

const readySection = () => screen.findByRole('region', { name: 'How ready you are for Midterm' })

test('with an exam ahead, the plan says how ready the student is for it, as a figure and as counts in words', async () => {
  vi.mocked(api.exams).mockResolvedValue([midterm])
  vi.mocked(api.readiness).mockResolvedValue([ready()])
  renderInCourse(<DashboardPage />, 'dashboard')
  const section = within(await readySection())
  expect(await section.findByText('68%')).toBeInTheDocument()
  expect(section.getByText('ready')).toBeInTheDocument()
  // the bar is drawn for the eye only; the same four counts are a list anyone can read
  const counts = within(section.getByRole('list', { name: 'How its topics stand' })).getAllByRole('listitem')
  expect(counts.map(li => li.textContent)).toEqual(['22 secure', '10 shaky', '5 weak', '3 not started'])
  expect(document.querySelector('.ready-bar')).toHaveAttribute('aria-hidden', 'true')
  expect(document.querySelectorAll('.ready-bar > span')).toHaveLength(4)
  expect(api.readiness).toHaveBeenCalledWith(1)
})

test('one disclosure says how the figure is worked out', async () => {
  vi.mocked(api.exams).mockResolvedValue([midterm])
  vi.mocked(api.readiness).mockResolvedValue([ready()])
  renderInCourse(<DashboardPage />, 'dashboard')
  const how = await screen.findByText('How this is worked out')
  expect(how.closest('details')).toHaveTextContent(/secure once your last two answers on it were right/)
  expect(screen.getAllByText('How this is worked out')).toHaveLength(1)
})

test('the plan leads into a mock exam for that exam, and says how the last one went', async () => {
  vi.mocked(api.exams).mockResolvedValue([midterm])
  vi.mocked(api.readiness).mockResolvedValue([ready({
    mocks: 2, lastMock: { id: 'a', finishedAt: '2026-11-20T12:00:00Z', correct: 14, total: 20, percent: 70 },
  })])
  renderInCourse(<DashboardPage />, 'dashboard')
  const section = within(await readySection())
  expect(await section.findByText('The last of 2 mock exams: 14 of 20 right (70%) on Fri, Nov 20.')).toBeInTheDocument()
  expect(section.getByRole('link', { name: 'Take a mock exam' })).toHaveAttribute('href', '/courses/1/mock?exam=4')
  // studying is still the one green button
  expect(document.querySelectorAll('.btn:not(.btn--secondary):not(.btn--ghost):not(.btn--danger)')).toHaveLength(1)
})

test('the card beside the plan lists that exam\'s weakest topics, and says whose they are', async () => {
  vi.mocked(api.exams).mockResolvedValue([midterm])
  vi.mocked(api.readiness).mockResolvedValue([ready()])
  renderInCourse(<DashboardPage />, 'dashboard')
  const focus = await section('Work on these next for Midterm')
  const links = within(focus).getAllByRole('link')
  expect(links.map(a => a.textContent)).toEqual(['Congestion', 'TCP'])
  expect(links[0]).toHaveAttribute('href', '/courses/1/bank/8')
  // each with its lecture, by the name the path gives it, and its slides
  expect(within(focus).getByText('Routing and Congestion · slide 12')).toBeInTheDocument()
  expect(within(focus).getByText('TCP and UDP · slides 3, 4')).toBeInTheDocument()
  // and where it stands, in words
  expect(within(focus).getByText('weak · 1 of 4 right')).toBeInTheDocument()
  expect(within(focus).getByText('shaky · 2 of 3 right')).toBeInTheDocument()
  expect(within(focus).getByText('13 more topics to work on for this exam.')).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Work on these next' })).not.toBeInTheDocument()
})

test('an exam with nothing weak or shaky says so in its card', async () => {
  vi.mocked(api.exams).mockResolvedValue([midterm])
  vi.mocked(api.readiness).mockResolvedValue([ready({ secure: 37, shaky: 0, weak: 0, percent: 93, weakest: [] })])
  renderInCourse(<DashboardPage />, 'dashboard')
  const focus = await section('Work on these next for Midterm')
  expect(within(focus).getByText('Nothing weak or shaky: every topic you have started for this exam is secure.')).toBeInTheDocument()
})

test('every other exam ahead says how ready on its own line, and a past exam has no figure', async () => {
  vi.mocked(api.exams).mockResolvedValue([old, midterm, final])
  vi.mocked(api.readiness).mockResolvedValue([ready(), ready({ examId: 5, percent: 41 })])
  renderInCourse(<DashboardPage />, 'dashboard')
  await readySection()
  expect((await screen.findByText('Final')).closest('li')).toHaveTextContent('41% ready')
  expect(screen.getByText('Quiz 1').closest('li')).not.toHaveTextContent(/ready/)
  // the nearest exam's figure is the big one, not a second line
  expect(screen.queryByText('68% ready')).not.toBeInTheDocument()
})

test('with no exam ahead there is no readiness to show, and the card stays course-wide', async () => {
  vi.mocked(api.exams).mockResolvedValue([old])
  renderInCourse(<DashboardPage />, 'dashboard')
  expect(await screen.findByRole('heading', { name: 'Work on these next' })).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Take a mock exam' })).not.toBeInTheDocument()
  expect(document.querySelector('.ready')).not.toBeInTheDocument()
})

test('while readiness loads its place holds a skeleton of the figure, and the rest of the page is already there', async () => {
  vi.mocked(api.exams).mockResolvedValue([midterm])
  vi.mocked(api.readiness).mockReturnValue(new Promise(() => {}))
  renderInCourse(<DashboardPage />, 'dashboard')
  const waiting = await readySection()
  expect(waiting.querySelector('.ready[aria-busy="true"]')).toHaveTextContent('Loading how ready you are…')
  expect(waiting.querySelectorAll('.ready .skeleton')).toHaveLength(3)
  expect(await path()).toBeInTheDocument()
  expect(figure('due today')).toHaveTextContent('7')
  // the card waits too, so it never opens course-wide and then changes
  expect(screen.queryByRole('heading', { name: /^Work on these next/ })).not.toBeInTheDocument()
  expect(document.querySelector('.focus-panel[aria-hidden="true"]')).toBeInTheDocument()
})

test('a readiness that fails costs only its own figure: the plan, the numbers, the card and the path all stand', async () => {
  vi.mocked(api.exams).mockResolvedValue([midterm])
  vi.mocked(api.readiness).mockRejectedValue(new Error(SERVER_PROBLEM))
  renderInCourse(<DashboardPage />, 'dashboard')
  expect(within(await readySection()).getByText(READY_FAILED)).toBeInTheDocument()
  expect(await path()).toBeInTheDocument()
  expect(figure('to work on')).toHaveTextContent('2')
  expect(screen.getByRole('heading', { name: 'Today: 2 new topics and 5 reviews.' })).toBeInTheDocument()
  // the card falls back to the course's own weakest concepts
  const focus = await section('Work on these next')
  expect(within(focus).getAllByRole('link').map(a => a.textContent)).toEqual(['Congestion', 'Routing'])
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Take a mock exam' })).toBeInTheDocument()
})

test('a fresher readiness, such as after a mock exam syncs, repaints the figure without a reload', async () => {
  vi.mocked(api.exams).mockResolvedValue([midterm])
  vi.mocked(api.readiness).mockResolvedValue([ready()])
  renderInCourse(<DashboardPage />, 'dashboard')
  await within(await readySection()).findByText('68%')
  const loads = vi.mocked(api.readiness).mock.calls.length

  act(() => announceFresh(readKeys.readiness(1), [ready({ percent: 72, secure: 24, shaky: 9, weak: 4 })]))

  expect(within(await readySection()).getByText('72%')).toBeInTheDocument()
  expect(screen.getByText('24 secure')).toBeInTheDocument()
  expect(vi.mocked(api.readiness).mock.calls.length).toBe(loads)
})
