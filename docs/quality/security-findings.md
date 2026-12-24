# Security findings

CH0's security audit (`docs/plans/code-health.md`, CH0 step 1). Each finding
has a severity and, where it needs work, a backlog item. A finding of data
loss or code execution in what ships is filed critical.

## Done so far (2026-11-30)

### Secrets in the git history

gitleaks 8.30.1 (`gitleaks git . --redact`), every branch, 2,393 commits, 1.6 s.
Six hits, all false positives, none a secret:

| Commit | File | What it matched |
|---|---|---|
| 0d49ff7b | `packages/desktop/src/App.tsx:100` | a keyboard shortcut, `keys: 'Ctrl+Shift+Tab'` |
| 0d49ff7b | `packages/desktop/src/lib/action-catalog.ts:69` | a keyboard shortcut |
| a5467955 | `packages/desktop/src/lib/action-catalog.ts:20`, `:21` | keyboard shortcuts, `Mod+Shift+ArrowUp` and `…Down` |
| abb2de56 | `packages/desktop/scripts/fetch-model.mjs:26`, `:27` | SHA-256 checksums of the search model's tokenizer files |

The rule that matched them (`generic-api-key`) reads any `key`-named string
of high entropy. CH1's gitleaks gate allows these by fingerprint
(`.gitleaksignore`), so a new hit stands out.

### Known vulnerabilities in dependencies

`pnpm audit`, 1,122 dependencies. Of 88 advisories, 13 are in production
dependencies, and none of those is in the desktop app:

| Where | Critical | High | Moderate | Low | Ships to users today |
|---|---|---|---|---|---|
| `packages/desktop` (what the app bundles) | 0 | 0 | 0 | 0 | yes |
| `packages/api` (the published graph's server) | 1 | 4 | 5 | 1 | no: not deployed until phase 3 |
| `packages/site` (the website's build) | 0 | 1 | 0 | 1 | no: build time only |
| development tools (ESLint 9, Vitest 3, electron-builder, Babel, Turbo) | 2 | 31 | 34 | 8 | no |

- **`packages/api`**, the critical: `proxy-addr` 2.0.7 under Express 4.22.1,
  IP spoofing through an IPv4-mapped IPv6 trust subnet. The highs:
  `path-to-regexp` 0.1.12 and `body-parser` 1.20.4 under Express, `ws` 8.19.0
  under `@supabase/supabase-js`, `zod` 3.25.76. Severity for Aleph: none
  today, since the server runs nowhere; it must be clear before the server is
  deployed. Backlog: the item filed 2026-11-30 under Tests & tooling, phase 3.
  **Cleared on 2026-12-09** by ea0061ee7, whose overrides in the root
  `package.json` resolve each of them to a patched release, and the Supabase
  client went on 2026-12-08: `pnpm audit --prod` in `packages/api` finds
  nothing (checked 2026-12-23, backlog #119).
- **Development tools**, the two criticals: `tinypool` 1.1.1 under Vitest
  3.2.7, prototype pollution in a worker's options leading to code execution;
  exploitable only by code that already runs in the test process. Most of the
  rest clear with ESLint 10 (CH1's first step) and Vitest 4.1.11 or later.
  CH1's step 8 (`pnpm audit` and osv-scanner as a gate) starts from these
  counts; noted under its item.
- The desktop app's own runtime, Electron, is checked by the Electron part
  below.

## The call-site audit (2026-11-30)

Read by hand, at commit 9163fbcd: the Electron windows and protocols, the
builder's settings, every IPC channel (`ipc/registry.ts`, `ipc/index.ts`,
`capture-window.ts`), the preload, every external open, every path a file, a
link or the web names, every SQL string with `${…}` in it (about 150), every
HTML sink in the renderer, the MCP and the local API, `packages/api`,
`.env.example`, `docker-compose.yml` and the tracked files. Nothing was run:
each finding marked "by reading" waits for a test that reproduces it, which
its backlog item writes first.

| # | Severity | Where | In one line |
|---|---|---|---|
| S1 | critical | `electron/main/index.ts:249` | the window can be led to a web page, which then holds Aleph's whole bridge |
| S2 | high | `electron/main/keep-page.ts:161`, `:207` | Keep page loads a web page's HTML from a local file with the browser's checks off (fixed 2026-12-08) |
| S3 | medium | `electron/main/ipc/index.ts:473` | a click on an attachment runs it when it is a program (fixed 2026-12-08) |
| S4 | medium | `electron-builder.yml:54` | the packaged app keeps Electron's debug switches and runs without the hardened runtime |
| S5 | low | `electron/main/ipc/registry.ts:81` | what a window sends is used as sent; a past version's id reaches git as an argument |
| S6 | low | `electron/main/link-preview.ts:99`, `site-icons.ts:94` | a page can make Aleph read a local picture or a local-network address for its preview |
| S7 | low | `electron/main/services/assets.ts:91` | the attachments' gate reads a path by its letters, so a link inside `assets/` leads out (fixed 2026-12-08) |
| S8 | low | `index.html:17` | the window may open a socket to any host |
| S9 | low | `docker-compose.yml:21`, `:25` | the development database listens on every network with a fixed password |
| S10 | info | `electron/main/connections.ts:167`, `:209` | the local API's token check and body size |
| S11 | info | `electron/main/capture-window.ts:111`, `src/components/WebEmbed.tsx:135` | two more ways into S1, closed by its fix |
| S12 | info | `packages/api/src/index.ts:7` | the published graph's server has no auth or signature check yet |

### S1, critical: the window can be led to a web page, which then holds the bridge

**Fixed 2026-12-01 in 92304e2b** (`docs/engine.md`, The window's own page). The
reproduction found the drop route closed: Electron's `navigateOnDragDrop` is
off by default, and a link dropped on the sidebar, the title bar and the
quick-capture window left each on Aleph's page. Two other routes did
reproduce: a link the page follows loaded a web page into the main window, and
a web page loaded into a window answered the bridge's calls with the
workspace's path. The fix closes both in the main process and checks the
sender of every channel. The severity stands for the bridge, since a page that
reached a window held it whole, and the reachable routes were narrower than
this finding first read. The video players' sandbox is not yet checked
playing in the real app.

`electron/main/index.ts:249-252` handles a new window (a web address goes to
the browser) and nothing handles a navigation of the window itself: no
`will-navigate`, `will-redirect` or `web-contents-created` handler exists in
the main process. The renderer cancels a drop only over the outline
(`src/components/outliner/useFileDrop.tsx:230-232`). Chromium's default for a
link or a file dropped on a page that doesn't cancel it is to open it in that
window, and the preload (`index.ts:260-266`) runs in whatever page the window
holds. No handler in `ipc/index.ts` or `capture-window.ts` checks which page
sent a call (`event.senderFrame`).

What it means: you drag a link from a browser and let go over the sidebar.
The window becomes that web page, and the page can call everything Aleph's
own screens can: read and change every note, turn on the local API
(`aleph:set_connections`, `ipc/index.ts:713`), write a file into `assets/`
(`aleph:save_asset`, `:424`) and open it (`aleph:open_asset`, `:473`, see
S3), which runs a program. Data loss and code execution, from one stray drop
on a hostile page. By reading; no run has reproduced the drop yet.

Fix: one `app.on('web-contents-created')` handler that refuses every
navigation and redirect away from the app's own page and gives every window a
window-open handler (the quick capture window has none, S11); a check in the
IPC registration that the sender's frame is the app's own page; a drop and
dragover cancelled on the whole document; a `sandbox` attribute on the
players' frames (S11). An e2e spec drops a link on the sidebar and checks the
window still shows Aleph. Backlog: `01a22dc3-065f`, App & settings, critical.

### S2, high: Keep page folds a web page with the browser's checks off

**Fixed 2026-12-08** (macedotavares/aleph-backlog#120). The test page
(`e2e/keep-page.spec.ts`, the copy that runs none of its code) reproduced the
file read on the old build: a stylesheet and an image naming a `file:`
address put that file's text into the kept copy, once as a `<style>` and once
as an image's data. Its handler and its frame, which read the same file and
send it to the page's server, sent nothing in that run, so the handler's run
stays unconfirmed. The fix goes past the one below: the second window is gone.
The live window, with every check on, copies what the page drew into a tree
that is never attached, so nothing in it loads or runs, and takes out its
scripts, frames, plugins, `<base>`, meta refresh and policies, every `on…`
handler and `srcdoc`, then puts a `Content-Security-Policy` meta tag with
`script-src 'none'` first in its head (`drawnScript`). The main process reads
each stylesheet and image the copy names through `net.fetch`, only when
`pageNamedAddress` (S6) allows it: http(s), and no local or private host but
the page's own (`foldDrawn`). The estimate's image sizes take the same check.
`aleph:keep_page` and `aleph:keep_page_estimate` already refused an address
that isn't http(s) before any window loads it (S5). Held by
`electron/main/keep-page.test.ts` and the e2e above.

Keep page's copy loads the page twice (`electron/main/keep-page.ts`). The
first window runs the page with every check on. What it drew (`DRAWN`,
`:161-168`) loses its scripts and `<base>` and nothing more, and is written to
a temporary file and loaded in a second window with `webSecurity: false`
(`:205-207`). That window's guard against scripts is a request filter for
script files and a `script-src 'none'` header set on web responses
(`:52-57`); a page loaded from a local file gets no web response, so the
header most likely never lands (to confirm with the test page). Inline handlers (`<img onerror=…>`) and frames
(`<iframe srcdoc=…>`) survive into that load, and the handlers are removed
only by `FOLD` (`:109`), after the page has loaded.

What it means: a page you keep could carry a handler that runs as a local
file with the checks off, reads a file on the Mac (a key in `~/.ssh`, for
example) and sends it to its own server. With no script at all, a page that
names `file:///…` as a stylesheet or an image has that file read by `FOLD`
(`:96-108`) and its contents written into the kept copy in `assets/`, which
syncs. By reading; the handler's run needs a test page to confirm.

Fix: in `DRAWN`, remove every `on…` attribute, `iframe`, `frame`, `object`,
`embed`, `srcdoc` and meta refresh, and put a `Content-Security-Policy` meta
tag with `script-src 'none'` first in the head; in `FOLD`, refuse any
stylesheet or image address that isn't http(s). Better still, keep
`webSecurity` on and fetch the stylesheets and images through the main
process's `net.fetch` with the same check. `aleph:keep_page` and
`aleph:keep_page_estimate` (`ipc/index.ts:556`, `:564`) check the address is
http(s) before any window loads it.

Backlog: `01a22dc3-0667`, Outliner.

### S3, medium: a click on an attachment runs it when it is a program (fixed 2026-12-08)

`aleph:open_asset` (`electron/main/ipc/index.ts:473-476`) hands any file in
`assets/` to `shell.openPath`. One click on a file chip opens it
(`src/components/OutlineItem.tsx:2811`, `:2844`, `:3503`,
`src/components/FileNodePage.tsx:103`). A `.command`, `.terminal`, `.sh`
script or an `.app` bundle runs. Files reach `assets/` from the folder's sync,
a workspace someone else made, or a kept page, and Aleph writes its own
copies with no quarantine mark, so macOS asks nothing.

Fix: for a program (a bundle, a file with the execute bit, or one of the
script and installer kinds macOS runs), show it in Finder (`showItemInFolder`)
or ask first in Aleph's words; resolve the path's real target first (S7).

Backlog: `01a22dc3-066b`, Outliner, with S7.

Fixed 2026-12-08 (backlog #121): `isProgram` in `electron/main/services/asset-program.ts`
(a folder or bundle, the execute bit, or a script, installer or launcher
extension, read through links) makes `aleph:open_asset` show the file in the
file manager and never open it. No prompt and no new words. Tests:
`asset-program.test.ts`, `e2e/open-program.spec.ts`.

### S4, medium: Electron's debug switches stay on in the packaged app

`electron-builder.yml` sets no `electronFuses`, and the Mac build runs with
`hardenedRuntime: false` (`:96`) under an ad-hoc signature (`:90`). The fuses
for `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and `--inspect` stay on, the
`app.asar` isn't checked against the signature, and the app loads code from
outside it. Any program already on the Mac can start Aleph's binary as plain
Node, or with a debugger attached, and act with what macOS granted Aleph
(its location, its folders). The MCP's command depends on
`ELECTRON_RUN_AS_NODE` (`electron/main/connections.ts:73`), so that one fuse
stays on until the command runs another way.

Fix: `electronFuses` in the builder's config: `enableNodeOptionsEnvironmentVariable`
and `enableNodeCliInspectArguments` off, `enableEmbeddedAsarIntegrityValidation`
and `onlyLoadAppFromAsar` on, `enableCookieEncryption` on; `runAsNode` off once
the MCP's command no longer needs it. The hardened runtime comes with the
Developer ID (R1). CH1's packaged-app spec (step 8) reads the fuses back.

Backlog: `01a22dc3-067b`, Tests & tooling.

### S5, low: what a window sends is used as sent

Every channel in `electron/main/ipc/registry.ts` reads its arguments through
`a()` (`:81-83`), a cast with no check, and the app-level channels in
`ipc/index.ts` do the same for a folder (`aleph:open_workspace_dir`,
`aleph:create_workspace`, `:370-375`), a connection switch (`:713`) and the
rest. On its own this is safe: only Aleph's own page can call them. It turns
S1 from a bad bug into a total one. One case is sharper: `history_open`'s
`commit` (`registry.ts:387`) reaches `git ls-tree` and `git rev-list` as a
bare argument (`electron/main/history/workspace-history.ts:676`, `:688`,
through `history/version-indexes.ts:35`), so a value that starts with `-` is
read by git as an option.

Fix: a commit is 40 hexadecimal characters, checked in `openVersion`, with
`--end-of-options` before it in both git calls; a schema in `@aleph/shared`
for each channel that takes a folder, a path, an address or a commit, checked
where the registry dispatches.

**Fixed 2026-12-03** (backlog #123, `docs/engine.md`, The window's own page): the
checks are in `packages/shared/src/ipc-arguments.ts`, run in `ipc/guard.ts` and
`ipc/registry.ts`; `openVersion` takes a 40-character id alone and both git calls
carry `--end-of-options`. The connection switch (`aleph:set_connections`, two yes-or-no values) and the
channels that take ids of blocks are left as sent: they reach no path, address or
git argument.

Backlog: `01a22dc3-0680`, App & settings.

### S6, low: a page can make Aleph read a local picture for its preview

A link's preview fetches the image the page names (`og:image`,
`electron/main/link-preview.ts:96-99`), and a site's icon the icons its front
page names (`electron/main/site-icons.ts:94`, `:129-130`), resolved against
the page with no check of the scheme. Electron's `net.fetch` reads `file:`
addresses. A page whose `og:image` names a picture on the Mac has Aleph read it
and show it in the card; a page can also make Aleph ask an address on the
local network (a router's page). Nothing read leaves the Mac.

Fix: refuse any resolved address that isn't http(s), and any host on the
loopback or a private network, in both readers.

Fixed 2026-12-08 (backlog 124): `pageNamedAddress` in `electron/main/web-read.ts`
resolves the address a page names and returns null unless it is http or https
and its host is no loopback, link-local or private-network one (10/8,
172.16/12, 192.168/16, 169.254/16, localhost, ::1, fc00::/7, fe80::/10, and
IPv4-mapped forms). Both readers use it (`link-preview.ts`, `site-icons.ts`).
A picture on the page's own host is allowed, since the page was reached there
(the icon tests' stand-in server is a local one). Held by `web-read.test.ts`
and a case in each reader's test. Not covered: a public name that resolves to
a private address, and a redirect that leads there.

Backlog: `01a22dc3-0684`, Outliner.

### S7, low: the attachments' gate reads a path by its letters (fixed 2026-12-08)

`resolveAssetPath` (`electron/main/services/assets.ts:91-96`) normalises the
path and checks it starts with `assets/`, which holds against `../`. A
symbolic link inside `assets/` passes and leads wherever it points: the
`aleph-asset:` handler (`electron/main/index.ts:494-506`) serves its target,
and S3 opens it. A link can arrive by a sync tool that keeps links.

Fix: compare the real paths (`realpathSync`) of the file and of `assets/`.
Backlog: `01a22dc3-066b`, with S3.

Fixed 2026-12-08 (backlog #121): `resolveAssetPath` compares the real path of an
existing file with that of `assets/` and refuses a link that leads out
(`asset-program.test.ts`).

### S8, low: the window may open a socket to any host (fixed 2026-12-08)

The window's Content-Security-Policy (`index.html:17`) allows `connect-src
ws:` with no host, which only the development server's reload needs. Fix:
`ws://localhost:*` in development and nothing in the packaged app.

Fixed 2026-12-08 (backlog 125): `scripts/packaged-csp.ts`, a renderer plugin
in `electron.vite.config.ts`, takes `ws:` out of the page's policy in a
production build. The development build keeps `ws:` for its reload, and
`e2e/packaged-app.spec.ts` holds the packaged policy to the three other
sources.

Backlog: `01a22dc3-0688`, App & settings.

### S9, low: the development database listens on every network (fixed 2026-12-08)

`docker-compose.yml` publishes Postgres as `5432:5432` (`:21`), so on every
network the computer joins, with the fixed password `aleph_dev` (`:25`). It
runs only for the published graph's development (phase 3). Fixed 2026-12-08
(backlog 126): the port is published as `127.0.0.1:5432:5432`, and the
password is `${POSTGRES_PASSWORD:?…}`, read from `.env` with no default in the
committed file. Compose refuses to start without it, and `.env.example` names
the variable. Nothing else in the repository holds the password or the URL.

Backlog: `01a22dc3-068d`, Tests & tooling, phase 3.

### S10, info: the local API's token check

The MCP's socket and the local API (`electron/main/connections.ts`) are off
until turned on, bind to `127.0.0.1` (`:237`) or a socket in app data, and
check a 24-byte random token before anything else (`:156`, `:201`). A web page
can't call the API, since it can't send the `Authorization` header to another
origin without a preflight the API never answers. Two small things: the
token is compared with `===` (`:167-170`), where `timingSafeEqual` is the
habit, and a request's body has no size cap (`:207-209`), though only a
caller with the token gets that far. The token sits in plain text in the
preferences and in the MCP's configuration, which is how such tokens work.
No backlog item.

### S11, info: two more ways into S1

The quick capture window (`electron/main/capture-window.ts:111-131`) has no
window-open handler, and the video players' frames
(`src/components/WebEmbed.tsx:135-141`) have no `sandbox` attribute, so a
click in a player can lead the window elsewhere. S1's fix covers both.

### S12, info: the published graph's server is a stub

`packages/api` answers `/health` and one tRPC query (`src/index.ts`,
`src/routers/blocks.ts`). CLAUDE.md's rule 5 (a signature checked before any
block is stored) has nothing to guard yet. Phase 3 builds it; its first
deploy waits for the dependency item above.

### Checked and found sound

- **The windows.** Every app window (`index.ts:260-266`, the quick capture
  window through `windowOptions`, `:589`) runs with `contextIsolation`, no
  Node and the sandbox; web security is on; no `webview` tag. Keep page's
  live window (`keep-page.ts:34-43`, `:177-185`) has its own in-memory
  session, no preload, every permission and download refused, no pop-up, and
  Readability runs in an isolated world.
- **The protocols.** `aleph-asset:` serves only `assets/` (S7 aside);
  `aleph-map:` answers only the three shapes `pieceOf` parses
  (`map/map-pieces.ts:84-106`).
- **The preload.** It exposes named functions only, never `ipcRenderer`
  itself; the generic `aleph:invoke` refuses a channel the registry doesn't
  hold (`ipc/index.ts:280-281`).
- **External opens.** `openUrl` opens http(s) alone (`workspace.ts:207-213`);
  the new-window handler does the same (`index.ts:249-252`); the menu's and
  Location settings' addresses are fixed (`menu.ts:135`,
  `ipc/index.ts:648`); a workspace's folder is shown only when it is on the
  recent list (`workspace.ts:104-108`); `aleph://` links carry a block's id
  and nothing else (`url-scheme.ts:43-52`).
- **Child processes.** `execFile` with argument lists and no shell
  (`platform.ts`, `history/git.ts`); S5's git option is closed.
- **Paths.** An attachment's name loses its separators, leading dots and
  brackets (`services/assets.ts:16-27`); the folder's files come from a walk
  of the folder by the layout's names; the staged write's list lives in app
  data.
- **SQL.** About 150 strings with `${…}` in the main process: each one
  interpolates a constant, a table name from the code, a list of `?`, a
  number through `Math.floor`, or an operator from a fixed switch
  (`services/search.ts:995-1013`, `originSql` at `:1684-1691`). Every value is
  bound. No finding.
- **HTML.** The sinks (`OutlineItem.tsx:4210`, `GroupHead.tsx:83`,
  `PillWidget.tsx:535`, `editor-dom.ts:168`, `:179`, `:353`,
  `useEditLinkLabel.ts:44`) take HTML built by `render-links.ts`, whose
  builders escape every text and every double-quoted attribute
  (`escapeHtml`, `:9-11`). Previews arrive as data, drawn by React. pdf.js is
  6.4, past the font fix of 4.2.67.
- **Secrets in the tree.** `.env.example` holds names with empty values; a
  search of every tracked file for key, token and private-key shapes finds
  none. The fixtures and the load corpus were searched for secrets only;
  whether they hold text from real notes is the sweep CLAUDE.md names.

## The Electronegativity scan (2026-12-08)

The one scan `docs/plans/code-health.md` decides on (decision 6), run from a
cloud session for macedotavares/aleph-backlog#1434. Electronegativity 1.10.3
(Doyensec, last released 2023-03), installed outside the repository, with
`-e 44.3.0`. It ran twice: over the desktop's shipped source (`electron/`,
`src/`, `index.html`, `package.json`, the tests left out, 931 files) and over
the packaged `app.asar` of main at cb55c8d with the day's commits on top. Both
gave the same findings, 14 in the source. **None is a new finding:** each is the
tool not following a setting, or a case the code and its tests already hold.

| Check | Where | Why it is no finding |
|---|---|---|
| `CONTEXT_ISOLATION_JS_CHECK`, `SANDBOX_JS_CHECK` (high, medium) | `electron/main/index.ts:187`, `capture-window.ts:112` | The settings come from the constant `WEB_PREFERENCES` (`index.ts:279`), which the capture window takes through `windowOptions`. The tool reads only an object literal. The packaged-app spec checks each window at run time (test 1). |
| `AUXCLICK_JS_CHECK` (medium), three windows | `index.ts:187`, `capture-window.ts:112`, `keep-page.ts:241` | A middle click asks for a new window, and every window refuses one: the guard of `window-guard.ts` for the app's windows (a web address goes to the browser), `setWindowOpenHandler(… 'deny')` for Keep page's. |
| `OPEN_EXTERNAL_JS_CHECK` (medium, tentative), four calls | `window-guard.ts:15`, `:21`, `workspace.ts:224`, `ipc/index.ts:682` | The first three open http(s) alone (`isWebAddress`, `navigationVerdict`, `openUrl`'s scheme check); the fourth opens the constant `LOCATION_SETTINGS_URL`. ESLint's `aleph/no-open-external` freezes the same four. |
| `PROTOCOL_HANDLER_JS_CHECK` (medium, tentative) | `url-scheme.ts:39` | An `aleph://` link reaches the window only as the id `parseBlockUrl` takes from `aleph://id/<one segment>`; anything else is dropped. |
| `CSP_GLOBAL_CHECK` (low) | `index.html:15` | `'unsafe-inline'` in `style-src` alone, which the packaged-app spec allows there and nowhere else. The source page's `ws:` is the development build's: the packaged page's `connect-src` is `'self' aleph-asset: aleph-map:` (S8). |
| `AVAILABLE_SECURITY_FIXES_GLOBAL_CHECK` (informational) | `package.json` | The tool's release list stops before Electron 44 ("Unknown Electron release"), so it can't say. `pnpm audit:osv` lists Electron's own advisories. |

The tool is not kept: it is unmaintained, and the packaged-app spec checks the
windows' settings in the build itself.
