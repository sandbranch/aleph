# Dependencies added since the gates went in

One line for each dependency a package or the root adds from stage CH1 on
(`docs/plans/code-health.md`): what it is, where it sits, and the reason it
earns its place. A session that adds a dependency adds its line in the same
commit. CH1's step 8 writes a script that fails when a `package.json` gains a
dependency with no line here. A name that is new to the registry, a lookalike
of a known one and an install script are the three things a line says
something about.

What a package held before CH1 is not listed. Its reasons are in the
package's own code and in `docs/spec.md`.

Every third-party package the desktop app includes, gathered into a build or
copied as a folder, has its licence text in the notices file the build writes
(`packages/desktop/scripts/third-party-notices.ts`, backlog #1872), which the
packaged app carries as a plain file in its `licenses` folder. A build that
includes a package with no licence file fails and names it. Its text then goes
in `packages/desktop/licenses/`, from the package's source repository or the
notice in its code, and the file is named in `SUPPLIED`.

All the tooling below is a root `devDependency`, version pinned: no package
ships any of it, and a tool's rules move between releases, so a bump is a
commit of its own that reads the new findings.

| Package | Version | Where | Reason | Install script |
| --- | --- | --- | --- | --- |
| `eslint` | 10.16.0 | root, dev | The lint gate (`eslint.config.mjs`). Raised from 9: version 9 reached end of life on 2026-08-06. | none |
| `@eslint/js` | 10.0.1 | root, dev | ESLint's recommended rule set, the base of the config. | none |
| `typescript-eslint` | 8.74.0 | root, dev | The TypeScript parser and the `strictTypeChecked` and `stylisticTypeChecked` sets, through the project service. | none |
| `eslint-plugin-sonarjs` | 4.2.3 | root, dev | Cognitive complexity and the duplicate-code and always-true-condition rules (a cherry-picked list in the config). | none |
| `eslint-plugin-unicorn` | 80.0.0 | root, dev | A cherry-picked list: Node's `node:` prefix, `structuredClone`, errors made with `new` and a message, TODOs that expire. | none |
| `eslint-plugin-react-hooks` | 7.1.1 | root, dev | `rules-of-hooks` and `exhaustive-deps`, the two checks of the renderer's effects. The newer compiler rules stay off. | none |
| `eslint-plugin-no-unsanitized` | 4.1.5 | root, dev | `innerHTML` and `insertAdjacentHTML` fed text that was not escaped. | none |
| `@eslint-community/eslint-plugin-eslint-comments` | 4.8.1 | root, dev | Every `eslint-disable` names its rule and gives a reason, and a block disable is closed again. | none |
| `@vitest/eslint-plugin` | 1.6.28 | root, dev | Weak tests: no assertion, a focused or disabled test, an `expect` with no matcher. The older `eslint-plugin-vitest` stops at ESLint 9. Its peer range asks for TypeScript 6 and marks the peer optional: it runs on the repo's 5.9. | none |
| `vitest` | ^4.1.12 | root, dev | Runs the tests of the gates themselves (`scripts/quality`), which sit outside every package. The same version the packages use, so the lockfile gains no new package. | none |
| `knip` | 6.50.0 | root, dev | The dead-code gate (`knip.json`): files, exports, types and dependencies nothing uses. | none |
| `dependency-cruiser` | 18.9.0 | root, dev | The architecture gate (`.dependency-cruiser.cjs`): CLAUDE.md's layering rules and the package direction as imports that may not exist, and cycles, with today's breaches in `.dependency-cruiser-known-violations.json`. Needs Node 22, 24 or 26 and later. | none |
| `jscpd` | 5.4.3 | root, dev | The duplication gate (`.jscpd.json`): a block written again beside its twin. Version 5 is a Rust binary in a per-platform package and has a clone baseline of its own. | none |
| `tsx` | 4.21.0 | root, dev | Runs the TypeScript scripts of the gates from the root (`pnpm check:ratchet`). The version the desktop, shared, api and site packages already use, so the lockfile gains no new package. | none |
| `@electron/fuses` | 1.8.0 | desktop, dev | Reads the fuses (Electron's burned-in switches) back from the packaged binary, for the packaged-app spec (`e2e/packaged-app.spec.ts`). Already in the lockfile under electron-builder at this version, so no new package. | none |
| `lefthook` | 2.2.4 | root, dev | The git hooks (`lefthook.yml`): the commit's checks and the commit message's ratchet rule. A Go binary in a per-platform optional package; one YAML file, parallel jobs and the staged files as a template. | postinstall: `node postinstall.js` runs `lefthook install`, which writes `pre-commit` and `commit-msg` into the checkout's `.git/hooks` |
| `prettier` | ^3.2.0 (3.8.1 locked) | root, dev | Held before CH1 with no config. Now `.prettierrc.json` and the format check of the commit hook (`scripts/quality/hooks/format-check.mjs`), which rewrites no file. | none |
| `@types/node` | 24.9.2 | root, dev | The Node types for the tsconfig of `packages/shared/scripts` and of the lint fixtures, which no package holds. The same version as the desktop package's. | none |
| `@vitest/coverage-v8` | 4.1.12 | desktop, org, shared, dev | Line coverage for the test audit (`docs/archive/test-audit.md`), from vitest's own provider at the installed vitest's version. Off unless a run passes `--coverage`; each package's `vitest.config.ts` holds the reporters. Already resolved at this version by the lockfile's vitest, so it adds the provider and its few istanbul packages. | none |
| `docx` | 9.16.2 | export, prod | Writes the Word file of the document view's export (`@aleph/export`'s `toDocx`, docs/plans/document-view.md, part 4): headings in Word's own styles, runs, links, a task's box. MIT, no install script, pure JavaScript; it brings `jszip`, `xml` and `nanoid`. Chosen over writing the zip and the XML by hand. | none |
| `jszip` | 3.10.1 | export, dev | Reads the .docx back in `@aleph/export`'s tests, to check the document's structure. The version `docx` already resolves, so the lockfile gains no new package. | none |
| `typescript` | ^5.4.0 | export, dev | The type check of `@aleph/export` (`pnpm typecheck`), the range every package of the repo holds; already in the lockfile, no new package. | none |
| `electron-updater` | 6.8.11 | `packages/desktop`, runtime | The update service (`electron/main/updates.ts`, `docs/plans/test-releases.md`): reads the releases repository's `latest-mac.yml`, downloads the zip and hands it to macOS's updater. It is the library electron-builder's own publish step writes its metadata for. The build never needs it to run: a dev build and the e2e runs leave it off. | none |
| `highlight.js` | ^11 | shared, prod | Colours code blocks and guesses the language of one whose header names none (`@aleph/shared/code-detect`), for the Mac renderer and the phone snapshot writer alike. Moved from the desktop package, which no longer lists it; the lockfile gains no new package. | none |
| `zod` | 4.6.7 | shared, prod | The schema language of the instance's API (N3's plan, D2): one schema gives the validation, the public document and the client's types. Already in the lockfile, with no dependency of its own. | none |
| `ajv` | 8.20.0 | api, dev | A second JSON Schema validator, independent of Zod, with which the contract test checks the instance's real answers against the committed document. Already in the lockfile. | none |
| `parse5` | 8.1.1 | api, dev | A real HTML parser, with which the page's tests check that text a stranger wrote adds no element or attribute. Raised from 7.3.0, which has a high advisory (GHSA-wp8c-jm64-5g84). Already in the lockfile. | none |
| `esbuild` | 0.28.2 | api, dev | Bundles the instance into the one file its container runs (N3's plan, D28). The version the lockfile already holds for the desktop's tooling. | postinstall: `node install.js` checks the binary of the platform's optional package |
