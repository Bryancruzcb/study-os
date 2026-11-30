import { afterEach, beforeEach, vi } from 'vitest'
import { LATEST, TAKE_OVER, cacheNames } from '../sw/routes'
import { isUpdateReady, onUpdateReady, registerServiceWorker, reportMissingFile, resetUpdate } from './update'

/* A stand-in for the browser's service worker registration: the tests set which workers it holds
   and send the events a real one would. */
class FakeWorker extends EventTarget {
  state: ServiceWorkerState
  posted: unknown[] = []
  constructor(state: ServiceWorkerState) {
    super()
    this.state = state
  }
  postMessage(message: unknown) { this.posted.push(message) }
  becomes(state: ServiceWorkerState) {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

class FakeRegistration extends EventTarget {
  waiting: FakeWorker | null = null
  installing: FakeWorker | null = null
  active: FakeWorker | null = null
  update = vi.fn(async () => undefined as unknown)
}

class FakeContainer extends EventTarget {
  controller: FakeWorker | null = null
  registration = new FakeRegistration()
  register = vi.fn(async () => this.registration)
  getRegistration = vi.fn(async () => this.registration)
}

/* the Cache API over maps: just enough for a note of the newest build and each build's files */
function fakeCaches(builds: Record<string, string[]>, latest: string | null) {
  const stores = new Map<string, Map<string, string>>()
  for (const [version, files] of Object.entries(builds)) {
    stores.set(cacheNames(version).shell, new Map(files.map(file => [file, ''])))
  }
  if (latest !== null) stores.set(LATEST.cache, new Map([[LATEST.key, latest]]))
  return {
    open: async (name: string) => {
      const kept = stores.get(name) ?? new Map<string, string>()
      return {
        match: async (key: string) => (kept.has(key) ? new Response(kept.get(key)) : undefined),
        keys: async () => [...kept.keys()].map(path => new Request(`http://localhost${path}`)),
      }
    },
  }
}

let container: FakeContainer

function page(script: string) {
  document.head.innerHTML = `<script type="module" src="${script}"></script><link rel="stylesheet" href="/assets/index-same.css">`
}

beforeEach(() => {
  container = new FakeContainer()
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container })
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  resetUpdate()
  page('/assets/index-old.js')
})

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker')
  document.head.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const settled = () => new Promise(resolve => setTimeout(resolve, 0))

describe('registering the worker', () => {
  test('a newer worker that is waiting is told which files this page loaded, and decides for itself', async () => {
    container.controller = new FakeWorker('activated')
    container.registration.waiting = new FakeWorker('installed')

    registerServiceWorker()
    await settled()

    expect(container.register).toHaveBeenCalledWith('/sw.js')
    expect(container.registration.waiting.posted).toEqual([
      { type: TAKE_OVER, files: ['/assets/index-old.js', '/assets/index-same.css'] },
    ])
  })

  test('the first worker ever is not asked: there is nothing to take over from', async () => {
    container.registration.waiting = new FakeWorker('installed')
    registerServiceWorker()
    await settled()
    expect(container.registration.waiting.posted).toEqual([])
  })

  test('a worker that finishes installing during the visit is told the same', async () => {
    container.controller = new FakeWorker('activated')
    registerServiceWorker()
    await settled()

    const next = new FakeWorker('installing')
    container.registration.installing = next
    container.registration.dispatchEvent(new Event('updatefound'))
    expect(next.posted).toEqual([])
    next.becomes('installed')

    expect(next.posted).toEqual([{ type: TAKE_OVER, files: ['/assets/index-old.js', '/assets/index-same.css'] }])
  })

  test('the page does not listen for another worker taking control, so nothing reloads it however late that happens', async () => {
    const listened: string[] = []
    const add = container.addEventListener.bind(container)
    container.addEventListener = (type: string, ...rest: [EventListenerOrEventListenerObject | null]) => {
      listened.push(type)
      add(type, ...rest)
    }
    container.controller = new FakeWorker('activated')
    container.registration.waiting = new FakeWorker('installed')

    registerServiceWorker()
    await settled()

    expect(listened).not.toContain('controllerchange')
  })
})

describe('a file the page loads on demand could not be had', () => {
  test('with a newer build installed, the page learns that a new version is ready', async () => {
    vi.stubGlobal('caches', fakeCaches({ old: ['/index.html', '/assets/index-old.js'], next: ['/index.html', '/assets/index-next.js'] }, 'next'))
    const heard = vi.fn()
    const stop = onUpdateReady(heard)

    await reportMissingFile()

    expect(container.registration.update).toHaveBeenCalledTimes(1)
    expect(isUpdateReady()).toBe(true)
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
  })

  test('with this page\'s own build the newest one installed, nothing is offered: reloading would not bring the file', async () => {
    vi.stubGlobal('caches', fakeCaches({ old: ['/index.html', '/assets/index-old.js'] }, 'old'))
    // its worker may still be waiting to take over, which is not a newer build
    container.registration.waiting = new FakeWorker('installed')

    await reportMissingFile()

    expect(isUpdateReady()).toBe(false)
  })

  test('with no connection the server cannot be asked, and nothing newer is here: nothing is offered', async () => {
    vi.stubGlobal('caches', fakeCaches({ old: ['/index.html', '/assets/index-old.js'] }, 'old'))
    container.registration.update.mockRejectedValue(new TypeError('Failed to fetch'))

    await reportMissingFile()

    expect(isUpdateReady()).toBe(false)
  })

  test('a newer build still installing is waited for, and offered once it is in', async () => {
    const stores = { old: ['/index.html', '/assets/index-old.js'] } as Record<string, string[]>
    const next = new FakeWorker('installing')
    container.registration.update.mockImplementation(async () => { container.registration.installing = next })
    vi.stubGlobal('caches', { open: (name: string) => fakeCaches(stores, stores.next ? 'next' : 'old').open(name) })

    const reporting = reportMissingFile()
    await settled()
    expect(isUpdateReady()).toBe(false)

    // the install fetches every file, notes the build as newest, and the worker waits
    stores.next = ['/index.html', '/assets/index-next.js']
    container.registration.installing = null
    container.registration.waiting = next
    next.becomes('installed')
    await reporting

    expect(isUpdateReady()).toBe(true)
  })

  test('a newer build whose install fails is not offered', async () => {
    const next = new FakeWorker('installing')
    container.registration.update.mockImplementation(async () => { container.registration.installing = next })
    vi.stubGlobal('caches', fakeCaches({ old: ['/index.html', '/assets/index-old.js'] }, 'old'))

    const reporting = reportMissingFile()
    await settled()
    container.registration.installing = null
    next.becomes('redundant')
    await reporting

    expect(isUpdateReady()).toBe(false)
  })

  test('where there is no worker at all, as in development, nothing happens', async () => {
    container.getRegistration.mockResolvedValue(undefined as unknown as FakeRegistration)
    await reportMissingFile()
    expect(isUpdateReady()).toBe(false)
  })
})
