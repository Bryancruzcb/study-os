import {
  LATEST, TAKE_OVER, afterMissingFile, cacheNames, cacheable, isOfBuild, mayTakeOver, routeFor, shellFor, shouldAskTakeOver, staleCaches,
  takeOverAsk, takeOverFiles, type Asked,
} from './routes'

const ORIGIN = 'https://study.example'
const precached = new Set(['/index.html', '/assets/index-abc.js', '/assets/index-abc.css', '/manifest.webmanifest', '/icon-192.png'])

const get = (path: string, mode = 'cors'): Asked => ({ method: 'GET', url: `${ORIGIN}${path}`, mode })
const route = (asked: Asked) => routeFor(asked, ORIGIN, precached)

test('a page load of any route of the app gets the cached shell', () => {
  expect(route(get('/', 'navigate'))).toBe('shell')
  expect(route(get('/courses/2/study', 'navigate'))).toBe('shell')
  expect(route(get('/courses/2/bank/91?from=dashboard', 'navigate'))).toBe('shell')
})

test('the API is never the worker\'s business, whatever the method or the kind of request', () => {
  expect(route(get('/api/courses/overview'))).toBe('network')
  expect(route(get('/api/ping'))).toBe('network')
  expect(route(get('/api'))).toBe('network')
  // a slide link opens a PDF as a page load
  expect(route(get('/api/materials/7/pdf', 'navigate'))).toBe('network')
  expect(route({ method: 'POST', url: `${ORIGIN}/api/study/answer`, mode: 'cors' })).toBe('network')
  expect(route({ method: 'PUT', url: `${ORIGIN}/api/courses/1/quiz/progress`, mode: 'cors' })).toBe('network')
})

test('a path that only starts like the API is still the app\'s', () => {
  expect(route(get('/apiary', 'navigate'))).toBe('shell')
})

test('a hashed file is served cache-first, and a shell file from the shell cache', () => {
  expect(route(get('/assets/mermaid.core-9f8e7d.js'))).toBe('asset')
  expect(route(get('/assets/index-abc.js', 'no-cors'))).toBe('precached')
  expect(route(get('/manifest.webmanifest'))).toBe('precached')
  expect(route(get('/icon-192.png'))).toBe('precached')
})

test('a page load that names a file goes to the network, so the file is what opens', () => {
  expect(route(get('/favicon.svg', 'navigate'))).toBe('network')
  expect(route(get('/sw.js', 'navigate'))).toBe('network')
})

test('anything else is left to the browser: other origins, other methods, the worker\'s own file', () => {
  expect(routeFor({ method: 'GET', url: 'https://fonts.example/a.woff2', mode: 'cors' }, ORIGIN, precached)).toBe('network')
  expect(route({ method: 'POST', url: `${ORIGIN}/assets/index-abc.js`, mode: 'cors' })).toBe('network')
  expect(route({ method: 'HEAD', url: `${ORIGIN}/`, mode: 'navigate' })).toBe('network')
  expect(route(get('/sw.js'))).toBe('network')
  expect(route(get('/robots.txt'))).toBe('network')
})

test('only a real file is kept: an error, or an HTML page answering for a script, is not', () => {
  expect(cacheable(200, 'text/javascript')).toBe(true)
  expect(cacheable(200, 'font/woff2')).toBe(true)
  expect(cacheable(200, null)).toBe(true)
  expect(cacheable(404, 'text/javascript')).toBe(false)
  expect(cacheable(503, 'text/html')).toBe(false)
  expect(cacheable(200, 'text/html;charset=UTF-8')).toBe(false)
  // an opaque or partial answer has no place in the cache either
  expect(cacheable(0, null)).toBe(false)
  expect(cacheable(206, 'font/woff2')).toBe(false)
})

test('each build has its own caches, and taking over deletes every other build\'s and nobody else\'s', () => {
  expect(cacheNames('abc')).toEqual({ shell: 'studyos-shell-abc', assets: 'studyos-assets-abc' })
  expect(staleCaches(
    ['studyos-shell-abc', 'studyos-assets-abc', 'studyos-shell-old', 'studyos-assets-old', 'someone-elses'], 'abc',
  )).toEqual(['studyos-shell-old', 'studyos-assets-old'])
  expect(staleCaches([], 'abc')).toEqual([])
})

test('a page asks a waiting worker to take over only when an older worker served that page', () => {
  expect(shouldAskTakeOver(true, true)).toBe(true)
  // the first worker ever: nothing to switch from
  expect(shouldAskTakeOver(true, false)).toBe(false)
  expect(shouldAskTakeOver(false, true)).toBe(false)
  expect(TAKE_OVER).toBe('studyos-take-over')
})

test('the waiting worker takes over only when the page that asked is the only one open and already runs its build', () => {
  expect(mayTakeOver(1, true)).toBe(true)
  expect(mayTakeOver(0, true)).toBe(true)
  // another tab may be running the old build
  expect(mayTakeOver(2, true)).toBe(false)
  expect(mayTakeOver(5, true)).toBe(false)
  // the page that asked is itself the old build, in use: it is never switched, and never reloaded
  expect(mayTakeOver(1, false)).toBe(false)
  expect(mayTakeOver(0, false)).toBe(false)
})

test('taking over keeps the note of which build is newest, and that build\'s caches when it is not this one', () => {
  const names = ['studyos-shell-abc', 'studyos-assets-abc', 'studyos-shell-old', 'studyos-shell-next', LATEST.cache]
  expect(staleCaches(names, 'abc')).toEqual(['studyos-shell-old', 'studyos-shell-next'])
  // a newer build finished installing while this one waited: page loads are already answered from it
  expect(staleCaches(names, 'abc', 'next')).toEqual(['studyos-shell-old'])
})

describe('which build answers a page load', () => {
  const have = ['studyos-shell-abc', 'studyos-assets-abc', 'studyos-shell-next', 'someone-elses']

  test('the newest build that finished installing, whichever worker is in charge', () => {
    expect(shellFor('next', 'abc', have)).toBe('studyos-shell-next')
  })

  test('this worker\'s own when it is the newest, when nothing newer is noted, and when the noted build\'s files are gone', () => {
    expect(shellFor('abc', 'abc', have)).toBe('studyos-shell-abc')
    expect(shellFor(null, 'abc', have)).toBe('studyos-shell-abc')
    expect(shellFor('pruned', 'abc', have)).toBe('studyos-shell-abc')
    expect(shellFor('', 'abc', have)).toBe('studyos-shell-abc')
  })
})

describe('whether a page runs this worker\'s build', () => {
  const shell = ['/index.html', '/assets/index-abc.js', '/assets/index-abc.css', '/assets/figtree-latin-400.woff2', '/manifest.webmanifest']

  test('it does when the script it loaded is one of this build\'s', () => {
    expect(isOfBuild(['/assets/index-abc.js', '/assets/index-abc.css'], shell)).toBe(true)
  })

  test('a page of another build loaded another script, even where a stylesheet did not change between the two', () => {
    expect(isOfBuild(['/assets/index-old.js', '/assets/index-abc.css'], shell)).toBe(false)
    expect(isOfBuild(['/assets/index-old.js'], shell)).toBe(false)
  })

  test('a page that names no script says nothing, so it is not taken for this build', () => {
    expect(isOfBuild([], shell)).toBe(false)
    expect(isOfBuild(['/manifest.webmanifest'], shell)).toBe(false)
    expect(isOfBuild(['/assets/index-abc.css'], shell)).toBe(false)
  })
})

describe('what a page says to a waiting worker', () => {
  test('that it would like it to take over, with the files the page loaded', () => {
    const ask = takeOverAsk(['/assets/index-abc.js'])
    expect(ask).toEqual({ type: TAKE_OVER, files: ['/assets/index-abc.js'] })
    expect(takeOverFiles(ask)).toEqual(['/assets/index-abc.js'])
  })

  test('anything else a worker is sent is not that ask', () => {
    expect(takeOverFiles(TAKE_OVER)).toBeNull()
    expect(takeOverFiles(null)).toBeNull()
    expect(takeOverFiles({ type: 'other', files: [] })).toBeNull()
    expect(takeOverFiles({ type: TAKE_OVER })).toBeNull()
    expect(takeOverFiles({ type: TAKE_OVER, files: ['/assets/a.js', 7] })).toBeNull()
  })
})

describe('a file the page loads on demand cannot be had', () => {
  test('with a newer build installed, the page offers to reload into it', () => {
    expect(afterMissingFile('installed')).toBe('offer')
  })

  test('with one still installing it waits for that, and with none there is nothing to offer', () => {
    expect(afterMissingFile('installing')).toBe('wait')
    // offline, or a file that is simply missing: reloading would not bring it
    expect(afterMissingFile(null)).toBe('nothing')
  })
})
