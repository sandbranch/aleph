// Sets the app's clock in the window (`@aleph/shared`'s clock.ts,
// docs/plans/app-clock.md) before anything reads the time: the renderer's
// entry imports it first. The offset is the main process's, which the preload
// read from the window's argv; with no bridge, as in the unit tests, the
// clock stays the real one.

import { setClockOffset } from '@aleph/shared'

setClockOffset(typeof window === 'undefined' ? 0 : ((window as { aleph?: { clockOffset?: number } }).aleph?.clockOffset ?? 0))
