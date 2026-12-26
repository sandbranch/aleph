# migrations/

Purpose: The instance's schema changes after the baseline, forward-only, and the run that brings a database up to date.
Exports: `runMigrations`, `MIGRATIONS`, `DATABASE_VERSION`.
Must not import: `packages/api/src/routers`, `packages/api/src/services`, `packages/desktop`.
