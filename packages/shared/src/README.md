# src/

Purpose: The contract every package shares: block types, ids, constants and the plain-text helpers (words, links, dates, outline edits) that need no runtime beyond JavaScript.
Exports: `newBlockId`, `present`, the app's one clock (`now`, `nowDate`), the block and view types, the id and time helpers, `contentToPlainText`, `searchWords`, `parseOutlineText`, and the formula language through the package entry.
Must not import: `@aleph/org`, `@aleph/embeddings`, `packages/api`, `packages/desktop`.
