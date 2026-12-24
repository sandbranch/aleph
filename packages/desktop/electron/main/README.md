# main/

Purpose: The Electron main process: the app clock's start in every process and thread, opening a workspace and its jobs, the windows and menus, preferences, the files of the workspace folder and the save, search and snapshot workers.
Exports: `restartingThread` and `rejectingThread` (the request threads' supervisor), `openWorkspaceIndex`, `writeWorkspaceFiles`, `readLocalState`, `loadConfig`, `firstRunOrg` and the entry points of the save, search and snapshot workers.
Must not import: `packages/desktop/src`, `packages/api`.
