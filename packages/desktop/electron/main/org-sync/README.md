# org-sync/

Purpose: Keeping the org files and the index in step: loading a folder into the index, writing the files from the index, the phone's snapshot and what it carries for a page's relations, reload plans and the repairs a load makes.
Exports: `loadWorkspace`, `OrgWriter`, `buildSnapshot`, `LOAD_VERSION`, `renderFiles`, `convertSoleLinkWrappers`, `returningRows` (the rows a returning file brings back).
Must not import: `packages/desktop/electron/main/ipc`, `packages/desktop/electron/main/session`.
