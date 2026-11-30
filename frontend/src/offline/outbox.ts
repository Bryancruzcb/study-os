import { useSyncExternalStore } from 'react'
import { getUser } from '../auth'
import { ApiFailure } from '../errors'
import { getConnection } from './connection'
import { userPrefix } from './reads'
import { followStore, type Store } from './store'
import { sendQueued, serverAnswering } from './transport'

/* Writes that wait. A change the server can take twice without harm is put in a queue kept in
   the store, and sent, oldest first, when the server can be reached: a study answer (the server
   knows it by its clientId), a quiz run (a PUT of the whole run), a mock exam result (a PUT by
   id). The queue survives a reload, a closed tab and a server that is asleep.

   A write the server keeps failing on must not hold up every write behind it for ever. After
   PARK_AFTER_SERVER_ERRORS server errors, with the server answering other requests, it is set
   aside: kept in the store, out of the line, and reported with a way to try it again.

   The queue operations below are calculations over plain data. createOutbox wraps them in the
   one object that touches the store, the network and the other tabs. */

export type WriteMethod = 'POST' | 'PUT' | 'DELETE'

export interface QueuedWrite {
  readonly id: string
  /* which registered kind of write this is: 'quiz-progress', 'mock-result', 'study-answer' */
  readonly kind: string
  readonly method: WriteMethod
  readonly path: string
  /* the JSON body, or null for a write that has none */
  readonly body: unknown
  /* a newer write with the same key takes this one's place in the queue; null never replaces */
  readonly replaceKey: string | null
  readonly queuedAt: number
  /* how many times the server itself has answered this write with an error; absent is none */
  readonly failures?: number
  /* set aside after too many of those: kept, and not sent again until the student asks */
  readonly parked?: boolean
}

export type Queue = readonly QueuedWrite[]

/* what the caller of enqueue provides; the outbox adds the id and the time */
export interface NewWrite {
  kind: string
  method: WriteMethod
  path: string
  body?: unknown
  replaceKey?: string
}

/* the queue with `write` at its end, and without any older write it replaces */
export function enqueued(queue: Queue, write: QueuedWrite): Queue {
  const kept = write.replaceKey === null ? queue : queue.filter(old => old.replaceKey !== write.replaceKey)
  return [...kept, write]
}

export function without(queue: Queue, id: string): Queue {
  return queue.filter(write => write.id !== id)
}

/* the write waiting under a replace key, which is the newest one by construction */
export function waitingFor(queue: Queue, replaceKey: string): QueuedWrite | undefined {
  return queue.find(write => write.replaceKey === replaceKey)
}

/* how many server errors a write gets before it is set aside */
export const PARK_AFTER_SERVER_ERRORS = 3

/* the writes still in line to be sent, oldest first: everything not set aside */
export function waiting(queue: Queue): Queue {
  return queue.filter(write => !write.parked)
}

export function parked(queue: Queue): Queue {
  return queue.filter(write => write.parked === true)
}

/* the queue with one more server error counted on a write */
export function failedOnce(queue: Queue, id: string): Queue {
  return queue.map(write => (write.id === id ? { ...write, failures: (write.failures ?? 0) + 1 } : write))
}

/* the queue with a write set aside, where it was */
export function parkedIn(queue: Queue, id: string): Queue {
  return queue.map(write => (write.id === id ? { ...write, parked: true } : write))
}

/* Every write set aside back in line, at its old place. Each is one server error from being set
   aside again, so a write the server still cannot take holds the line for one try, not three. */
export function unparked(queue: Queue): Queue {
  return queue.map(write => (write.parked ? { ...write, parked: false, failures: PARK_AFTER_SERVER_ERRORS - 1 } : write))
}

/* how many writes of each kind the queue holds */
export function byKind(queue: Queue): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const write of queue) counts[write.kind] = (counts[write.kind] ?? 0) + 1
  return counts
}

/* What a response means for the write that got it. sent: done, take it off the queue. refused:
   the server will never take it (a 4xx), so drop it and say so. signed-out: a 401, the queue
   waits for the next sign-in. later: the server is not there to take it now (the host's 502, 503
   or 504, a timeout it reported, too many requests), so it stays and is tried again. failed: the
   server itself answered with an error. It stays and is tried again too, and the error is
   counted, because a write that gets one every time is a write the server cannot take. */
export type Replay = 'sent' | 'refused' | 'signed-out' | 'later' | 'failed'

export function replayOutcome(status: number): Replay {
  if (status >= 200 && status < 300) return 'sent'
  if (status === 401) return 'signed-out'
  if (status === 408 || status === 425 || status === 429) return 'later'
  if (status >= 400 && status < 500) return 'refused'
  if (status === 502 || status === 503 || status === 504) return 'later'
  return 'failed'
}

/* how a send ended: no answer at all, or the status with the parsed body and, for a refusal,
   the sentence to show */
export type SendResult =
  | { type: 'unreachable' }
  | { type: 'answered'; status: number; body: unknown; sentence: string | null }

/* What a kind of write tells the outbox about itself. Registered once, when the module that
   defines the write loads, so a write queued before a reload still finds its hooks after it. */
export interface WriteKind {
  /* what the write is, for the sentence shown when the server refuses one: "an answer" */
  what: string
  /* how many of the student's answers this write carries, for "3 answers waiting to sync"; 1 when left out */
  answers?: (write: QueuedWrite) => number
  /* the server took it; `body` is its JSON answer, or null when it sent none */
  onSent?: (write: QueuedWrite, body: unknown) => void
  /* the server refused it and it was dropped; `sentence` is why */
  onDropped?: (write: QueuedWrite, sentence: string) => void
  /* the server kept failing on it and it was set aside; it is still kept, and may yet be sent */
  onParked?: (write: QueuedWrite) => void
}

/* a write set aside, as the banner and the page that made it read it */
export interface ParkedWrite {
  id: string
  /* what it is, in the words of its kind: "an answer" */
  what: string
  /* how many of the student's answers it carries */
  answers: number
  replaceKey: string | null
}

/* what the banner reads */
export interface OutboxState {
  /* writes waiting to be sent; one set aside is not among them */
  writes: number
  /* answers those writes carry */
  answers: number
  /* how many of the writes are of each kind; a kind with none waiting is absent */
  kinds: Readonly<Record<string, number>>
  /* writes the server kept failing on, kept on this device until they are tried again */
  parked: readonly ParkedWrite[]
  /* the last try to send stopped with writes still waiting */
  stalled: boolean
  /* sentences for writes the server refused, oldest first, until dismissed */
  dropped: readonly string[]
}

export interface OutboxDeps {
  store: Store
  user: () => string | null
  send: (write: QueuedWrite) => Promise<SendResult>
  now: () => number
  newId: () => string
  /* runs `work` while no other tab is draining; left out, only this tab is guarded */
  exclusive?: (work: () => Promise<void>) => Promise<void>
  /* Whether the server is answering other requests properly right now, asked when a write has
     had its fill of server errors. During an outage it is not, and nothing is set aside. Left
     out, the server is taken to be answering. */
  answering?: () => Promise<boolean>
  /* the other tabs of this browser, which share the queue; left out, there are none */
  tabs?: Tabs
  /* whether a new write is worth sending straight away; left out, it always is. While the server
     cannot be reached the write only waits, and whoever watches the connection calls drain */
  reachable?: () => boolean
}

/* What one tab tells the others when a write leaves the line, since any tab may be the one that
   sends it: the page that queued a write hears how it ended whichever tab that was. */
export type TabMessage =
  | { type: 'sent'; user: string; write: QueuedWrite; body: unknown }
  | { type: 'dropped'; user: string; write: QueuedWrite; sentence: string }
  | { type: 'parked'; user: string; write: QueuedWrite }
  /* the queue changed in a way that names no write: set-aside writes were put back in line */
  | { type: 'changed'; user: string }

export interface Tabs {
  post(message: TabMessage): void
  /* a message another tab posted; never one of this tab's own */
  listen(listener: (message: TabMessage) => void): void
}

const MESSAGE_TYPES: ReadonlySet<string> = new Set(['sent', 'dropped', 'parked', 'changed'])

/* another tab may be running another build, so what arrives is checked before it is trusted */
function isTabMessage(message: unknown): message is TabMessage {
  if (typeof message !== 'object' || message === null) return false
  const { type, user, write } = message as { type?: unknown; user?: unknown; write?: unknown }
  if (typeof type !== 'string' || !MESSAGE_TYPES.has(type) || typeof user !== 'string') return false
  return type === 'changed' || (typeof write === 'object' && write !== null && typeof (write as QueuedWrite).kind === 'string')
}

export interface Outbox {
  register(kind: string, hooks: WriteKind): void
  /* resolves once the write is in the store; sending then starts by itself when the server can be reached */
  enqueue(write: NewWrite): Promise<void>
  /* sends what is waiting, oldest first, until the queue is empty or a send has to stop.
     A call while one is running joins it. */
  drain(): Promise<void>
  /* the write kept under a replace key, if one is: waiting or set aside, it is this browser's
     newest copy of what it replaces */
  waiting(replaceKey: string): Promise<QueuedWrite | undefined>
  /* every write of one kind that is still waiting to be sent, oldest first, read from the store */
  queued(kind: string): Promise<readonly QueuedWrite[]>
  /* puts every write set aside back in line and sends: each is then sent, dropped with the
     server's refusal, or set aside again after one more server error */
  retryParked(): Promise<void>
  /* read the signed-in account's queue again: after a sign-in, a sign-out, or at start */
  reload(): Promise<void>
  getState(): OutboxState
  subscribe(listener: () => void): () => void
  dismissDropped(): void
}

const outboxKey = (user: string) => `${userPrefix(user)}outbox`

const EMPTY: OutboxState = { writes: 0, answers: 0, kinds: {}, parked: [], stalled: false, dropped: [] }

export function createOutbox(deps: OutboxDeps): Outbox {
  const kinds = new Map<string, WriteKind>()
  const listeners = new Set<() => void>()
  let state = EMPTY
  let running: Promise<void> | null = null
  // a write arrived, or a drain was asked for, while one was running: go round again
  let again = false

  function publish(next: Partial<OutboxState>) {
    state = { ...state, ...next }
    listeners.forEach(listener => listener())
  }

  const answersIn = (write: QueuedWrite) => kinds.get(write.kind)?.answers?.(write) ?? 1
  const whatIs = (write: QueuedWrite) => kinds.get(write.kind)?.what ?? 'a saved change'

  function counted(queue: Queue): Pick<OutboxState, 'writes' | 'answers' | 'kinds' | 'parked'> {
    const line = waiting(queue)
    return {
      writes: line.length,
      answers: line.reduce((sum, write) => sum + answersIn(write), 0),
      kinds: byKind(line),
      parked: parked(queue).map(write => ({ id: write.id, what: whatIs(write), answers: answersIn(write), replaceKey: write.replaceKey })),
    }
  }

  const droppedLine = (write: QueuedWrite, sentence: string) => `Study OS could not sync ${whatIs(write)}. ${sentence}`

  const stored = (user: string) => deps.store.get<Queue>(outboxKey(user)).then(queue => queue ?? [])
  const answering = deps.answering ?? (() => Promise.resolve(true))

  /* one pass over the queue. The head is read again every time round, and taken off by its id
     once the server has answered, so a write queued or replaced mid-send is never lost. */
  async function pass(): Promise<void> {
    for (;;) {
      const owner = deps.user()
      if (owner === null) return
      const queue = await stored(owner)
      const head = waiting(queue)[0]
      if (head === undefined) {
        publish({ ...counted(queue), stalled: false })
        return
      }
      const result = await deps.send(head)
      // the account left while the write was out: its queue is no longer this page's to change
      if (deps.user() !== owner) return
      const outcome = result.type === 'unreachable' ? 'later' : replayOutcome(result.status)
      if (outcome === 'later' || outcome === 'signed-out') {
        publish({ ...counted(queue), stalled: true })
        return
      }
      const hooks = kinds.get(head.kind)
      if (outcome === 'failed') {
        const failed = await deps.store.update<Queue>(outboxKey(owner), old => failedOnce(old ?? [], head.id))
        // Too many errors on one write say the write is at fault only while the server is taking
        // everything else. When it is failing on every request, this is an outage, and it waits.
        const fill = (head.failures ?? 0) + 1 >= PARK_AFTER_SERVER_ERRORS
        if (!fill || !(await answering())) {
          publish({ ...counted(failed), stalled: true })
          return
        }
        if (deps.user() !== owner) return
        const aside = await deps.store.update<Queue>(outboxKey(owner), old => parkedIn(old ?? [], head.id))
        publish({ ...counted(aside), stalled: false })
        hooks?.onParked?.(head)
        deps.tabs?.post({ type: 'parked', user: owner, write: head })
        continue
      }
      const rest = await deps.store.update<Queue>(outboxKey(owner), old => without(old ?? [], head.id))
      if (outcome === 'sent') {
        const body = result.type === 'answered' ? result.body : null
        publish({ ...counted(rest), stalled: false })
        hooks?.onSent?.(head, body)
        deps.tabs?.post({ type: 'sent', user: owner, write: head, body })
      } else {
        const sentence = result.type === 'answered' && result.sentence ? result.sentence : 'The server turned it down.'
        publish({ ...counted(rest), dropped: [...state.dropped, droppedLine(head, sentence)] })
        hooks?.onDropped?.(head, sentence)
        deps.tabs?.post({ type: 'dropped', user: owner, write: head, sentence })
      }
    }
  }

  /* Another tab took a write off the line. This tab's counts are read again, and the write's
     kind hears what happened exactly as if this tab had sent it, so a page waiting here on a
     write that was sent there is told. */
  async function heard(message: unknown): Promise<void> {
    const owner = deps.user()
    if (owner === null || !isTabMessage(message) || message.user !== owner) return
    const queue = await stored(owner).catch(() => null)
    if (queue === null || deps.user() !== owner) return
    if (message.type === 'changed') {
      publish(counted(queue))
      return
    }
    const hooks = kinds.get(message.write.kind)
    if (message.type === 'sent') {
      publish(counted(queue))
      hooks?.onSent?.(message.write, message.body)
    } else if (message.type === 'dropped') {
      publish({ ...counted(queue), dropped: [...state.dropped, droppedLine(message.write, message.sentence)] })
      hooks?.onDropped?.(message.write, message.sentence)
    } else {
      publish(counted(queue))
      hooks?.onParked?.(message.write)
    }
  }

  deps.tabs?.listen(message => { void heard(message) })

  const exclusive = deps.exclusive ?? (work => work())

  function drain(): Promise<void> {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      do {
        again = false
        await exclusive(pass)
      } while (again)
    })().finally(() => { running = null })
    return running
  }

  return {
    register(kind, hooks) {
      kinds.set(kind, hooks)
    },
    async enqueue(write) {
      const owner = deps.user()
      if (owner === null) throw new ApiFailure('signed-out', 'Your sign-in ended. Sign in again.')
      const queued: QueuedWrite = {
        id: deps.newId(),
        kind: write.kind,
        method: write.method,
        path: write.path,
        body: write.body ?? null,
        replaceKey: write.replaceKey ?? null,
        queuedAt: deps.now(),
      }
      const queue = await deps.store.update<Queue>(outboxKey(owner), old => enqueued(old ?? [], queued))
      publish(counted(queue))
      // not awaited: the caller's change is safe once it is stored, whenever it is sent
      if (deps.reachable?.() ?? true) void drain()
    },
    drain,
    async waiting(replaceKey) {
      const owner = deps.user()
      return owner === null ? undefined : waitingFor(await stored(owner), replaceKey)
    },
    async queued(kind) {
      const owner = deps.user()
      return owner === null ? [] : waiting(await stored(owner)).filter(write => write.kind === kind)
    },
    async retryParked() {
      const owner = deps.user()
      if (owner === null) return
      const queue = await deps.store.update<Queue>(outboxKey(owner), old => unparked(old ?? []))
      publish(counted(queue))
      deps.tabs?.post({ type: 'changed', user: owner })
      await drain()
    },
    async reload() {
      const owner = deps.user()
      const queue = owner === null ? [] : await stored(owner)
      if (deps.user() === owner) publish({ ...counted(queue), stalled: false, dropped: [] })
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dismissDropped() {
      publish({ dropped: [] })
    },
  }
}

/* One drain across every tab of this browser where the browser can arrange it (Web Locks), so
   two tabs never send the same queue at once and land an older quiz run on top of a newer one. */
function acrossTabs(work: () => Promise<void>): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.locks) return work()
  return navigator.locks.request('studyos-outbox', work)
}

/* The other tabs of this browser, over a BroadcastChannel where there is one. A tab never hears
   its own messages, and the channel lives as long as the page does. */
export function browserTabs(name: string): Tabs | undefined {
  if (typeof BroadcastChannel === 'undefined') return undefined
  let channel: BroadcastChannel
  try {
    channel = new BroadcastChannel(name)
  } catch {
    return undefined
  }
  return {
    post(message) {
      try {
        channel.postMessage(message)
      } catch (cause) {
        // a body that cannot be copied, or a closed channel: the other tabs find out on their next pass
        console.debug('could not tell the other tabs about a write', cause)
      }
    },
    listen(listener) {
      channel.addEventListener('message', event => listener(event.data as TabMessage))
    },
  }
}

/* the app's outbox */
export const outbox: Outbox = createOutbox({
  store: followStore,
  user: getUser,
  send: sendQueued,
  now: Date.now,
  newId: () => crypto.randomUUID(),
  exclusive: acrossTabs,
  reachable: () => getConnection() === 'online',
  answering: serverAnswering,
  tabs: browserTabs('studyos-outbox'),
})

export function useOutbox(): OutboxState {
  return useSyncExternalStore(outbox.subscribe, outbox.getState)
}
