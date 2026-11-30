import { render, screen } from '@testing-library/react'
import { vi } from 'vitest'
import { reportMissingFile } from '../offline/update'
import Diagram from './Diagram'

// After a deploy the server no longer has the diagram library this page's build names, so the
// import of it fails. This file is apart from Diagram.test.tsx because that one replaces the library.
vi.mock('mermaid', () => { throw new TypeError('Failed to fetch dynamically imported module') })
vi.mock('../offline/update', () => ({ reportMissingFile: vi.fn() }))

test('a diagram whose library cannot be loaded says so in its place, and a newer build is looked for', async () => {
  render(<Diagram source={'flowchart LR\n  A --> B'} label="Diagram for the fork question" />)

  expect(await screen.findByText('This diagram could not be loaded.')).toBeInTheDocument()
  expect(screen.queryByText('Drawing the diagram…')).not.toBeInTheDocument()
  expect(reportMissingFile).toHaveBeenCalled()
})
