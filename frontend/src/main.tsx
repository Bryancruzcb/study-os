import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// self-hosted, so nothing loads from a network at runtime: Figtree 400/500/600/700 for the
// interface, and Fraunces (variable weight and optical size) for headings and big numbers
import '@fontsource/figtree/400.css'
import '@fontsource/figtree/500.css'
import '@fontsource/figtree/600.css'
import '@fontsource/figtree/700.css'
import '@fontsource-variable/fraunces/opsz.css'
import './index.css'
import App from './App.tsx'
import { takeInviteFromLink } from './auth'
import { registerServiceWorker } from './offline/update'
import { carrySkeletonOver } from './shell/skeleton'

takeInviteFromLink()
// the app shell from a cache, so a returning visit opens at once and offline; never in development,
// where a cached shell would hide every edit
if (import.meta.env.PROD) registerServiceWorker()

const root = document.getElementById('root')!
// index.html's skeleton is on screen: the first page's own skeleton follows it without a gap
if (root.firstElementChild) carrySkeletonOver()

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
