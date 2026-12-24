// Backlog #1865: the app's built page links one stylesheet, its own. The
// build check (`appPageStylesheetGuard`, in the renderer's plugins) reads the
// page the production build writes; these cases hold what it reads in it.
import { describe, expect, it } from 'vitest'
import { appPageStylesheetGuard, appPageStylesheetProblem, linkedStylesheets } from './app-page-stylesheet'

// The page as the build wrote it with the plain page as a second entry: the
// stylesheet both pages imported, split off and linked ahead of the app's.
const SPLIT = [
  '<script type="module" crossorigin src="./assets/index-a1.js"></script>',
  '<link rel="modulepreload" crossorigin href="./assets/tokens-b2.js">',
  '<link rel="stylesheet" crossorigin href="./assets/tokens-c3.css">',
  '<link rel="stylesheet" crossorigin href="./assets/index-d4.css">',
].join('\n')

// The page as the build writes it with the app as its only entry.
const OWN = [
  '<link rel="icon" type="image/svg+xml" href="/aleph.svg" />',
  '<script type="module" crossorigin src="./assets/index-a1.js"></script>',
  '<link rel="stylesheet" crossorigin href="./assets/index-d4.css">',
].join('\n')

describe("the app page's stylesheets", () => {
  it('lists the stylesheets a page links, in the order it loads them, and nothing else it links', () => {
    expect(linkedStylesheets(SPLIT)).toEqual(['./assets/tokens-c3.css', './assets/index-d4.css'])
    expect(linkedStylesheets(OWN)).toEqual(['./assets/index-d4.css'])
  })

  it('finds no problem in a page that links its own stylesheet alone', () => {
    expect(appPageStylesheetProblem(OWN)).toBeNull()
  })

  it('names the stylesheet another page shares, linked ahead of the app’s', () => {
    const problem = appPageStylesheetProblem(SPLIT)
    expect(problem).toContain('links 2 stylesheets (./assets/tokens-c3.css, ./assets/index-d4.css)')
  })

  it('takes a page that links no stylesheet for a problem too', () => {
    expect(appPageStylesheetProblem('<script src="./a.js"></script>')).toContain('links 0 stylesheets (none)')
  })

  it('runs for a production build alone', () => {
    expect(appPageStylesheetGuard().apply).toBe('build')
  })
})
