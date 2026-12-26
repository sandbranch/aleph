# http/

Purpose: The adapter between Node's HTTP server and the route table: matching, limits, JSON in and out.
Exports: `makeRequestHandler`, `decoded`, `readJsonBody`, `sendJson`, `sendBytes`, `sendError`, `sendHtml`, `sendPreflight`, `Pages`, `PageAnswer`.
Must not import: `packages/api/src/db`, `packages/desktop`.
