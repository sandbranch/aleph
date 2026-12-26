# db/

Purpose: The instance's database: the schema, its forward-only migrations, and the one file that holds SQL.
Exports: `openDatabase`, `makeStore`, `Store`, `runMigrations`, `DATABASE_VERSION`, `BASELINE_SCHEMA`.
Must not import: `packages/api/src/routers`, `packages/api/src/services`, `packages/desktop`.
