// A page of the renderer that shares nothing with the app's page: Vite builds
// it on its own, once the app's build is written, into the same folder
// (backlog #1865). Two entries of one build share every module both import:
// the bundler moves a stylesheet both pages import into a chunk of its own and
// links it ahead of the app's stylesheet, which reordered the app's cascade
// (`primitives.css` loaded before `outliner.css` and lost to it). Built apart,
// the page has its own copy of what it imports, and the app's build has one
// entry, so nothing this page imports can reach the app's page.
//
// The development server serves the page from the renderer's root as it
// serves any HTML file there, so this plugin runs for a production build alone.

import { build, type Plugin, type ResolvedConfig } from 'vite'

/** Vite plugin: `html` (a file in the renderer's root) is built on its own, after the app's build, with `plugins`. */
export function pageOwnBuild(html: string, plugins: () => Plugin[]): Plugin {
  let app: ResolvedConfig | undefined
  return {
    name: 'aleph-page-own-build',
    apply: 'build',
    configResolved(config) {
      app = config
    },
    async closeBundle() {
      if (app === undefined) return
      await build({
        configFile: false,
        root: app.root,
        base: app.base,
        mode: app.mode,
        logLevel: 'warn',
        plugins: plugins(),
        build: {
          // The app's own folder, which this build must not empty.
          outDir: app.build.outDir,
          emptyOutDir: false,
          target: app.build.target,
          assetsInlineLimit: app.build.assetsInlineLimit,
          minify: app.build.minify,
          rollupOptions: { input: html },
        },
      })
    },
  }
}
