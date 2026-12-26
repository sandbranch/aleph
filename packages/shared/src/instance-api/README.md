# instance-api/

Purpose: The instance's API, written once: the schema of every route, the errors, the generator of the public document and the typed client.
Exports: `apiSchemas` and the schemas, `ERROR_STATUS`, `ERROR_MESSAGES`, `INSTANCE_ROUTES`, `COMMON_ERRORS`, `RouteSpec`, `RouteName`, `openApiDocument`, `instanceClient`, `InstanceClient`, `RouteResult`.
Must not import: `@aleph/org`, `@aleph/embeddings`, `@aleph/identity`, `packages/api`, `packages/desktop`.
