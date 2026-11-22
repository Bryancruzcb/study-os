import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { build, type Plugin, type ResolvedConfig } from 'vite'
import { shellFiles } from '../src/sw/shell.ts'

/* Emits /sw.js for a production build. Once the app's own files are written it works out which
   of them are the shell (src/sw/shell.ts), then builds src/sw/worker.ts as one classic script
   with that list and a version written in. The version is a hash of the list and of the files
   whose names carry no hash of their own, so sw.js changes exactly when the shell does, and a
   browser that sees a changed sw.js installs the new build.

   Hand-written, not a PWA plugin: it is forty lines over Vite's own API, and the plugins lag
   behind a new Vite major. */
export function serviceWorker(): Plugin {
  let config: ResolvedConfig
  return {
    name: 'studyos-service-worker',
    apply: 'build',
    configResolved(resolved) {
      config = resolved
    },
    async writeBundle(_options, bundle) {
      const emitted = Object.keys(bundle)
      const entry = Object.values(bundle).flatMap(file =>
        file.type === 'chunk' && file.isEntry ? [file.fileName, ...(file.viteMetadata?.importedCss ?? [])] : [])
      const publicDir = config.publicDir
      const publicFiles = publicDir && existsSync(publicDir) ? readdirSync(publicDir) : []
      const files = shellFiles({ entry, emitted, publicFiles })

      const hash = createHash('sha256').update(files.join('\n'))
      const page = bundle['index.html']
      if (page?.type === 'asset') hash.update(page.source)
      for (const file of publicFiles) hash.update(readFileSync(resolve(publicDir, file)))
      const version = hash.digest('hex').slice(0, 12)

      await build({
        configFile: false,
        root: config.root,
        publicDir: false,
        logLevel: 'warn',
        define: {
          __SHELL_FILES__: JSON.stringify(files),
          __SHELL_VERSION__: JSON.stringify(version),
        },
        build: {
          outDir: resolve(config.root, config.build.outDir),
          emptyOutDir: false,
          lib: {
            entry: resolve(config.root, 'src/sw/worker.ts'),
            formats: ['iife'],
            name: 'studyosServiceWorker',
            fileName: () => 'sw.js',
          },
        },
      })
      config.logger.info(`sw.js: ${files.length} shell files, version ${version}`)
    },
  }
}
