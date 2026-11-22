/* Which of a build's files are the app shell: what the service worker fetches at install so the
   app opens with no network. A calculation, so the choice is tested (shell.test.ts); the Vite
   plugin in build/serviceWorker.ts gathers the names and writes the list into sw.js. */

export interface BuiltFiles {
  /* the entry script and the stylesheets it imports, as paths inside the output folder */
  entry: readonly string[]
  /* every file the build emitted */
  emitted: readonly string[]
  /* the files copied from public/: the manifest, the icons, the favicon */
  publicFiles: readonly string[]
}

/* The fonts are cut into unicode ranges and the browser fetches only the ranges a page uses.
   An English page uses latin, so that range is saved and latin-ext and the rest are left to
   the network. woff2 only: every browser with a service worker reads it. */
const LATIN_FONT = /-latin-(?!ext-)[^/]*\.woff2$/

/* Addresses, each with its leading slash, sorted so the same build always lists them alike.
   The diagram and photo libraries are large and loaded on demand, so they are not here: the
   worker keeps each one the first time it is used. */
export function shellFiles({ entry, emitted, publicFiles }: BuiltFiles): string[] {
  const fonts = emitted.filter(file => LATIN_FONT.test(file))
  const files = new Set(['index.html', ...entry, ...fonts, ...publicFiles])
  return [...files].map(file => `/${file}`).sort()
}
