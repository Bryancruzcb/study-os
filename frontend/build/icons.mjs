/* Renders the app's PNG icons from public/favicon.svg. Run by hand when the favicon changes:

     node build/icons.mjs

   The favicon is two rounded squares, so this reads their boxes and colours from the SVG and
   fills them itself: no image library is installed for a job done once. The PNGs are committed. */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')
const svg = readFileSync(join(publicDir, 'favicon.svg'), 'utf8')

const viewBox = /viewBox="0 0 (\d+) (\d+)"/.exec(svg)
const side = Number(viewBox[1])
// every attribute follows a space, which keeps rx from answering for x
const attr = (tag, name) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1]
const rects = [...svg.matchAll(/<rect\b[^>]*>/g)].map(([tag]) => ({
  x: Number(attr(tag, 'x') ?? 0),
  y: Number(attr(tag, 'y') ?? 0),
  w: Number(attr(tag, 'width')),
  h: Number(attr(tag, 'height')),
  r: Number(attr(tag, 'rx') ?? 0),
  rgb: [1, 3, 5].map(i => parseInt(attr(tag, 'fill').slice(i, i + 2), 16)),
}))
if (rects.length !== 2) throw new Error('favicon.svg is no longer a ground and a mark; draw the icons another way')
const [ground, mark] = rects

function inside({ x, y, w, h, r }, px, py) {
  if (px < x || px > x + w || py < y || py > y + h) return false
  const cx = Math.min(Math.max(px, x + r), x + w - r)
  const cy = Math.min(Math.max(py, y + r), y + h - r)
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r
}

/* each pixel is sampled on a 4 by 4 grid, so the curves come out smooth */
const SAMPLES = 4

function render(size, shapes) {
  const scale = side / size
  const rows = Buffer.alloc(size * (size * 4 + 1))
  for (let py = 0; py < size; py++) {
    const row = py * (size * 4 + 1)
    for (let px = 0; px < size; px++) {
      let [red, green, blue, alpha] = [0, 0, 0, 0]
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const x = (px + (sx + 0.5) / SAMPLES) * scale
          const y = (py + (sy + 0.5) / SAMPLES) * scale
          const top = shapes.findLast(shape => inside(shape, x, y))
          if (!top) continue
          red += top.rgb[0]
          green += top.rgb[1]
          blue += top.rgb[2]
          alpha += 1
        }
      }
      const at = row + 1 + px * 4
      if (alpha > 0) {
        rows[at] = Math.round(red / alpha)
        rows[at + 1] = Math.round(green / alpha)
        rows[at + 2] = Math.round(blue / alpha)
        rows[at + 3] = Math.round((alpha / SAMPLES ** 2) * 255)
      }
    }
  }
  return png(size, rows)
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}

function png(size, rows) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 6, 0, 0, 0], 8) // 8 bits a channel, RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/* A launcher crops a maskable icon to its own shape and iOS rounds the corners itself, so those
   two fill the whole square with the ground. The mark sits well inside the middle 80 percent. */
const fullBleed = { ...ground, x: 0, y: 0, w: side, h: side, r: 0 }

const icons = {
  'icon-192.png': render(192, [ground, mark]),
  'icon-512.png': render(512, [ground, mark]),
  'icon-maskable-512.png': render(512, [fullBleed, mark]),
  'apple-touch-icon.png': render(180, [fullBleed, mark]),
}
for (const [name, bytes] of Object.entries(icons)) {
  writeFileSync(join(publicDir, name), bytes)
  console.log(`${name}: ${bytes.length} bytes`)
}
