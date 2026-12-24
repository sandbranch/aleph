# identity/

Purpose: This computer's half of the person's identity (docs/plans/n1-identity.md): whether it is on, the key store, the app data's `identity/` files, the workspace folder's identity documents, and the service.
Exports: `identityOn`, `chooseStore`, `systemStore`, `passphraseStore`, the reads and writes of `keystore.json`, the sealed files, `state.json` and `known.json`, `folderCarrier`, `IdentityService`, and `removalsFor`.
Must not import: `packages/desktop/electron/main/ipc`, `packages/desktop/electron/main/session`.
