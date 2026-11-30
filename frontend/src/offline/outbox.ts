import { useSyncExternalStore } from 'react'
import { getUser } from '../auth'
import { ApiFailure } from '../errors'
import { getConnection } from './connection'
import { userPrefix } from './reads'
import { followStore, type Store } from './store'
import { sendQueued } from './transport'

/* Writes that wait. A change the server can take twice without harm is put in a queue kept in
   the store, and sent, oldest first, when the server can be reached: a study answer (the server
   knows it by its clientId), a quiz run (a PUT of the whole run), a mock exam result (a PUT by
   id). The queue survives a reload, a closed tab and a server that is asleep.

   The queue operations below are calculations over plain data. createOutbox wraps them in the
   one object that touches the store and the network. */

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

/* how many writes of each kind the queue holds */
export function byKind(queue: Queue): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const write of queue) counts[write.kind] = (counts[write.kind] ?? 0) + 1
  return counts
}

/* What a response means for the write that got it. sent: done, take it off the queue. refused:
   the server will never take it (a 4xx), so drop it and say so. signed-out: a 401, the queue
   waits for the next sign-in. later: the server could not take it now (a 5xx, a timeout it
   reported, too many requests), so it stays and is tried again. */
export type Replay = 'sent' | 'refused' | 'signed-out' | 'later'

export function replayOutcome(status: number): Replay {
  if (status >= 200 && status < 300) return 'sent'
  if (status === 401) return 'signed-out'
  if (status === 408 || status === 425 || status === 429) return 'later'
  if (status >= 400 && status < 500) return 'refused'
  return 'later'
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
}

/* what the banner reads */
export interface OutboxState {
  /* writes in the queue */
  writes: number
  /* answers those writes carry */
  answers: number
  /* how many of the writes are of each kind; a kind with none waiting is absent */
  kinds: Readonly<Record<string, number>>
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
  /* whether a new write is worth sending straight away; left out, it always is. While the server
     cannot be reached the write only waits, and whoever watches the connection calls drain */
  reachable?: () => boolean
}

export interface Outbox {
  register(kind: string, hooks: WriteKind): void
  /* resolves once the write is in the store; sending then starts by itself when the server can be reached */
  enqueue(write: NewWrite): Promise<void>
  /* sends what is waiting, oldest first, until the queue is empty or a send has to stop.
     A call while one is running joins it. */
  drain(): Promise<void>
  /* the write waiting under a replace key, if one is */
  waiting(replaceKey: string): Promise<QueuedWrite | undefined>
  /* every write of one kind that is still waiting, oldest first, read from the store */
  queued(kind: string): Promise<readonly QueuedWrite[]>
  /* read the signed-in account's queue again: after a sign-in, a sign-out, or at start */
  reload(): Promise<void>
  getState(): OutboxState
  subscribe(listener: () => void): () => void
  dismissDropped(): void
}

const outboxKey = (user: string) => `${userPrefix(user)}outbox`

const EMPTY: OutboxState = { writes: 0, answers: 0, kinds: {}, stalled: false, dropped: [] }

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

  function counted(queue: Queue): Pick<OutboxState, 'writes' | 'answers' | 'kinds'> {
    const answers = queue.reduce((sum, write) => sum + (kinds.get(write.kind)?.answers?.(write) ?? 1), 0)
    return { writes: queue.length, answers, kinds: byKind(queue) }
  }

  const stored = (user: string) => deps.store.get<Queue>(outboxKey(user)).then(queue => queue ?? [])

  /* one pass over the queue. The head is read again every time round, and taken off by its id
     once the server has answered, so a write queued or replaced mid-send is never lost. */
  async function pass(): Promise<void> {
    for (;;) {
      const owner = deps.user()
      if (owner === null) return
      const queue = await stored(owner)
      const head = queue[0]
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
      const rest = await deps.store.update<Queue>(outboxKey(owner), old => without(old ?? [], head.id))
      const hooks = kinds.get(head.kind)
      if (outcome === 'sent') {
        publish({ ...counted(rest), stalled: false })
        hooks?.onSent?.(head, result.type === 'answered' ? result.body : null)
      } else {
        const sentence = result.type === 'answered' && result.sentence ? result.sentence : 'The server turned it down.'
        publish({ ...counted(rest), dropped: [...state.dropped, `Study OS could not sync ${hooks?.what ?? 'a saved change'}. ${sentence}`] })
        hooks?.onDropped?.(head, sentence)
      }
    }
  }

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
      return owner === null ? [] : (await stored(owner)).filter(write => write.kind === kind)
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

/* the app's outbox */
export const outbox: Outbox = createOutbox({
  store: followStore,
  user: getUser,
  send: sendQueued,
  now: Date.now,
  newId: () => crypto.randomUUID(),
  exclusive: acrossTabs,
  reachable: () => getConnection() === 'online',
})

export function useOutbox(): OutboxState {
  return useSyncExternalStore(outbox.subscribe, outbox.getState)
}
