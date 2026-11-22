/* the home page's hero while its numbers load: the eyebrow, the headline and the line under it */
export function HeroSkeleton() {
  return (
    <span className="hero-sk" aria-hidden="true">
      <span className="skeleton hero-sk-eyebrow" />
      <span className="skeleton hero-sk-title" />
      <span className="skeleton hero-sk-lede" />
    </span>
  )
}

/* What the page shows before it knows who is signed in: the top bar and the shape of the home
   page. index.html carries the same markup inside #root, so it is on screen before any script
   has run and nothing moves when React takes over (BootSkeleton.test.tsx holds the two together).
   It uses the home page's own classes, so the two are spaced alike by construction.
   `note` is a line for a check that keeps failing while the server is reachable. */
export default function BootSkeleton({ note = null }: { note?: string | null }) {
  return (
    <div className="boot" aria-busy="true">
      <div className="wrap">
        <div className="nav">
          <span className="wordmark">Study OS</span>
          <span className="skeleton boot-link" aria-hidden="true" />
          <span className="skeleton boot-toggle" aria-hidden="true" />
        </div>
        <span className="visually-hidden">Loading Study OS…</span>
        {note && <p className="boot-note" role="status">{note}</p>}
        <div className="hero">
          <HeroSkeleton />
        </div>
      </div>
      <div className="wrap home" aria-hidden="true">
        <span className="skeleton sk-line sk-w-short sk-line--tall" />
        <div className="sk-grid">
          <span className="skeleton sk-block sk-h-lg" />
          <span className="skeleton sk-block sk-h-lg" />
          <span className="skeleton sk-block sk-h-lg" />
        </div>
      </div>
    </div>
  )
}
