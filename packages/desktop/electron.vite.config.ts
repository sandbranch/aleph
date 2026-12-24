import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
// @ts-expect-error: a plain script, with no types of its own.
import { alephVersion } from './scripts/aleph-version.mjs'
import { emojiDataPlugin } from './scripts/emoji-data.js'
import { packagedCspPlugin } from './scripts/packaged-csp.js'
import { appPageStylesheetGuard } from './scripts/app-page-stylesheet.js'
import { pageOwnBuild } from './scripts/page-own-build.js'
import { thirdPartyNotices } from './scripts/third-party-notices.js'

// Aleph's version, read once a build (the repo's root package.json, git's
// count of commits and the commit): the main process's About panel and
// Settings › About show it.
const VERSION = { __ALEPH_VERSION__: JSON.stringify(alephVersion()) }

// electron-vite drives three independent builds: main, preload, renderer.
// Output paths are electron-vite's defaults: out/main, out/preload, out/renderer.
// Entries are explicit because this project keeps process code under
// `electron/` rather than electron-vite's default `src/main` + `src/preload`
// (`src/` is the React renderer and stays that way).
//
// Typechecked with the main process (`tsconfig.node.json`) since Vite 7
// (2026-10-06): electron-vite 5 types its `build.*` options with Vite 6+'s
// `BuildEnvironmentOptions`, which Vite 5.4 did not export.
export default defineConfig({
  main: {
    // Node built-ins and real runtime deps (better-sqlite3) stay external —
    // a native module cannot be bundled. The workspace packages must NOT be:
    // they ship TypeScript source with no build step, so externalizing them
    // makes Electron try to import `packages/org/src/parse.js` at runtime and
    // fail to load the app entirely.
    // Every build lists the packages it includes, for the licence notices the
    // packaged app carries (scripts/third-party-notices.ts).
    plugins: [
      externalizeDepsPlugin({ exclude: ['@aleph/export', '@aleph/identity', '@aleph/org', '@aleph/shared', '@aleph/embeddings'] }),
      thirdPartyNotices('main'),
    ],
    define: VERSION,
    build: {
      // The semantic index's worker is a second entry: a utility process
      // runs it (docs/plans/s2-semantic-index.md). The search thread is a
      // third, a worker thread of the main process
      // (docs/plans/ea8-search-kept-current.md, §5), and the rebuild behind
      // the window a fourth (docs/plans/ea11-a-reload-that-takes-what-changed.md, §2).
      lib: {
        entry: {
          index: 'electron/main/index.ts',
          'semantic-worker': 'electron/main/semantic/worker.ts',
          'search-worker': 'electron/main/search-worker.ts',
          'snapshot-worker': 'electron/main/snapshot-worker.ts',
          'places-worker': 'electron/main/places-worker.ts',
          'jobs-worker': 'electron/main/jobs-worker.ts',
          // The map's pieces cut past the built-in world (docs/plans/map-section.md, part 5).
          'map-cut-worker': 'electron/main/map/tile-cut-worker.ts',
          // And the save thread (EA15b part 2d): a large save's bytes.
          'save-bytes-worker': 'electron/main/save-bytes-worker.ts',
        },
      },
    },
  },

  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@aleph/org', '@aleph/shared'] }), thirdPartyNotices('preload')],
    build: {
      lib: {
        entry: 'electron/preload/index.ts',
        // The window runs with `sandbox: true`, and a sandboxed preload must
        // be CommonJS — Electron cannot load an ESM preload in a sandbox.
        // The `.cjs` extension is required because this package is
        // `type: module`; main/index.ts references this exact filename.
        formats: ['cjs'],
        fileName: () => 'index.cjs',
      },
    },
  },

  renderer: {
    // The React app, which reaches the main process through `lib/ipc.ts`
    // alone.
    root: '.',
    // `virtual:aleph-emoji`, the emoji panel's data in six languages, joined
    // once a build from emojibase's (docs/plans/emoji-panel.md).
    // `packagedCspPlugin` drops `ws:` from the page's policy in a production
    // build; `electron-vite dev` keeps it for the hot reload (S8).
    // The plain page a window stops on when its page process keeps ending
    // (electron/main/page-ends.ts) is built on its own, after the app, into
    // the same folder: as a second entry of this build it shared the design
    // system's stylesheets with the app's page, which then linked them first
    // and lost its cascade's order (backlog #1865). The guard fails a build
    // whose app page links any stylesheet but its own.
    plugins: [
      react(),
      emojiDataPlugin(),
      packagedCspPlugin(),
      appPageStylesheetGuard(),
      thirdPartyNotices('renderer'),
      pageOwnBuild('window-gone.html', () => [packagedCspPlugin(), thirdPartyNotices('window-gone')]),
    ],
    define: VERSION,
    build: {
      // The app's page alone: every module it imports, and nothing another page does.
      rollupOptions: { input: { index: 'index.html' } },
      // Chromium 152 ships with Electron 44, so the old `chrome105` target
      // (chosen for the system WebView) no longer applies.
      target: 'chrome134',
      // A font is never inlined as a data: URI: the page's CSP takes fonts
      // from 'self' alone, and the four key glyphs' subset (styles/tokens.css)
      // is small enough that Vite would inline it.
      assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
    },
  },
})
