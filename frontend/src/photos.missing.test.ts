import { vi } from 'vitest'
import { reportMissingFile } from './offline/update'
import { converterMissing, preparePhoto } from './photos'

// After a deploy the server no longer has the converter this page's build names, so the import
// of it fails. This file is apart from photos.test.ts because that one replaces the converter.
vi.mock('heic2any', () => { throw new TypeError('Failed to fetch dynamically imported module') })
vi.mock('./offline/update', () => ({ reportMissingFile: vi.fn() }))

test('a converter that cannot be loaded says a reload will fix it, and a newer build is looked for', async () => {
  const prepared = await preparePhoto(new File(['heic'], 'IMG_0042.HEIC', { type: 'image/heic' }))

  expect(prepared).toEqual({ ok: false, problem: converterMissing('IMG_0042.HEIC') })
  expect(converterMissing('IMG_0042.HEIC'))
    .toBe("IMG_0042.HEIC couldn't be converted because part of Study OS did not load. Reload the page and try again.")
  expect(reportMissingFile).toHaveBeenCalledTimes(1)
})
