import { beforeEach, vi } from 'vitest'
import { readKeys } from './keys'
import { createPacker, mockReads, packDue, packKey, packReads, type PackCourse, type PackDeps, type PackNote } from './pack'
import { savedKey, type Saved } from './reads'
import { memoryStore, type Store } from './store'
import { PACK_MAX_AGE_MS } from './timing'

const course: PackCourse = { id: 1, concepts: 39, questions: 139 }
// noon on a Saturday, local time, so an hour either way stays inside the day
const NOON = new Date(2026, 10, 21, 12, 0, 0).getTime()
const note = (over: Partial<PackNote> = {}): PackNote => ({ savedAt: NOON, concepts: 39, questions: 139, ...over })

describe('when a course has to be fetched again', () => {
  test('a course that was never saved is due', () => {
    expect(packDue(undefined, course, NOON)).toBe(true)
  })

  test('a pack is good for an hour, to the millisecond', () => {
    expect(packDue(note(), course, NOON)).toBe(false)
    expect(packDue(note(), course, NOON + PACK_MAX_AGE_MS)).toBe(false)
    expect(packDue(note(), course, NOON + PACK_MAX_AGE_MS + 1)).toBe(true)
  })

  test('a bank that gained or lost a concept or a question is due at once', () => {
    expect(packDue(note(), { ...course, questions: 140 }, NOON + 1)).toBe(true)
    expect(packDue(note(), { ...course, questions: 138 }, NOON + 1)).toBe(true)
    expect(packDue(note(), { ...course, concepts: 40 }, NOON + 1)).toBe(true)
  })

  test('a pack made before midnight is due after it, because its queue was that day\'s', () => {
    const late = new Date(2026, 10, 21, 23, 50, 0).getTime()
    const early = new Date(2026, 10, 22, 0, 5, 0).getTime()
    expect(packDue(note({ savedAt: late }), course, early)).toBe(true)
    expect(packDue(note({ savedAt: late }), course, late + 60_000)).toBe(false)
  })
})

describe('what a pack fetches', () => {
  test('everything the design lists for one course, each once, the queue and the answers first', () => {
    const reads = packReads(7)
    expect(new Set(reads).size).toBe(reads.length)
    expect(reads.slice(0, 4)).toEqual([
      '/api/study/queue?courseId=7', '/api/courses/7/quiz', '/api/courses/7/quiz/progress', '/api/courses/7/reviews',
    ])
    expect([...reads].sort()).toEqual([
      readKeys.dashboard(7), readKeys.exams(7), readKeys.lectures(7), readKeys.quiz(7), readKeys.quizProgress(7),
      readKeys.readiness(7), readKeys.reviews(7), readKeys.studyQueue(7),
    ].sort())
  })

  test('the earlier mocks of each exam still ahead, and none for one that has passed', () => {
    const exams = [{ id: 3, status: 'upcoming' }, { id: 4, status: 'past' }, { id: 5, status: 'today' }]
    expect(mockReads(exams)).toEqual(['/api/exams/3/mocks', '/api/exams/5/mocks'])
  })

  test.each([[null], [undefined], ['nope'], [{ id: 3 }], [[null, 'x', { status: 'upcoming' }]]])(
    'an answer that is not a list of exams (%j) gives none', exams => {
      expect(mockReads(exams)).toEqual([])
    })
})

describe('the packer', () => {
  let store: Store
  let user: string | null
  let now: number
  let online: boolean
  let behind: boolean
  let waitingKeys: Set<string>
  let answers: Record<string, unknown>
  let asked: string[]
  let noted: Array<[number, PackNote | undefined]>
  let deps: PackDeps

  const exams = [{ id: 3, status: 'upcoming' }, { id: 4, status: 'past' }]

  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => undefined)
    store = memoryStore()
    user = 'bryan'
    now = NOON
    online = true
    behind = false
    waitingKeys = new Set()
    asked = []
    noted = []
    answers = { [readKeys.exams(1)]: exams, [readKeys.quizProgress(1)]: null }
    deps = {
      store,
      user: () => user,
      now: () => now,
      fetch: async address => {
        asked.push(address)
        now += 10
        return address in answers ? answers[address] : { from: address }
      },
      online: () => online,
      behind: () => behind,
      waiting: async key => (waitingKeys.has(key) ? { id: 'w' } : undefined),
      noted: (courseId, kept) => { noted.push([courseId, kept]) },
    }
  })

  const copy = (address: string) => store.get<Saved<unknown>>(savedKey('bryan', address))

  test('fetches every read of the course, then the mocks of its exams ahead, and saves each under its address', async () => {
    await expect(createPacker(deps).ensure(course)).resolves.toBe('saved')

    expect(asked).toEqual([...packReads(1), '/api/exams/3/mocks'])
    for (const address of asked) expect(await copy(address)).toBeDefined()
    expect((await copy(readKeys.reviews(1)))?.value).toEqual({ from: readKeys.reviews(1) })
    // a saved run that is none is saved as none, not left out
    expect(await copy(readKeys.quizProgress(1))).toMatchObject({ value: null })
  })

  test('notes when the pack started and the bank it was made for, and tells whoever listens', async () => {
    await createPacker(deps).ensure(course)

    expect(await store.get(packKey('bryan', 1))).toEqual({ savedAt: NOON, concepts: 39, questions: 139 })
    // first the note as it was found (none), then the one just made
    expect(noted).toEqual([[1, undefined], [1, { savedAt: NOON, concepts: 39, questions: 139 }]])
  })

  test('a pack that is not due fetches nothing, and still says when the course was saved', async () => {
    await store.set(packKey('bryan', 1), note())
    now = NOON + 60_000

    await expect(createPacker(deps).ensure(course)).resolves.toBe('fresh')

    expect(asked).toEqual([])
    expect(noted).toEqual([[1, note()]])
  })

  test('it waits for the connection: offline nothing is fetched, and the note it had still shows', async () => {
    await store.set(packKey('bryan', 1), note({ savedAt: NOON - 2 * PACK_MAX_AGE_MS }))
    online = false

    await expect(createPacker(deps).ensure(course)).resolves.toBe('skipped')

    expect(asked).toEqual([])
    expect(noted).toHaveLength(1)
  })

  test('while writes are still waiting to sync, the server is not asked: it would list topics already answered here', async () => {
    behind = true
    await expect(createPacker(deps).ensure(course)).resolves.toBe('skipped')
    expect(asked).toEqual([])
  })

  test('nobody signed in means nothing to save for', async () => {
    user = null
    await expect(createPacker(deps).ensure(course)).resolves.toBe('skipped')
    expect(asked).toEqual([])
    expect(await store.keys()).toEqual([])
  })

  test('one pack at a time, and one read at a time inside it', async () => {
    let inFlight = 0
    let most = 0
    deps.fetch = async address => {
      asked.push(address)
      inFlight += 1
      most = Math.max(most, inFlight)
      await Promise.resolve()
      inFlight -= 1
      return address in answers ? answers[address] : {}
    }
    const packer = createPacker(deps)

    const both = await Promise.all([packer.ensure(course), packer.ensure({ id: 2, concepts: 1, questions: 1 })])

    expect(both).toEqual(['saved', 'saved'])
    expect(most).toBe(1)
    // the first course is finished before the second is begun
    const firstOfSecond = asked.indexOf(readKeys.studyQueue(2))
    expect(asked.slice(0, firstOfSecond).every(address => !address.includes('/2/') && !address.endsWith('courseId=2'))).toBe(true)
    expect(asked.slice(firstOfSecond).every(address => !address.includes('/courses/1/'))).toBe(true)
  })

  test('a second call for a course that is already being saved joins the first', async () => {
    const packer = createPacker(deps)
    const first = packer.ensure(course)
    const second = packer.ensure(course)

    expect(second).toBe(first)
    await first
    expect(asked.filter(address => address === readKeys.reviews(1))).toHaveLength(1)
  })

  test('a read that fails stops the pack: no note is made, what was fetched stays, and the next call starts over', async () => {
    const working = deps.fetch
    deps.fetch = async address => {
      if (address === readKeys.reviews(1)) throw new Error('held too long')
      return working(address)
    }
    const packer = createPacker(deps)

    await expect(packer.ensure(course)).resolves.toBe('failed')

    expect(await store.get(packKey('bryan', 1))).toBeUndefined()
    expect(await copy(readKeys.studyQueue(1))).toBeDefined()
    expect(asked).not.toContain(readKeys.lectures(1))

    deps.fetch = working
    asked.length = 0
    await expect(packer.ensure(course)).resolves.toBe('saved')
    expect(asked[0]).toBe(readKeys.studyQueue(1))
  })

  test('a store that cannot hold a large answer fails the pack without throwing, and leaves the old note', async () => {
    await store.set(packKey('bryan', 1), note({ questions: 100 }))
    const huge = Array.from({ length: 5000 }, (_, id) => ({ id, explanation: 'x'.repeat(200) }))
    answers[readKeys.reviews(1)] = huge
    const full: Store = {
      ...store,
      update: (key, change) => (key.endsWith('/reviews')
        ? Promise.reject(new DOMException('The quota has been exceeded.', 'QuotaExceededError'))
        : store.update(key, change)),
    }

    await expect(createPacker({ ...deps, store: full }).ensure(course)).resolves.toBe('failed')

    expect(await store.get(packKey('bryan', 1))).toEqual(note({ questions: 100 }))
  })

  test('a large reviews answer is saved whole', async () => {
    const huge = Array.from({ length: 5000 }, (_, id) => ({ id, explanation: 'x'.repeat(200) }))
    answers[readKeys.reviews(1)] = huge

    await expect(createPacker(deps).ensure(course)).resolves.toBe('saved')

    expect((await copy(readKeys.reviews(1)))?.value).toHaveLength(5000)
  })

  test('an answer does not replace a copy that was saved after the request left', async () => {
    const queueKey = savedKey('bryan', readKeys.studyQueue(1))
    const working = deps.fetch
    deps.fetch = async address => {
      const value = await working(address)
      // while the queue was on its way, the page let an answered topic go from its copy
      if (address === readKeys.studyQueue(1)) await store.set(queueKey, { value: 'the page\'s newer copy', savedAt: now + 1 })
      return value
    }

    await createPacker(deps).ensure(course)

    expect((await store.get<Saved<unknown>>(queueKey))?.value).toBe('the page\'s newer copy')
  })

  test('a quiz run waiting in the outbox is newer than the server\'s, so the server\'s is not kept', async () => {
    const runKey = savedKey('bryan', readKeys.quizProgress(1))
    await store.set(runKey, { value: 'the run on this device', savedAt: 1 })
    waitingKeys.add(readKeys.quizProgress(1))
    answers[readKeys.quizProgress(1)] = 'the server\'s older run'

    await expect(createPacker(deps).ensure(course)).resolves.toBe('saved')

    expect((await store.get<Saved<unknown>>(runKey))?.value).toBe('the run on this device')
  })

  test('an account that leaves part-way gets nothing more saved and no note', async () => {
    const working = deps.fetch
    deps.fetch = async address => {
      if (address === readKeys.reviews(1)) user = null
      return working(address)
    }

    await expect(createPacker(deps).ensure(course)).resolves.toBe('failed')

    expect(await store.get(packKey('bryan', 1))).toBeUndefined()
    expect(await copy(readKeys.reviews(1))).toBeUndefined()
  })
})
