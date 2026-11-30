import { useSyncExternalStore } from 'react'
import { getUser } from '../auth'
import { getConnection } from './connection'
import { readKeys } from './keys'
import { outbox } from './outbox'
import { savedKey, userPrefix, type Saved } from './reads'
import { followStore, type Store } from './store'
import { PACK_MAX_AGE_MS, PACK_READ_TIMEOUT_MS } from './timing'
import { failure, readJson, request } from './transport'

/* The pack: everything a course needs to work with no connection, fetched on the quiet while the
   course is open and the server can be reached. Today's study queue, the quiz list and its saved
   run, every question's review, the lectures, the exams with their readiness and earlier mocks,
   and the dashboard. Each answer is saved under its own address, exactly where a page's own read
   of it is saved (offline/reads.ts), so a page offline finds it without knowing a pack exists.
   The overview is not fetched again: the course shell has just read it.

   A pack is fetched again when the course is opened and the last one is over an hour old, was
   made on an earlier day, or was made for a bank with other counts. Packs run one at a time and
   a pack asks for one thing at a time, so a page's own requests are never crowded out. Nothing
   here retries: a pack that fails is tried the next time something sets one off (a course
   opened, the connection back, the outbox emptied).

   The calculations come first; createPacker is the one object that touches the store and the
   network, and everything it touches comes in through `deps`. */

/* what a pack is made for: the course, and the two counts that change when its bank does */
export interface PackCourse {
  id: number
  concepts: number
  questions: number
}

/* what is kept about a finished pack: when it was started, and the bank it was made for */
export interface PackNote {
  savedAt: number
  concepts: number
  questions: number
}

function sameDay(a: number, b: number): boolean {
  const first = new Date(a)
  const second = new Date(b)
  return first.getFullYear() === second.getFullYear() && first.getMonth() === second.getMonth()
    && first.getDate() === second.getDate()
}

/* Whether a course has to be fetched again: never packed, packed for a bank that has since
   gained or lost a concept or a question, older than `maxAgeMs`, or packed on an earlier day,
   whose queue is not today's. */
export function packDue(note: PackNote | undefined, course: PackCourse, now: number, maxAgeMs = PACK_MAX_AGE_MS): boolean {
  if (note === undefined) return true
  if (note.concepts !== course.concepts || note.questions !== course.questions) return true
  return now - note.savedAt > maxAgeMs || !sameDay(note.savedAt, now)
}

/* The addresses a pack fetches, in order. What studying offline cannot do without comes first,
   so a pack cut short has still saved the most useful part. */
export function packReads(courseId: number): string[] {
  return [
    readKeys.studyQueue(courseId),
    readKeys.quiz(courseId),
    readKeys.quizProgress(courseId),
    readKeys.reviews(courseId),
    readKeys.lectures(courseId),
    readKeys.exams(courseId),
    readKeys.readiness(courseId),
    readKeys.dashboard(courseId),
  ]
}

function isExamAhead(value: unknown): value is { id: number } {
  if (typeof value !== 'object' || value === null) return false
  const exam = value as { id?: unknown; status?: unknown }
  return typeof exam.id === 'number' && exam.status !== 'past'
}

/* the earlier mocks of each exam still ahead, which pre-fill a mock exam's setup; `exams` is the
   server's answer as it came, so anything but a list of exams gives none */
export function mockReads(exams: unknown): string[] {
  return Array.isArray(exams) ? exams.filter(isExamAhead).map(exam => readKeys.mocks(exam.id)) : []
}

/* How one call to ensure ended. saved: the course was fetched and noted. fresh: its pack was
   not due. skipped: nobody is signed in, the server cannot be asked, or writes are still waiting
   to reach it. failed: a read or the store failed part-way, and the old note stands. */
export type PackResult = 'saved' | 'fresh' | 'skipped' | 'failed'

export interface PackDeps {
  store: Store
  user: () => string | null
  now: () => number
  /* the JSON at an address, or null for an answer with no content; throws when it cannot be had */
  fetch: (address: string) => Promise<unknown>
  /* whether the server can be asked now */
  online: () => boolean
  /* Writes are still waiting to reach the server, so what it would answer is older than what
     this browser knows: the queue would list topics already answered here. */
  behind: () => boolean
  /* the write waiting under a replace key, if one is */
  waiting: (replaceKey: string) => Promise<unknown>
  /* told a course's note each time it is read or written */
  noted: (courseId: number, note: PackNote | undefined) => void
}

export interface Packer {
  /* Fetches the course if its pack is due, after any pack already running. A call for a course
     that is already waiting or running joins that one. Never rejects. */
  ensure(course: PackCourse): Promise<PackResult>
}

export const packKey = (user: string, courseId: number) => `${userPrefix(user)}pack:${courseId}`

export function createPacker(deps: PackDeps): Packer {
  // the last pack lined up; the next one starts when it has ended
  let last: Promise<unknown> = Promise.resolve()
  const lined = new Map<number, Promise<PackResult>>()

  /* One read, kept. The answer is not kept when the account left while it was out, when a later
     request has already saved a newer copy, or when this browser holds a newer version of the
     very same thing in its outbox (a quiz run just changed). */
  async function keep(owner: string, address: string): Promise<unknown> {
    const sentAt = deps.now()
    const value = await deps.fetch(address)
    if (deps.user() !== owner) throw new Error('the account changed while the course was being saved')
    if (await deps.waiting(address)) return value
    await deps.store.update<Saved<unknown>>(savedKey(owner, address),
      old => (old && old.savedAt > sentAt ? old : { value, savedAt: sentAt }))
    return value
  }

  async function pack(course: PackCourse): Promise<PackResult> {
    const owner = deps.user()
    if (owner === null) return 'skipped'
    try {
      const noteKey = packKey(owner, course.id)
      const note = await deps.store.get<PackNote>(noteKey)
      if (deps.user() !== owner) return 'skipped'
      deps.noted(course.id, note)
      const startedAt = deps.now()
      if (!packDue(note, course, startedAt)) return 'fresh'
      if (!deps.online() || deps.behind()) return 'skipped'
      let exams: unknown
      for (const address of packReads(course.id)) {
        const value = await keep(owner, address)
        if (address === readKeys.exams(course.id)) exams = value
      }
      for (const address of mockReads(exams)) await keep(owner, address)
      const saved: PackNote = { savedAt: startedAt, concepts: course.concepts, questions: course.questions }
      await deps.store.set(noteKey, saved)
      deps.noted(course.id, saved)
      return 'saved'
    } catch (cause) {
      // a read that failed, or a store that is full: what was saved before still stands
      console.debug(`could not save course ${course.id} for offline use`, cause)
      return 'failed'
    }
  }

  return {
    ensure(course) {
      const already = lined.get(course.id)
      if (already) return already
      const turn = last.then(() => pack(course)).finally(() => { lined.delete(course.id) })
      lined.set(course.id, turn)
      last = turn
      return turn
    },
  }
}

/* ---- the cells: which course is open, and what is known about each course's pack ---- */

let open: PackCourse | null = null
const openListeners = new Set<() => void>()

const sameCourse = (a: PackCourse | null, b: PackCourse | null) =>
  a === b || (a !== null && b !== null && a.id === b.id && a.concepts === b.concepts && a.questions === b.questions)

/* The course shell says which course is on screen, and null when it leaves. Nothing is fetched
   from here: whoever keeps saved data in step (offline/sync.ts) listens and decides. */
export function setOpenCourse(course: PackCourse | null): void {
  if (sameCourse(open, course)) return
  open = course
  openListeners.forEach(listener => listener())
}

export function getOpenCourse(): PackCourse | null {
  return open
}

export function onOpenCourse(listener: () => void): () => void {
  openListeners.add(listener)
  return () => openListeners.delete(listener)
}

const notes = new Map<number, PackNote>()
const noteListeners = new Set<() => void>()

function noted(courseId: number, note: PackNote | undefined): void {
  if (notes.get(courseId)?.savedAt === note?.savedAt) return
  if (note === undefined) notes.delete(courseId)
  else notes.set(courseId, note)
  noteListeners.forEach(listener => listener())
}

/* another account, or a test, starts with no course known to be saved */
export function resetPacks(): void {
  if (notes.size === 0) return
  notes.clear()
  noteListeners.forEach(listener => listener())
}

function onNote(listener: () => void): () => void {
  noteListeners.add(listener)
  return () => noteListeners.delete(listener)
}

/* when the course was last saved for offline use, or null when it has not been, or is not known yet */
export function usePackSavedAt(courseId: number): number | null {
  return useSyncExternalStore(onNote, () => notes.get(courseId)?.savedAt ?? null)
}

/* One read of a pack. Its limit is long because the answer can be large, so running into it is
   not news about the server: said quietly, it cannot flip the connection cell to waking and
   back, which would start the same pack again from its first read. */
async function fetchJson(address: string): Promise<unknown> {
  const res = await request(address, {}, PACK_READ_TIMEOUT_MS, { quiet: true })
  // a course with no quiz started answers its saved run with no content
  if (res.status === 204) return null
  if (!res.ok) throw await failure(res, address)
  return readJson<unknown>(res, address)
}

/* the app's packer */
export const packer: Packer = createPacker({
  store: followStore,
  user: getUser,
  now: Date.now,
  fetch: fetchJson,
  online: () => getConnection() === 'online',
  behind: () => outbox.getState().writes > 0,
  waiting: replaceKey => outbox.waiting(replaceKey),
  noted,
})
