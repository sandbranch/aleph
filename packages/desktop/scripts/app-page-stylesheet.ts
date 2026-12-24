// The app's page links one stylesheet: its own (backlog #1865). Vite writes the
// CSS of every module the app imports into that one file, in the order the
// imports run, which is the order the cascade relies on (`primitives.css` after
// `outliner.css`, App.tsx). A second stylesheet in the page is CSS the bundler
// split off because another page of the build imports it too, and it links
// ahead of the app's, so its rules lose to whatever they were imported to beat.
// This plugin fails a production build whose app page links anything else, so
// `pnpm package` and the release stop on it.

import type { Plugin, Rollup } from 'vite'

const STYLESHEET = /<link\b[^>]*\brel=["']?stylesheet\b[^>]*>/gi

/** The `href` of each stylesheet `html` links, in the order the page loads them. */
export function linkedStylesheets(html: string): string[] {
  return Array.from(html.matchAll(STYLESHEET), (m) => /\bhref=["']?([^"'\s>]+)/i.exec(m[0])?.[1] ?? '')
}

/** What is wrong with the app page's stylesheets, or null when it links one. */
export function appPageStylesheetProblem(html: string): string | null {
  const sheets = linkedStylesheets(html)
  if (sheets.length === 1) return null
  return (
    `index.html links ${sheets.length} stylesheets (${sheets.join(', ') || 'none'}), where it should link one, its own. ` +
    'A stylesheet the app imports is also imported by another page of the renderer build, so the bundler split it off ' +
    'and links it first, out of the order the app imports it in. Build that page on its own (scripts/page-own-build.ts).'
  )
}

/** The app page's HTML in a written bundle. */
function appPage(bundle: Rollup.OutputBundle): string | null {
  const page = bundle['index.html']
  if (page?.type !== 'asset') return null
  return typeof page.source === 'string' ? page.source : new TextDecoder().decode(page.source)
}

/** Vite plugin: a production build fails when the app's page links any stylesheet but its own. */
export function appPageStylesheetGuard(): Plugin {
  return {
    name: 'aleph-app-page-stylesheet',
    apply: 'build',
    writeBundle(_options, bundle) {
      const html = appPage(bundle)
      if (html === null) {
        this.error('the renderer build wrote no index.html, so its stylesheets could not be checked')
        return
      }
      const problem = appPageStylesheetProblem(html)
      if (problem !== null) this.error(problem)
    },
  }
}
