// The words of the Identity page and its dialogs (docs/plans/n1-identity.md,
// 4.6, and docs/plans/n1-review2-fixes.md, 4.9), worked out from the
// identity's view: a key in fours, a device's line, and what each refusal
// says. The page and the dialogs draw them; nothing here holds a secret.

import { DAY_NAMES, MONTH_NAMES, type DevicePlatform, type IdentityDevice, type IdentityFailure, type IdentityResult } from '@aleph/shared'
import { dayName } from './device-line.js'

// Made once, as lib/device-line.ts's.
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

const PLATFORM_NAMES: Record<DevicePlatform, string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux' }

/** A key as the page shows it: its first 16 hex characters in fours. */
export function keyInFours(key: string): string {
  return (key.slice(0, 16).match(/.{1,4}/g) ?? []).join(' ')
}

/**
 * What a key this computer's data held before its recovery is: Aleph can't
 * tell its own earlier key from the key of a computer whose data was copied
 * here, so the line names both.
 */
const EARLIER_KEY = 'This computer’s key before its recovery, or the computer its data was copied from'

/**
 * The line under a device's name: this computer or its earlier key first,
 * then whether it holds the key, its system, when it was approved, and the
 * start of its key.
 */
export function deviceLine(device: IdentityDevice, now: number): string {
  const parts = [PLATFORM_NAMES[device.platform], `Approved ${dayName(new Date(device.approvedAt), new Date(now))}`, `Key ${device.device.slice(0, 8)}`]
  const lead = device.thisDevice ? ['This computer'] : device.earlier ? [EARLIER_KEY] : []
  const holds = device.holdsKey ? ['Holds your key'] : []
  return [...lead, ...holds, ...parts].join(' · ')
}

/** "4 tries left", "1 try left". */
const triesLine = (tries: number): string => `${tries} ${tries === 1 ? 'try' : 'tries'} left`

/** A time of day as the page writes it, "10:42". */
export const timeOfDay = (iso: string): string => clock.format(new Date(iso))

/** The date line of a printed sheet: "Wednesday, 23 December 2026", the year always, since paper outlives the year. */
export function printedOn(now: Date): string {
  return `Printed on ${String(DAY_NAMES[now.getDay()])}, ${now.getDate()} ${String(MONTH_NAMES[now.getMonth()])} ${now.getFullYear()}`
}

/** The typed words of a field, as the service splits them: on white space and commas, list numbers ("3." or "3)") left out. */
export function typedWords(text: string): string[] {
  return text.split(/[\s,]+/).filter((word) => word !== '' && !/^\d+[.)]?$/.test(word))
}

/** What a refusal says where no dialog has a line of its own for it: a toast, or a dialog's error line. */
export function failureLine(reason: IdentityFailure): string {
  switch (reason) {
    case 'unavailable':
    case 'key-store':
      return 'The system’s key store isn’t answering.'
    case 'no-workspace':
      return 'Open a workspace first. Aleph asks for approval through its synced folder.'
    case 'not-holder':
      return 'Your key isn’t on this computer. To approve or remove devices from here, type your recovery sheet.'
    case 'sheet-unconfirmed':
      return 'Check your recovery sheet before you approve another computer.'
    case 'expired':
    case 'unknown-device':
      return 'This request ran out. Ask again from the other computer.'
    case 'exists':
      return 'This computer already has an identity.'
    case 'wrong-passphrase':
      return 'That isn’t the passphrase.'
    case 'weak-passphrase':
      return 'At least 10 characters.'
    default:
      return 'Aleph couldn’t do that. Try again.'
  }
}

/** The error line of the approve dialog for a refusal: no request at the first word, wrong words with the tries left, ran out, already approved. */
export function approvalLine(reason: IdentityFailure, triesLeft?: number): string {
  switch (reason) {
    case 'unknown-device':
      return 'No computer is asking with those words. Check the first word, and that the other computer has this workspace open.'
    case 'wrong-words':
      return triesLeft !== undefined && triesLeft > 0
        ? `Those aren’t the words on that computer. ${triesLine(triesLeft)}.`
        : 'This request ran out. Ask again from the other computer.'
    case 'expired':
      return 'This request ran out. Ask again from the other computer.'
    case 'exists':
      return 'That computer is already one of your devices.'
    default:
      return failureLine(reason)
  }
}

/** What a refused recovery held the typed key against: the computer's own identity, or the open workspace's. */
export type OtherIdentity = NonNullable<Extract<IdentityResult, { ok: false }>['other']>

/** The error line when the typed words belong to another identity than the one they were held against. */
export const otherIdentityLine = (other: OtherIdentity): string =>
  `These words belong to a different identity from this ${other.of === 'computer' ? 'computer’s' : 'workspace’s'}. One wrong word can do that, so check each one against the paper.`

/** The two keys the recovery dialog shows, in fours: the typed words', and the other identity's unless the workspace names no single one. */
export function otherIdentityKeys(other: OtherIdentity): Array<{ label: string; key: string }> {
  const typed = { label: 'These words', key: keyInFours(other.typed) }
  if (other.expected === null) return [typed]
  return [typed, { label: other.of === 'computer' ? 'This computer' : 'This workspace', key: keyInFours(other.expected) }]
}

/** What going on does, under the two keys. */
export const OTHER_IDENTITY_NOTE =
  'If the words are right, you can use this identity here. Aleph then replaces what this computer keeps of the other one, its copy of that identity’s key included.'
