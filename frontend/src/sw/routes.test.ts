import { TAKE_OVER, cacheNames, cacheable, mayTakeOver, routeFor, shouldAskTakeOver, staleCaches, type Asked } from './routes'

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

test('the waiting worker takes over only when the page that asked is the only one open', () => {
  expect(mayTakeOver(1)).toBe(true)
  expect(mayTakeOver(0)).toBe(true)
  // another tab is still running the old build
  expect(mayTakeOver(2)).toBe(false)
  expect(mayTakeOver(5)).toBe(false)
})
