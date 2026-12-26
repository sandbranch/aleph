# routers/

Purpose: The handlers of the instance's routes, one file for each group: each calls a service and shapes its answer, and holds no business logic.
Exports: `makeHandlers`, `Handlers`, `Services`, `RouteRequest`, `metaHandlers`, `handleHandlers`, `blockHandlers`, `peopleHandlers`.
Must not import: `packages/api/src/db`.
