# services/

Purpose: The server's business logic, called by the routers. `signed-block-vectors.test.ts` holds the instance's code to the published format's vectors.
Exports: `makeSigners`, `makeHandles`, `makePublishedBlocks`, `makeBlockTree`, `quotaOf`, `servableBlock`, `storable`, `InstanceSettings`, `ServiceResult`.
Must not import: `packages/api/src/routers`.
