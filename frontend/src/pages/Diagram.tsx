import { useEffect, useId, useState } from 'react'
import { reportMissingFile } from '../offline/update'

type Mermaid = (typeof import('mermaid'))['default']

/* Mermaid's base theme is the one that takes colours, and it takes them as hex: these are
   the light values of styles/tokens.css, so a diagram is drawn in the page's own ink and
   lines instead of mermaid's black note boxes. Mermaid draws once, so a diagram keeps
   these on its light paper (--diagram-paper) in the dark theme too. */
const CARD = '#ffffff' // --card
const SUNKEN = '#f6f3ec' // --page
const LINE_DASHED = '#c9c1b0' // --line-dashed
const INK = '#1c1b18' // --ink
const INK_SOFT = '#46423a' // --ink-soft
const INK_DIM = '#5b574d' // --ink-dim

/* mermaid is by far the heaviest thing the app ships and only a question with a diagram
   needs it, so it loads with the first diagram on screen, once */
let loading: Promise<Mermaid> | null = null

/* the library itself could not be loaded, which is not the diagram's fault */
class LibraryMissing extends Error {}

function loadMermaid(): Promise<Mermaid> {
  loading ??= import('mermaid').catch(() => {
    // After a deploy the server no longer has the file this page's build names. A newer build is
    // looked for, and the banner offers to reload into it; the next diagram asks again
    loading = null
    void reportMissingFile()
    throw new LibraryMissing()
  }).then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      fontFamily: 'inherit',
      themeVariables: {
        background: SUNKEN,
        primaryColor: CARD,
        primaryTextColor: INK,
        primaryBorderColor: LINE_DASHED,
        secondaryColor: SUNKEN,
        tertiaryColor: SUNKEN,
        lineColor: INK_DIM,
        textColor: INK,
        noteBkgColor: CARD,
        noteTextColor: INK,
        noteBorderColor: LINE_DASHED,
        actorBkg: CARD,
        actorBorder: INK_DIM,
        actorTextColor: INK,
        actorLineColor: LINE_DASHED,
        signalColor: INK_SOFT,
        signalTextColor: INK,
        edgeLabelBackground: SUNKEN,
        clusterBkg: CARD,
        clusterBorder: LINE_DASHED,
      },
    })
    return mermaid
  })
  return loading
}

/* A diagram written as Mermaid source, drawn to SVG. Strict security leaves scripts and
   links out of what it draws. A source that will not parse draws nothing, rather than
   mermaid's error graphic: the explanation beside it stands on its own. When the library that
   draws could not be loaded, a line says a diagram belongs here and could not be shown. */
export default function Diagram({ source, label }: { source: string; label: string }) {
  // a render id has to be a valid element id, and useId's has punctuation in it
  const id = `diagram-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const [drawn, setDrawn] = useState<{ source: string; svg: string } | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    let current = true
    loadMermaid()
      .then(async mermaid => {
        if (!(await mermaid.parse(source, { suppressErrors: true }))) throw new Error('the diagram does not parse')
        return mermaid.render(id, source)
      })
      .then(({ svg }) => { if (current) setDrawn({ source, svg }) })
      .catch(cause => {
        if (!current) return
        if (cause instanceof LibraryMissing) setMissing(true)
        else setFailed(source)
      })
    return () => { current = false }
  }, [id, source])

  if (failed === source) return null
  if (missing && drawn?.source !== source) return <p className="empty">This diagram could not be loaded.</p>
  return (
    <figure className="diagram" aria-label={label}>
      {drawn?.source === source
        ? <div className="diagram-art" dangerouslySetInnerHTML={{ __html: drawn.svg }} />
        : <p className="empty">Drawing the diagram…</p>}
    </figure>
  )
}
