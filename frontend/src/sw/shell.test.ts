import { shellFiles } from './shell'

const emitted = [
  'index.html',
  'assets/index-BVJagvP2.js',
  'assets/index-BqcAs2lM.css',
  'assets/figtree-latin-400-normal-g7Dtegnw.woff2',
  'assets/figtree-latin-400-normal-BD4aNku5.woff',
  'assets/figtree-latin-ext-400-normal-CXAzuTZb.woff2',
  'assets/fraunces-latin-opsz-normal-DihXLNYH.woff2',
  'assets/fraunces-latin-ext-opsz-normal-CJcjJNj7.woff2',
  'assets/fraunces-vietnamese-opsz-normal-Czevyj-6.woff2',
  'assets/mermaid.core-9f8e7d.js',
  'assets/heic2any-1a2b3c.js',
]

const built = {
  entry: ['assets/index-BVJagvP2.js', 'assets/index-BqcAs2lM.css'],
  emitted,
  publicFiles: ['favicon.svg', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'],
}

test('the shell is the page, its script and stylesheet, the latin fonts, the icons and the manifest', () => {
  expect(shellFiles(built)).toEqual([
    '/apple-touch-icon.png',
    '/assets/figtree-latin-400-normal-g7Dtegnw.woff2',
    '/assets/fraunces-latin-opsz-normal-DihXLNYH.woff2',
    '/assets/index-BVJagvP2.js',
    '/assets/index-BqcAs2lM.css',
    '/favicon.svg',
    '/icon-192.png',
    '/icon-512.png',
    '/icon-maskable-512.png',
    '/index.html',
    '/manifest.webmanifest',
  ])
})

test('the other font ranges, the old woff format and the libraries loaded on demand are left to the network', () => {
  const files = shellFiles(built)
  expect(files.filter(file => /latin-ext|vietnamese|\.woff$|mermaid|heic2any/.test(file))).toEqual([])
})

test('the list is the same however the build happened to order its files', () => {
  const shuffled = { ...built, emitted: [...emitted].reverse(), entry: [...built.entry].reverse() }
  expect(shellFiles(shuffled)).toEqual(shellFiles(built))
})

test('the page is listed even by a build that reports nothing else', () => {
  expect(shellFiles({ entry: [], emitted: [], publicFiles: [] })).toEqual(['/index.html'])
})
