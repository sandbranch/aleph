// How a test holds a reader's time in proportion to its text: by the ratio of
// its times at two lengths, measured so that other programs' load leaves the
// ratio as it is (#2072). For tests only, and imported by path: no export of
// this package holds it.
//
// Three things keep the ratio steady. The clock is this thread's processor
// time, so waiting for a processor is not counted. The short text is read as
// many times as it takes to cover the long one's text, so a linear reader
// spends as long on each side, and a slow core or a garbage collection meets
// both alike. And the fastest of several readings is kept, since noise only
// adds time. A reader slow enough to be measured in a few reads is read less.

/** The long side is read again and again until a reading lasts this long, far over the clock's grain. */
const FLOOR_MS = 10
/** Enough reads for the floor at any speed, and an end to the doubling if the clock stands still. */
const MOST_READS = 1 << 16
/** A quick case takes this many readings of each side. */
const ROUNDS = 5
/** A slow one takes no further round once this much wall time is gone, to stay under vitest's 5 s. */
const BUDGET_MS = 1000
/** Past this for one long reading, two reads of the short text are long enough to tell, and no more are made. */
const SLOW_MS = 200

/** Windows counts a thread's processor time in steps of 15.6 ms, too coarse here, so it reads the wall clock there. */
function clock(): number {
  if (process.platform === 'win32') return performance.now()
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1000
}

function reading(read: (text: string) => unknown, text: string, reads: number): number {
  const start = clock()
  for (let i = 0; i < reads; i++) read(text)
  return clock() - start
}

/**
 * How many times as long `long` takes to read as `short`. For `long` eight
 * times `short`, time in proportion to the length gives 8, its square 64.
 */
export function timeRatio(read: (text: string) => unknown, short: string, long: string): number {
  const copies = Math.round(long.length / short.length)
  const began = performance.now()
  read(short) // warms the reader up
  let reads = 1
  let longest = reading(read, long, reads)
  while (longest < FLOOR_MS && reads < MOST_READS) {
    reads *= 2
    longest = reading(read, long, reads)
  }
  const shortReads = longest < SLOW_MS ? reads * copies : 2
  let shortest = reading(read, short, shortReads)
  for (let round = 1; round < ROUNDS && performance.now() - began < BUDGET_MS; round++) {
    shortest = Math.min(shortest, reading(read, short, shortReads))
    longest = Math.min(longest, reading(read, long, reads))
  }
  return longest / reads / (shortest / shortReads)
}
