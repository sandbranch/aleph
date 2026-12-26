// The time stamp every signed document writes (docs/formats/identity.md): ISO 8601
// in UTC, with whole seconds, such as 2026-12-23T10:15:00Z. The rule has this one
// home, so that `@aleph/identity`'s statements and the published format's shape
// check can never disagree on what a time is.

/** The form of a stamp. `timeOf` also holds it to a date that exists. */
export const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/

/** A time in milliseconds since the epoch as the format writes it: ISO 8601 in UTC, cut down to the whole second. */
export function stampOf(at: number): string {
  return new Date(Math.floor(at / 1000) * 1000).toISOString().replace('.000Z', 'Z')
}

/** The time a stamp names, in milliseconds, or null when it is not a stamp of the format. Never throws. */
export function timeOf(stamp: unknown): number | null {
  if (typeof stamp !== 'string' || !STAMP.test(stamp)) return null
  const time = Date.parse(stamp)
  // The round trip refuses a date that does not exist, such as the 30th of February.
  return Number.isNaN(time) || stampOf(time) !== stamp ? null : time
}
