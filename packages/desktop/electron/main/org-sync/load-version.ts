// What a load of the files builds, as a version (EA11,
// docs/plans/ea11-a-reload-that-takes-what-changed.md, §2).
//
// The index records the version that loaded it. An open whose version is
// the one this build's load has keeps the index; any other rebuilds it, so a
// pass added or fixed reaches every workspace once. Until EA11 the record
// named the whole build (the main process's bundle), and every update
// rebuilt every index.
//
// Raise it in the commit that changes what a load builds from a given file:
// the parser, the loader's walks or passes, a service a pass calls, or a
// migration that adds what the load fills without filling it itself.
// `load-version.test.ts` loads a fixed set of files and fails when what they
// build changes with the version unraised.

export const LOAD_VERSION = 65

/** The version as the index's record keeps it. */
export const LOAD_STAMP = `load:${LOAD_VERSION}`
