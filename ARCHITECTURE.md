# Aleph's architecture

This page is for someone reading Aleph's code for the first time. It explains where a workspace's data lives, how the packages divide the work, and what happens to a word you type. [CLAUDE.md](CLAUDE.md) holds the rules every change follows, and each code folder's `README.md` says what belongs in it.

## What Aleph is

Aleph is an outliner for notes, and every line in it is a block. Any block can also be a page, a tag, a field, a saved search or a link to another block. The desktop app is built with Electron: its main process owns the data, and a React window draws it.

## Where the data lives

A workspace is a folder of Org files, and those files are the record of what the person wrote. They stay readable and editable in any text editor, and Emacs can show them much as Aleph does ([packages/emacs](packages/emacs/README.md)). Everything else Aleph keeps is either something it can rebuild from the files or a record the files can't hold.

| Store                | Where it's kept                                                                       | What it holds                                                                                | How it comes back if lost                                    |
| -------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| The Org files        | the workspace folder                                                                  | every block, with its place, its text and its properties                                     | nothing: they're the record                                  |
| The `.aleph/` copies | a hidden folder inside the workspace                                                  | the settings, the Graph's positions, image widths and the trash                              | each has a copy in the index, and the two agree at each open |
| The document         | the app's data folder, with each computer's log in the workspace's `.aleph/devices/`  | the same content in [Loro](https://loro.dev), with the record of which computer changed what | from the logs, or from the files when there are none         |
| The index            | a SQLite database in the app's data folder                                            | the same content, shaped for search, the outline and the Graph                               | a load of the files                                          |
| History              | a git repository in the app's data folder, with a bundle a month in `.aleph/history/` | every version of the files                                                                   | the bundles                                                  |

The workspace folder is meant to be synced by a service such as iCloud Drive or Dropbox. For that reason it never holds a `.git` folder, a lock file or a live database.

Four rules keep the files readable without the app:

1. Every block's heading carries a property drawer with a stable `:ID:`.
2. A line that only places a block somewhere else holds one bare link.
3. One heading in the whole folder owns each `:ID:`, and every other place links to it.
4. A change that would leave a file unreadable in plain Emacs needs a written reason before it's built.

## One workspace on several computers

Two computers can have the same workspace open and both edit it. Each computer records its edits as Loro operations in its own log inside the workspace folder. When the folder syncs, the other computer reads that log, merges the operations into its own document and writes the result into its index. Only one computer at a time writes the Org files, and it's the one you're using. An edit made on another computer reaches the files when that writer lands it. The code is in `packages/desktop/electron/main/document/`: `translator.ts` turns an edit into operations, `applier.ts` merges another computer's, and `role.ts` decides which computer writes.

## Two layers

| Layer               | What it holds                                                                | How the window reaches it                   |
| ------------------- | ---------------------------------------------------------------------------- | ------------------------------------------- |
| The private graph   | the Org files and their index, with no server and no account                 | the local data service, over Electron's IPC |
| The published graph | the blocks a person chooses to publish, each to be signed with their own key | an instance server, `packages/api`          |

Components and hooks never know which layer they're talking to. The published graph belongs to the roadmap's later phases. Today `packages/api` is a small Express server with a tRPC endpoint and a health check, and nothing deploys it yet.

## Where code goes

| Folder                               | What it holds                                                                                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/desktop/electron/main/`    | The index, the Org writer, the document, History, the services and IPC. The business logic lives in `services/`.                               |
| `packages/desktop/electron/preload/` | The one bridge between the window and the main process.                                                                                        |
| `packages/desktop/src/`              | The React window. Components draw and call hooks, hooks hold state, and `src/services/` is the window's data service and undo history.         |
| `packages/org/`                      | The Org parser and serializer, which are the file format's contract.                                                                           |
| `packages/shared/`                   | The types and rules the other packages share. A feature that crosses packages defines its types here first.                                    |
| `packages/export/`                   | The Markdown and Word writers.                                                                                                                 |
| `packages/embeddings/`               | The on-device model behind search by meaning and the related blocks a block shows.                                                             |
| `packages/api/`                      | The published graph's instance server.                                                                                                         |
| `packages/mobile/`                   | The iPhone app, in Swift. It reads a snapshot the desktop writes into `.aleph/`, and it leaves captures in the folder for the desktop to file. |
| `packages/emacs/`                    | An Emacs package that shows a workspace the way Aleph does.                                                                                    |

Components never touch data. A feature defines its types in `shared` first, then its service, then its hook, and its component last. Each code folder's `README.md` gives its purpose and the folders it must not import, and [docs/repo-map.md](docs/repo-map.md) lists the most-used functions of each area, so you can find one before writing it again.

## One component for every block

Every block is drawn by one component, `OutlineItem` (`packages/desktop/src/components/OutlineItem.tsx`). A context such as a field's value or a search's result adds a decoration to it, chosen by the block's kind. When a context seems to need a component of its own, the design needs changing first (CLAUDE.md, rule 10).

## What happens to a word you type

1. The keystroke goes to a hook in the window, which calls the window's data service in `packages/desktop/src/services/`. That service also keeps the undo history.
2. The data service sends the change over the preload bridge to a service in the main process. The service changes the index and records the edit in the document.
3. A moment later the writer lands the edit in the Org file (`electron/main/org-sync/`), and History keeps the new version.
4. Another computer with the workspace open picks the edit up from this computer's log and merges it.

## Further reading

- [CLAUDE.md](CLAUDE.md) has the rules every change follows, with the checks that hold them.
- [CONTRIBUTING.md](CONTRIBUTING.md) explains how to build, test and send a change.
- [docs/quality/gates.md](docs/quality/gates.md) describes each check the commit hook runs and how to fix what it flags.
- [docs/formats/snapshot-and-captures.md](docs/formats/snapshot-and-captures.md) describes the files the phone reads and writes.

CLAUDE.md also names longer documents under `docs/`: the engine's notes area by area, the spec, the roadmap and each feature's plan. Those live in a separate private repository, so their links won't open from a clone of this one.
