// Sets the app's clock (`@aleph/shared`'s clock.ts, docs/plans/app-clock.md)
// before anything reads the time. Every entry of the main process imports it
// first: the main process itself, its utility processes (the jobs, the
// semantic index) and its worker threads (search, snapshots, places, the
// map's cuts, the save's bytes). The main process reads `ALEPH_NOW`; a child
// process reads the offset the main process put in its environment, and a
// thread the offset in its `workerData` (threads.ts), so every one of them
// runs on the main process's clock.

import { isMainThread, workerData } from 'node:worker_threads'
import { offsetFromEnv, offsetFromThreadData, setClockOffset } from '@aleph/shared'

setClockOffset(isMainThread ? offsetFromEnv(process.env) : offsetFromThreadData(workerData))
