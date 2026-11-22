import { render, screen } from '@testing-library/react'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PAPER, THEME_KEY } from '../theme'
import BootSkeleton from './BootSkeleton'

const frontend = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const html = readFileSync(join(frontend, 'index.html'), 'utf8')
const page = new DOMParser().parseFromString(html, 'text/html')
const inPublic = (file: string) => join(frontend, 'public', file)

/* a page's markup with the line breaks and indentation between its tags taken out */
const packed = (markup: string) => markup.replace(/>\s+</g, '><').trim()

test('index.html paints the same skeleton React renders, so nothing moves when React takes over', () => {
  const { container } = render(<BootSkeleton />)
  expect(packed(page.getElementById('root')!.innerHTML)).toBe(packed(container.innerHTML))
})

test('the root keeps the exact opening tag the deploy check greps for', () => {
  expect(html).toContain('<div id="root">')
})

test('the skeleton says it is loading, and its boxes are hidden from a screen reader', () => {
  const { container } = render(<BootSkeleton />)
  expect(screen.getByText('Loading Study OS…')).toBeInTheDocument()
  expect(container.firstElementChild).toHaveAttribute('aria-busy', 'true')
  for (const box of container.querySelectorAll('.skeleton')) expect(box.closest('[aria-hidden="true"]')).not.toBeNull()
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})

test('a note is shown as a status line when the gate has one', () => {
  render(<BootSkeleton note="Study OS hit a problem on the server. Trying again." />)
  expect(screen.getByRole('status')).toHaveTextContent('Study OS hit a problem on the server. Trying again.')
})

/* the value of --page in the block of tokens.css that starts at `from` */
function pageColour(css: string, from: string): string {
  const block = css.slice(css.indexOf(from))
  return /--page:\s*(#[0-9a-f]{6})/i.exec(block)![1].toLowerCase()
}

test('the browser\'s bar takes the page colour in both themes: index.html, theme.ts and the tokens agree', () => {
  const tokens = readFileSync(join(frontend, 'src', 'styles', 'tokens.css'), 'utf8')
  expect(PAPER.light).toBe(pageColour(tokens, ':root {'))
  expect(PAPER.dark).toBe(pageColour(tokens, '@media (prefers-color-scheme: dark)'))

  const colours = [...page.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')]
  expect(colours.map(meta => [meta.getAttribute('media'), meta.content])).toEqual([
    ['(prefers-color-scheme: light)', PAPER.light],
    ['(prefers-color-scheme: dark)', PAPER.dark],
  ])
  // the script that runs before the first paint knows the same key and the same two colours
  const script = page.querySelector('head script')!.textContent!
  expect(script).toContain(`'${THEME_KEY}'`)
  expect(script).toContain(PAPER.light)
  expect(script).toContain(PAPER.dark)
})

test('the page is installable: a manifest, an Apple touch icon, and a viewport that covers the screen', () => {
  expect(page.querySelector('link[rel="manifest"]')?.getAttribute('href')).toBe('/manifest.webmanifest')
  expect(page.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href')).toBe('/apple-touch-icon.png')
  expect(page.querySelector('meta[name="viewport"]')!.getAttribute('content')).toContain('viewport-fit=cover')
  expect(existsSync(inPublic('manifest.webmanifest'))).toBe(true)
  expect(existsSync(inPublic('apple-touch-icon.png'))).toBe(true)
})

/* a PNG states its width and height in the first chunk, at bytes 16 and 20 */
function pngSize(file: string): string {
  const bytes = readFileSync(inPublic(file))
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG')
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`
}

test('the manifest names real PNG icons of the sizes it claims, one of them maskable', () => {
  const manifest = JSON.parse(readFileSync(inPublic('manifest.webmanifest'), 'utf8')) as {
    name: string; start_url: string; display: string; background_color: string; theme_color: string
    icons: { src: string; sizes: string; type: string; purpose: string }[]
  }
  expect(manifest).toMatchObject({ name: 'Study OS', start_url: '/', display: 'standalone', background_color: PAPER.light, theme_color: PAPER.light })
  expect(manifest.icons.map(icon => `${icon.sizes} ${icon.purpose}`)).toEqual(['192x192 any', '512x512 any', '512x512 maskable'])
  for (const icon of manifest.icons) {
    expect(icon.type).toBe('image/png')
    expect(pngSize(icon.src.slice(1))).toBe(icon.sizes)
  }
  expect(pngSize('apple-touch-icon.png')).toBe('180x180')
})
