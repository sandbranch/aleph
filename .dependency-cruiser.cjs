// The architecture gate (docs/plans/code-health.md, CH1 step 3): CLAUDE.md's
// architectural rules 1, 2 and 3 and the package direction, written as imports
// that may not exist. `pnpm depcruise` runs it with `--ignore-known`: what
// already broke a rule on the day the gate went in is listed in
// `.dependency-cruiser-known-violations.json`, and anything new fails.
// Delete an entry when its import goes. The baseline (`pnpm quality:baseline`)
// runs it without `--ignore-known`, so its counts include the known ones.
//
// A shipped file is one outside the tests, the harnesses and the helpers they
// share: only shipped code answers to the layering. The tests may reach across.
const pkg = (name) => `^packages/${name}/`
const TEST = '(\\.(test|spec)\\.tsx?$|/(e2e|audit|test-support|test)/|/test-[^/]*$)'
const shipped = { pathNot: TEST }
const apps = ['desktop', 'api', 'embeddings', 'org'].map(pkg)

module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'A cycle of imports: neither file can be read, tested or moved without the other.',
      from: {},
      to: { circular: true },
    },

    // Rule 1 and rule 2, the desktop package: who may import whom.
    {
      name: 'renderer-not-main',
      severity: 'error',
      comment: 'Rule 1 and 2: the renderer (src) reaches the main process through the preload bridge, never by import.',
      from: { path: '^packages/desktop/src/', ...shipped },
      to: { path: '^packages/desktop/electron/' },
    },
    {
      name: 'main-not-renderer',
      severity: 'error',
      comment: 'Rule 2: the main process (electron) never imports the renderer.',
      from: { path: '^packages/desktop/electron/', ...shipped },
      to: { path: '^packages/desktop/src/' },
    },
    {
      name: 'preload-stands-alone',
      severity: 'error',
      comment: 'The preload runs sandboxed, as one CommonJS file: it imports shared types and nothing from the main process or the renderer.',
      from: { path: '^packages/desktop/electron/preload/' },
      to: { path: ['^packages/desktop/electron/main/', '^packages/desktop/src/'] },
    },
    {
      name: 'components-not-services',
      severity: 'error',
      comment: 'Rule 1 and 2: a component renders and calls hooks. The renderer data service (src/services) is reached by hooks.',
      from: { path: '^packages/desktop/src/components/', ...shipped },
      to: { path: '^packages/desktop/src/services/', pathNot: TEST },
    },
    {
      name: 'components-not-ipc',
      severity: 'error',
      comment: 'Rule 1: a component never touches data. src/lib/ipc.ts is the bridge to the main process, called by the data service and the hooks.',
      from: { path: '^packages/desktop/src/components/', ...shipped },
      to: { path: '^packages/desktop/src/lib/ipc\\.ts$' },
    },
    {
      name: 'hooks-not-components',
      severity: 'error',
      comment: 'Rule 2: a hook is the bridge between a component and a service. It imports no component.',
      from: { path: '^packages/desktop/src/hooks/', ...shipped },
      to: { path: '^packages/desktop/src/components/', pathNot: TEST },
    },
    {
      name: 'services-not-ui',
      severity: 'error',
      comment: 'Rule 2: the renderer data service holds no UI. It imports no component and no hook.',
      from: { path: '^packages/desktop/src/services/', ...shipped },
      to: { path: ['^packages/desktop/src/components/', '^packages/desktop/src/hooks/'], pathNot: TEST },
    },
    {
      name: 'main-services-not-ipc',
      severity: 'error',
      comment: 'Rule 2: the main process\'s services hold the business logic. The IPC registry calls them; they never call it.',
      from: { path: '^packages/desktop/electron/main/services/', ...shipped },
      to: { path: '^packages/desktop/electron/main/ipc/' },
    },
    {
      name: 'main-folders-not-ipc-files',
      severity: 'error',
      comment:
        "Rule 2: an IPC file beside the main process's folders (`identity-ipc.ts`, `update-ipc.ts`) calls into a folder, and no folder calls it. The README rules hold the `ipc/` folder; this holds the files.",
      from: { path: '^packages/desktop/electron/main/[^/]+/', ...shipped },
      to: { path: '^packages/desktop/electron/main/[^/]+-ipc\\.ts$' },
    },

    // Rule 2, the instance server.
    {
      name: 'routers-not-db',
      severity: 'error',
      comment: 'Rule 2: a router routes. Its handlers call service functions and never the database.',
      from: { path: '^packages/api/src/routers/', ...shipped },
      to: { path: '^packages/api/src/db/' },
    },
    {
      name: 'api-services-not-routers',
      severity: 'error',
      comment: 'Rule 2: a service holds the business logic. The routers call it; it never calls them.',
      from: { path: '^packages/api/src/services/', ...shipped },
      to: { path: '^packages/api/src/routers/' },
    },

    // Rule 3 and the package direction: shared <- org <- desktop and api.
    {
      name: 'shared-imports-no-package',
      severity: 'error',
      comment: 'Rule 3: shared is the root. The types and the constants are the contract, and shared imports no other package.',
      from: { path: pkg('shared'), ...shipped },
      to: { path: apps },
    },
    {
      name: 'org-imports-only-shared',
      severity: 'error',
      comment: 'Package direction: org (the format contract) imports shared and nothing else.',
      from: { path: pkg('org'), ...shipped },
      to: { path: [pkg('desktop'), pkg('api'), pkg('embeddings')] },
    },
    {
      name: 'embeddings-imports-only-shared',
      severity: 'error',
      comment: 'Package direction: embeddings imports no app package.',
      from: { path: pkg('embeddings'), ...shipped },
      to: { path: [pkg('desktop'), pkg('api'), pkg('org')] },
    },
    {
      name: 'api-desktop-apart',
      severity: 'error',
      comment: 'Two layers: the server never imports the client.',
      from: { path: pkg('api'), ...shipped },
      to: { path: [pkg('desktop'), pkg('embeddings')] },
    },
    {
      name: 'desktop-not-api',
      severity: 'error',
      comment: 'Two layers: the client reaches the server through its HTTP API, never by import.',
      from: { path: pkg('desktop'), ...shipped },
      to: { path: [pkg('api')] },
    },

    {
      name: 'source-not-test',
      severity: 'error',
      comment: 'Shipped code never imports a test or a test helper.',
      from: { path: '^packages/[^/]+/(src|electron)/', ...shipped },
      to: { path: '(\\.test\\.tsx?$|/test-support/|\\.spec\\.ts$)' },
    },
    // The three-line README in each code folder names what it must not import (docs/quality/gates.md, Finding what exists).
    ...require('./docs/quality/readme-rules.json').flatMap(({ folder, forbids }) =>
      forbids.map((to) => ({
        name: `readme:${folder}->${to}`,
        severity: 'error',
        comment: `${folder}/README.md says this folder and its sub-folders do not import ${to}.`,
        from: { path: `^${folder}/`, ...shipped },
        to: { path: `^${to}/` },
      })),
    ),
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(node_modules|dist|out|release|build|test-results|eval-results|\\.astro|fixtures)/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'packages/desktop/tsconfig.node.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types'],
    },
    skipAnalysisNotInRules: true,
  },
}
