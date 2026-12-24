# Repo map

The most-imported exported symbols of each area, so a session finds what exists before writing it again.
Generated: `pnpm repo-map` writes this file from the source, and the commit hook refreshes it; do not edit it by hand.
A number is the count of source files that import the symbol, chasing `export *` and named re-exports, plus the files that use it as `ns.name` through `import * as ns`.
Not counted: tests, a default import, a dynamic `import()` and the `.astro` files, which are not read. A symbol nobody imports is left out.
For signatures, run `pnpm find-similar <words>` (by name, by signature, or `--like <file>`).
For what a folder is for and what it must not import, read the folder's `README.md`.

## packages/shared

Showing 50 of 896, most imported first.

- `present` (function) packages/shared/src/present.ts, 268 files
- `now` (function) packages/shared/src/clock.ts, 124 files
- `BlockWithPlacement` (interface) packages/shared/src/types/block.ts, 106 files
- `LIBRARY_BLOCK_ID` (const) packages/shared/src/constants/index.ts, 91 files
- `TAGS_BLOCK_ID` (const) packages/shared/src/constants/index.ts, 85 files
- `DAYS_BLOCK_ID` (const) packages/shared/src/constants/index.ts, 53 files
- `PROPERTIES_BLOCK_ID` (const) packages/shared/src/constants/index.ts, 44 files
- `FAVORITES_BLOCK_ID` (const) packages/shared/src/constants/index.ts, 43 files
- `CODE_KIND` (const) packages/shared/src/types/block.ts, 38 files
- `Block` (interface) packages/shared/src/types/block.ts, 35 files
- `FORMULA_KIND` (const) packages/shared/src/types/block.ts, 35 files
- `newBlockId` (function) packages/shared/src/block-id.ts, 35 files
- `PrimitiveType` (type) packages/shared/src/types/block.ts, 32 files
- `FIELDS_KIND` (const) packages/shared/src/types/block.ts, 30 files
- `FormulaValue` (type) packages/shared/src/types/formula.ts, 28 files
- `SearchQuery` (interface) packages/shared/src/types/search.ts, 28 files
- `contentToPlainText` (function) packages/shared/src/row-text.ts, 28 files
- `nowDate` (function) packages/shared/src/clock.ts, 28 files
- `FormulaOptions` (interface) packages/shared/src/types/formula.ts, 27 files
- `displayTagName` (function) packages/shared/src/tag-name.ts, 26 files
- `ANCHOR_BLOCK_IDS` (const) packages/shared/src/constants/index.ts, 25 files
- `KeptFormula` (type) packages/shared/src/types/formula.ts, 25 files
- `ROOT_BLOCK_ID` (const) packages/shared/src/constants/index.ts, 25 files
- `BlockKind` (type) packages/shared/src/types/block.ts, 24 files
- `BlockView` (interface) packages/shared/src/types/view.ts, 23 files
- `Placement` (interface) packages/shared/src/types/block.ts, 23 files
- `TaskState` (type) packages/shared/src/types/block.ts, 23 files
- `formatOrgLink` (function) packages/shared/src/org-label.ts, 23 files
- `TEMPLATE_KIND` (const) packages/shared/src/types/block.ts, 22 files
- `PropertyDefinition` (interface) packages/shared/src/types/block.ts, 21 files
- `AncestorEntry` (interface) packages/shared/src/types/ancestor.ts, 18 files
- `BlockProperty` (interface) packages/shared/src/types/block.ts, 17 files
- `ChangeSet` (interface) packages/shared/src/types/change-set.ts, 17 files
- `HOME_BLOCK_ID` (const) packages/shared/src/constants/index.ts, 17 files
- `MONTH_NAMES` (const) packages/shared/src/day-label.ts, 17 files
- `OPTIONS_KIND` (const) packages/shared/src/types/block.ts, 17 files
- `ValuesMode` (type) packages/shared/src/types/block.ts, 16 files
- `ERRORS` (const) packages/shared/src/formula/values.ts, 15 files
- `PublicKeyHex` (type) packages/shared/src/types/identity.ts, 15 files
- `ReferenceEntry` (interface) packages/shared/src/types/block.ts, 15 files
- `canonicalTagName` (function) packages/shared/src/tag-name.ts, 15 files
- `labelOf` (function) packages/shared/src/row-text.ts, 15 files
- `FormulaResult` (type) packages/shared/src/types/formula.ts, 14 files
- `calendarLabel` (function) packages/shared/src/calendar-names.ts, 14 files
- `GraphSnapshot` (interface) packages/shared/src/types/snapshot.ts, 13 files
- `QUOTE_KIND` (const) packages/shared/src/types/block.ts, 13 files
- `FieldAddress` (interface) packages/shared/src/types/block.ts, 12 files
- `ListWindow` (interface) packages/shared/src/types/list-window.ts, 12 files
- `WorkspaceStatus` (interface) packages/shared/src/types/workspace.ts, 12 files
- `hostTimeZone` (function) packages/shared/src/time-zone.ts, 12 files

## packages/org

Showing 40 of 125, most imported first.

- `flattenOrgLabel` (function) packages/org/src/links.ts, 20 files
- `HOME_FILE` (const) packages/org/src/folder.ts, 11 files
- `OrgBlock` (interface) packages/org/src/types.ts, 11 files
- `namedByLayout` (function) packages/org/src/folder.ts, 10 files
- `indexToKey` (function) packages/org/src/position.ts, 9 files
- `joinFolder` (function) packages/org/src/folder.ts, 9 files
- `ANCHOR_IDS` (const) packages/org/src/types.ts, 8 files
- `parsePlacementLine` (function) packages/org/src/links.ts, 8 files
- `parse` (function) packages/org/src/parse.ts, 6 files
- `LIBRARY_DIR` (const) packages/org/src/folder.ts, 5 files
- `SerializeData` (interface) packages/org/src/serialize-types.ts, 5 files
- `normalizeNote` (function) packages/org/src/note.ts, 5 files
- `parseSolePlacementHeading` (function) packages/org/src/links.ts, 5 files
- `yearFile` (function) packages/org/src/folder.ts, 5 files
- `ANCHOR_FILE` (const) packages/org/src/folder.ts, 4 files
- `FragmentNode` (interface) packages/org/src/fragment.ts, 4 files
- `PROPERTIES_KIND` (const) packages/org/src/types.ts, 4 files
- `PartRead` (interface) packages/org/src/part.ts, 4 files
- `PropertyDef` (interface) packages/org/src/serialize-types.ts, 4 files
- `buildPropertySlugIndex` (function) packages/org/src/slugify.ts, 4 files
- `createdOfId` (function) packages/org/src/timestamp.ts, 4 files
- `plainOrgBlock` (function) packages/org/src/types.ts, 4 files
- `CALENDAR_DIR` (const) packages/org/src/folder.ts, 3 files
- `VALUE_HEADING_KIND` (const) packages/org/src/types.ts, 3 files
- `drawerId` (function) packages/org/src/drawer-id.ts, 3 files
- `escapeOrgLabel` (const) packages/org/src/links.ts, 3 files
- `extractInlineLinks` (function) packages/org/src/property-values.ts, 3 files
- `formatOrgTimestamp` (function) packages/org/src/timestamp.ts, 3 files
- `headingLevel` (function) packages/org/src/drawer-id.ts, 3 files
- `labelAsText` (function) packages/org/src/links.ts, 3 files
- `libraryFile` (function) packages/org/src/folder.ts, 3 files
- `monthFile` (function) packages/org/src/folder.ts, 3 files
- `parseFragment` (function) packages/org/src/fragment.ts, 3 files
- `parseOrgLink` (function) packages/org/src/links.ts, 3 files
- `parsePreamble` (function) packages/org/src/parse.ts, 3 files
- `parsePropertyValues` (function) packages/org/src/property-values.ts, 3 files
- `placementKey` (function) packages/org/src/serialize-types.ts, 3 files
- `readValueFrom` (function) packages/org/src/trash.ts, 3 files
- `resolveDrawerKey` (function) packages/org/src/slugify.ts, 3 files
- `scanSections` (function) packages/org/src/sections.ts, 3 files

## packages/api

Showing 9 of 9, most imported first.

- `router` (const) packages/api/src/trpc.ts, 2 files
- `ApiRequest` (type) packages/api/src/trpc.ts, 1 file
- `ApiResponse` (type) packages/api/src/trpc.ts, 1 file
- `appRouter` (const) packages/api/src/routers/_app.ts, 1 file
- `blocksRouter` (const) packages/api/src/routers/blocks.ts, 1 file
- `blocksService` (const) packages/api/src/services/blocks.ts, 1 file
- `config` (const) packages/api/src/config.ts, 1 file
- `createContext` (function) packages/api/src/trpc.ts, 1 file
- `publicProcedure` (const) packages/api/src/trpc.ts, 1 file

## packages/embeddings

Showing 5 of 5, most imported first.

- `APP_MODEL` (const) packages/embeddings/src/models.ts, 6 files
- `createOnnxEmbedder` (function) packages/embeddings/src/onnx-embedder.ts, 3 files
- `Embedder` (interface) packages/embeddings/src/embedder.ts, 2 files
- `EmbedRole` (type) packages/embeddings/src/embedder.ts, 1 file
- `ModelSpec` (interface) packages/embeddings/src/models.ts, 1 file

## packages/desktop/electron/main

Showing 60 of 1983, most imported first.

- `Ctx` (interface) packages/desktop/electron/main/services/context.ts, 161 files
- `statement` (function) packages/desktop/electron/main/db/statements.ts, 156 files
- `AppError` (class) packages/desktop/electron/main/services/context.ts, 58 files
- `rawAll` (function) packages/desktop/electron/main/services/sql-rows.ts, 19 files
- `SessionOpen` (interface) packages/desktop/electron/main/session/context.ts, 17 files
- `pluckGet` (function) packages/desktop/electron/main/services/sql-rows.ts, 16 files
- `positionAfterLast` (function) packages/desktop/electron/main/services/positions.ts, 16 files
- `stripOrgLinks` (function) packages/desktop/electron/main/services/org-links.ts, 15 files
- `readOrgFileRecords` (function) packages/desktop/electron/main/org-file-state.ts, 14 files
- `auditScope` (function) packages/desktop/electron/main/audit.ts, 13 files
- `isCalendarBlock` (function) packages/desktop/electron/main/services/calendar-blocks.ts, 13 files
- `quoteIdent` (function) packages/desktop/electron/main/db/sql.ts, 13 files
- `Cell` (type) packages/desktop/electron/main/services/formula-cells.ts, 11 files
- `KeptList` (class) packages/desktop/electron/main/services/formula-columns.ts, 11 files
- `blockLabel` (function) packages/desktop/electron/main/services/code-blocks.ts, 11 files
- `readIndexZone` (function) packages/desktop/electron/main/org-file-state.ts, 11 files
- `BucketStore` (class) packages/desktop/electron/main/document/store.ts, 10 files
- `DocumentFolder` (class) packages/desktop/electron/main/document/folder.ts, 10 files
- `Loro` (type) packages/desktop/electron/main/document/loro.ts, 10 files
- `createBlock` (function) packages/desktop/electron/main/services/block-edits.ts, 10 files
- `fieldRowId` (function) packages/desktop/electron/main/services/tag-fields.ts, 10 files
- `getBlockView` (function) packages/desktop/electron/main/services/views.ts, 10 files
- `getSearchQuery` (function) packages/desktop/electron/main/services/search-queries.ts, 10 files
- `readNames` (function) packages/desktop/electron/main/services/names.ts, 10 files
- `reconcileLibraryFiling` (function) packages/desktop/electron/main/services/library-filing.ts, 10 files
- `settleTrashHeld` (function) packages/desktop/electron/main/services/trash-held.ts, 10 files
- `DB_FILENAME` (const) packages/desktop/electron/main/db/index.ts, 9 files
- `PreferenceStore` (interface) packages/desktop/electron/main/preferences.ts, 9 files
- `RowHash` (type) packages/desktop/electron/main/services/formula-columns.ts, 9 files
- `WriteSteps` (interface) packages/desktop/electron/main/services/context.ts, 9 files
- `blobId` (function) packages/desktop/electron/main/org-file-state.ts, 9 files
- `buildAncestorPaths` (function) packages/desktop/electron/main/services/ancestor-paths.ts, 9 files
- `effectiveFieldIds` (function) packages/desktop/electron/main/services/tag-lineage.ts, 9 files
- `fieldCount` (function) packages/desktop/electron/main/services/node-places.ts, 9 files
- `lineageOf` (function) packages/desktop/electron/main/services/tag-lineage.ts, 9 files
- `notCode` (function) packages/desktop/electron/main/services/code-blocks.ts, 9 files
- `restTriggers` (function) packages/desktop/electron/main/db/triggers.ts, 9 files
- `syncTagTemplate` (function) packages/desktop/electron/main/services/tag-blocks.ts, 9 files
- `trashBlock` (function) packages/desktop/electron/main/services/trash.ts, 9 files
- `updateBlock` (function) packages/desktop/electron/main/services/block-edits.ts, 9 files
- `BehindEntry` (interface) packages/desktop/electron/main/services/labels-behind.ts, 8 files
- `addPropertyValue` (function) packages/desktop/electron/main/services/block-properties.ts, 8 files
- `addTag` (function) packages/desktop/electron/main/services/tag-edits.ts, 8 files
- `blocksAtOrBelow` (function) packages/desktop/electron/main/services/tag-lineage.ts, 8 files
- `fieldCountSql` (const) packages/desktop/electron/main/services/node-places.ts, 8 files
- `getTagContainer` (function) packages/desktop/electron/main/services/tag-blocks.ts, 8 files
- `inFieldSql` (const) packages/desktop/electron/main/services/node-places.ts, 8 files
- `liveAmong` (function) packages/desktop/electron/main/services/library-filing.ts, 8 files
- `runSteps` (function) packages/desktop/electron/main/services/write-line.ts, 8 files
- `settleCalendarTags` (function) packages/desktop/electron/main/services/calendar-tags.ts, 8 files
- `soleLinkTarget` (function) packages/desktop/electron/main/services/canonical.ts, 8 files
- `CELL_FORMULA` (const) packages/desktop/electron/main/services/formula-cells.ts, 7 files
- `Context` (interface) packages/desktop/electron/main/identity/context.ts, 7 files
- `OrgFileRecord` (interface) packages/desktop/electron/main/org-file-state.ts, 7 files
- `askAway` (function) packages/desktop/electron/main/workspace-folder.ts, 7 files
- `completeRows` (function) packages/desktop/electron/main/services/complete-rows.ts, 7 files
- `getOrCreateDate` (function) packages/desktop/electron/main/services/calendar-dates.ts, 7 files
- `openDatabase` (function) packages/desktop/electron/main/db/index.ts, 7 files
- `reconcileLibraryFilingOf` (function) packages/desktop/electron/main/services/library-filing.ts, 7 files
- `renderFolder` (function) packages/desktop/electron/main/org-sync/sync.ts, 7 files

## packages/desktop/src

Showing 60 of 2155, most imported first.

- `localDataService` (const) packages/desktop/src/services/local-data-service.ts, 154 files
- `Button` (const) packages/desktop/src/components/buttons/Button.tsx, 61 files
- `Icon` (function) packages/desktop/src/components/Icon.tsx, 55 files
- `useDataVersion` (function) packages/desktop/src/contexts/DataVersion.tsx, 52 files
- `historyStore` (const) packages/desktop/src/services/history/history-store.ts, 50 files
- `useOutlinerContext` (function) packages/desktop/src/contexts/OutlinerContext.tsx, 45 files
- `useTopicVersion` (function) packages/desktop/src/contexts/DataVersion.tsx, 35 files
- `useNavigationContext` (function) packages/desktop/src/contexts/NavigationContext.tsx, 33 files
- `useShownCheck` (const) packages/desktop/src/lib/shown-check.ts, 29 files
- `useBlock` (function) packages/desktop/src/hooks/useBlock.ts, 23 files
- `serializeEditorDOM` (function) packages/desktop/src/lib/editor-dom.ts, 20 files
- `showToast` (function) packages/desktop/src/lib/toast.ts, 20 files
- `RANK` (const) packages/desktop/src/lib/visible-rows.ts, 19 files
- `ringRowBell` (function) packages/desktop/src/lib/row-bell.ts, 19 files
- `TextInput` (const) packages/desktop/src/components/buttons/TextInput.tsx, 17 files
- `isModKey` (function) packages/desktop/src/lib/keys.ts, 17 files
- `useCollapseContext` (function) packages/desktop/src/contexts/CollapseContext.tsx, 17 files
- `OutlineItem` (const) packages/desktop/src/components/OutlineItem.tsx, 16 files
- `rawLocalDataService` (const) packages/desktop/src/services/local-data-service.ts, 16 files
- `EmptyState` (function) packages/desktop/src/components/EmptyState.tsx, 15 files
- `SettingsRow` (function) packages/desktop/src/components/settings/SettingsLayout.tsx, 15 files
- `setCursorAt` (function) packages/desktop/src/lib/editor-dom.ts, 15 files
- `useTopicVersions` (function) packages/desktop/src/contexts/DataVersion.tsx, 15 files
- `CollapsibleBody` (function) packages/desktop/src/components/CollapsibleBody.tsx, 14 files
- `DataVersionContext` (const) packages/desktop/src/contexts/DataVersion.tsx, 14 files
- `SettingsGroup` (function) packages/desktop/src/components/settings/SettingsLayout.tsx, 14 files
- `getCursorOffset` (function) packages/desktop/src/lib/editor-dom.ts, 14 files
- `useShowBlocks` (function) packages/desktop/src/contexts/DataVersion.tsx, 14 files
- `ConfirmDialog` (function) packages/desktop/src/components/ConfirmDialog.tsx, 13 files
- `SettingsPage` (function) packages/desktop/src/components/settings/SettingsLayout.tsx, 13 files
- `OutlineItemProps` (interface) packages/desktop/src/components/outline-item/row-shared.tsx, 12 files
- `flushTextEdit` (function) packages/desktop/src/services/history/text-edit-coalesce.ts, 12 files
- `parseSoleLink` (function) packages/desktop/src/lib/render-links.ts, 12 files
- `setEditorContent` (function) packages/desktop/src/lib/editor-dom.ts, 12 files
- `MOTION` (const) packages/desktop/src/lib/motion.ts, 11 files
- `PickerItem` (interface) packages/desktop/src/components/picker/PickerPopover.tsx, 11 files
- `PickerPopover` (function) packages/desktop/src/components/picker/PickerPopover.tsx, 11 files
- `SPRING` (const) packages/desktop/src/lib/motion.ts, 11 files
- `Switch` (function) packages/desktop/src/components/buttons/Switch.tsx, 11 files
- `bridgeBump` (function) packages/desktop/src/services/data-version-bridge.ts, 11 files
- `historyScope` (function) packages/desktop/src/lib/history-scope.ts, 11 files
- `useSelectionContext` (function) packages/desktop/src/contexts/SelectionContext.tsx, 11 files
- `AppView` (type) packages/desktop/src/contexts/NavigationContext.tsx, 10 files
- `ContextMenu` (function) packages/desktop/src/components/ContextMenu.tsx, 10 files
- `GraphRun` (type) packages/desktop/src/components/graph-view/run.ts, 10 files
- `GraphShape` (interface) packages/desktop/src/lib/held-graph.ts, 10 files
- `RowsModel` (class) packages/desktop/src/lib/visible-rows.ts, 10 files
- `useChildren` (function) packages/desktop/src/hooks/useChildren.ts, 10 files
- `useHoldReveal` (function) packages/desktop/src/contexts/RevealGate.tsx, 10 files
- `useOverlayLeave` (function) packages/desktop/src/hooks/useOverlayLeave.ts, 10 files
- `useRowShape` (function) packages/desktop/src/components/outline-item/useRowShape.tsx, 10 files
- `useWorkspaceSetting` (function) packages/desktop/src/lib/workspace-settings.ts, 10 files
- `ExpansionDepthBoundary` (function) packages/desktop/src/contexts/ExpansionDepthContext.tsx, 9 files
- `PROPERTY_DEFINITIONS_TOPIC` (const) packages/desktop/src/services/data-version-bridge.ts, 9 files
- `SETTINGS` (const) packages/desktop/src/lib/settings-catalog.ts, 9 files
- `TagChip` (function) packages/desktop/src/components/TagChip.tsx, 9 files
- `TagName` (function) packages/desktop/src/components/TagName.tsx, 9 files
- `assetUrl` (function) packages/desktop/src/lib/render-links.ts, 9 files
- `editAtKey` (function) packages/desktop/src/services/outline-edit.ts, 9 files
- `linkTargetsOf` (function) packages/desktop/src/contexts/DataVersion.tsx, 9 files
