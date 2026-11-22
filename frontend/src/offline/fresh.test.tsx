import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { vi } from 'vitest'
import { announceFresh, onFresh, useFresh } from './fresh'

test('a fresher answer reaches every listener of its key, and nobody else', () => {
  const overview = vi.fn()
  const again = vi.fn()
  const dashboard = vi.fn()
  const stops = [onFresh('/overview', overview), onFresh('/overview', again), onFresh('/dashboard', dashboard)]

  announceFresh('/overview', ['CS 149'])

  expect(overview).toHaveBeenCalledExactlyOnceWith(['CS 149'])
  expect(again).toHaveBeenCalledExactlyOnceWith(['CS 149'])
  expect(dashboard).not.toHaveBeenCalled()
  stops.forEach(stop => stop())
})

test('a listener that has unsubscribed hears nothing more', () => {
  const heard = vi.fn()
  onFresh('/overview', heard)()
  announceFresh('/overview', [])
  expect(heard).not.toHaveBeenCalled()
})

test('a component given its state setter repaints with the answer, and stops listening when it unmounts', () => {
  const { result, unmount } = renderHook(() => {
    const [courses, setCourses] = useState<string[]>(['old'])
    useFresh('/overview', setCourses)
    return courses
  })
  act(() => announceFresh('/overview', ['new']))
  expect(result.current).toEqual(['new'])

  unmount()
  // would warn about a state update on an unmounted component if the listener were still there
  announceFresh('/overview', ['later'])
  expect(result.current).toEqual(['new'])
})
