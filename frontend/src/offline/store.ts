/* Where saved data lives: IndexedDB in the browser, a map in tests and wherever IndexedDB is
   missing or blocked (a private window). Everything the offline layer keeps goes through this one
   interface, so nothing else knows which of the two it is talking to. */

export interface Store {
  /* undefined when nothing is saved under the key; a saved null comes back as null */
  get<T>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  /* read, change and write as one step, so two writers (two tabs, a drain and a new answer)
     cannot lose each other's change. `change` must be a calculation: it may run more than once */
  update<T>(key: string, change: (old: T | undefined) => T): Promise<T>
  delete(key: string): Promise<void>
  /* every key that starts with the prefix; all of them with no prefix */
  keys(prefix?: string): Promise<string[]>
}

/* A copy goes in and a copy comes out, as IndexedDB's structured clone does, so a caller that
   changes what it was handed never changes what is saved. */
export function memoryStore(): Store {
  const kept = new Map<string, unknown>()
  return {
    async get<T>(key: string) {
      return kept.has(key) ? structuredClone(kept.get(key)) as T : undefined
    },
    async set(key, value) {
      kept.set(key, structuredClone(value))
    },
    async update<T>(key: string, change: (old: T | undefined) => T) {
      const old = kept.has(key) ? structuredClone(kept.get(key)) as T : undefined
      const next = change(old)
      kept.set(key, structuredClone(next))
      return next
    },
    async delete(key) {
      kept.delete(key)
    },
    async keys(prefix = '') {
      return [...kept.keys()].filter(key => key.startsWith(prefix))
    },
  }
}

const DATABASE = 'studyos'
const TABLE = 'kept'

function open(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => { request.result.createObjectStore(TABLE) }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB would not open'))
    request.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'))
  })
}

/* one transaction: `work` queues its requests on the table and returns how to read the result
   once the transaction has committed */
function transact<T>(db: IDBDatabase, mode: IDBTransactionMode, work: (table: IDBObjectStore) => () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(TABLE, mode)
    let result: () => T
    try {
      result = work(transaction.objectStore(TABLE))
    } catch (e) {
      transaction.abort()
      reject(e)
      return
    }
    transaction.oncomplete = () => resolve(result())
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'))
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction was aborted'))
  })
}

function indexedDbStore(name = DATABASE): Store {
  let opened: Promise<IDBDatabase> | null = null
  const db = () => (opened ??= open(name))
  return {
    async get<T>(key: string) {
      return transact(await db(), 'readonly', table => {
        const request = table.get(key)
        return () => request.result as T | undefined
      })
    },
    async set(key, value) {
      await transact(await db(), 'readwrite', table => {
        table.put(value, key)
        return () => undefined
      })
    },
    async update<T>(key: string, change: (old: T | undefined) => T) {
      return transact(await db(), 'readwrite', table => {
        let next: T
        const request = table.get(key)
        // the put rides in the same transaction as the get, which is what makes the step atomic
        request.onsuccess = () => {
          next = change(request.result as T | undefined)
          table.put(next, key)
        }
        return () => next
      })
    },
    async delete(key) {
      await transact(await db(), 'readwrite', table => {
        table.delete(key)
        return () => undefined
      })
    },
    async keys(prefix = '') {
      return transact(await db(), 'readonly', table => {
        // every string from the prefix up to the prefix followed by the highest code unit
        const request = table.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}￿`))
        return () => request.result.map(String)
      })
    },
  }
}

/* IndexedDB when it opens, and the map for the rest of the visit when it does not: saved data is
   then lost on reload, but nothing on the page fails because of it. */
function browserStore(): Store {
  const fallback = memoryStore()
  const disk = indexedDbStore()
  let working: Promise<Store> | null = null
  const pick = () => (working ??= disk.keys('￿').then(() => disk, cause => {
    console.debug('IndexedDB is not available, so saved data lasts this visit only', cause)
    return fallback
  }))
  return {
    get: async key => (await pick()).get(key),
    set: async (key, value) => (await pick()).set(key, value),
    update: async (key, change) => (await pick()).update(key, change),
    delete: async key => (await pick()).delete(key),
    keys: async prefix => (await pick()).keys(prefix),
  }
}

let active: Store | null = null

/* the one store the app uses, chosen the first time something asks */
export function getStore(): Store {
  return (active ??= typeof indexedDB === 'undefined' ? memoryStore() : browserStore())
}

/* The store as a long-lived object sees it: looked up on each use, so an object made when its
   module loads (the outbox, the packer) follows a test that swaps the store. */
export const followStore: Store = {
  get: key => getStore().get(key),
  set: (key, value) => getStore().set(key, value),
  update: (key, change) => getStore().update(key, change),
  delete: key => getStore().delete(key),
  keys: prefix => getStore().keys(prefix),
}

/* a test starts each case on an empty store of its own */
export function setStore(store: Store): void {
  active = store
}
