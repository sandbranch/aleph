# src/

Purpose: A person's key, their devices' keys, the statements that tie them, and the recovery sheet, with the checks every app and instance runs.
Exports: keys (`newSeed`, `publicKeyOf`, …), `Secret`, `canonicalJson`, the sheet (`wordsOf`, `seedOf`, `requestWordOf`, `isListWord`, …), statements (`checkSigned`, …), approval (`codeKey`, `sealOf`, …), `stampOf`, `timeOf`, `isPublicKey`.
Must not import: `@aleph/org`, `packages/api`, `packages/desktop`.
