# hooks/

Purpose: The hooks that fetch data and hold state for components: blocks, children, properties, references, tags, calendar days, editing and menu actions. A hook bridges a component and the data service.
Exports: `useBlock`, `useEditedAt`, `useChildren`, `useBlockEditor`, `useAppearance`, `useBlockProperties`.
Must not import: `packages/desktop/electron`, `packages/api`.
