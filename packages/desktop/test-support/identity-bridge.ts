// A fake identity bridge for the Identity page's component tests
// (docs/plans/n1-identity.md, 4.5 and 4.6): it answers the view the test sets,
// and each call with the answer queued for it, `{ ok: true }` when none is,
// and keeps every call with its arguments. Invented values only.

import { vi } from 'vitest'
import type { IdentityDevice, IdentityResult, IdentityView } from '@aleph/shared'

interface IdentityCall {
  name: string
  args: unknown[]
}

export interface FakeIdentityBridge {
  view: IdentityView
  calls: IdentityCall[]
  /** Answers queued per call name, taken in order. */
  answers: Record<string, unknown[]>
  /** How many times the window asked to print. */
  printed: number
}

const CALLS = [
  'identityUnlock',
  'identityCreate',
  'identitySheet',
  'identityChallenge',
  'identityConfirmSheet',
  'identityRecover',
  'identityAsk',
  'identityCancelAsk',
  'identityApprove',
  'identityRemove',
  'identityRejoin',
  'identityForgetKey',
] as const

/** Stands the fake bridge up as `window.aleph`. */
export function installIdentityBridge(view: IdentityView): FakeIdentityBridge {
  const bridge: FakeIdentityBridge = { view, calls: [], answers: {}, printed: 0 }
  const aleph: Record<string, unknown> = {
    identityState: () => Promise.resolve(bridge.view),
    onIdentityChanged: () => () => {},
    printPage: () => {
      bridge.printed++
      return Promise.resolve(true)
    },
  }
  for (const name of CALLS) {
    aleph[name] = (...args: unknown[]): Promise<unknown> => {
      bridge.calls.push({ name, args })
      const queued = bridge.answers[name]?.shift()
      return Promise.resolve(queued ?? ({ ok: true } satisfies IdentityResult))
    }
  }
  vi.stubGlobal('aleph', aleph)
  return bridge
}

/** Queues the answer of a call. */
export function answerNext(bridge: FakeIdentityBridge, name: (typeof CALLS)[number], answer: unknown): void {
  ;(bridge.answers[name] ??= []).push(answer)
}

export const ANA_PERSON = 'a1b2c3d4e5f6a7b8'.repeat(4)

export const THIS_DESKTOP: IdentityDevice = {
  device: 'c0ffee00'.repeat(8),
  name: 'Ana’s desktop',
  platform: 'mac',
  approvedAt: '2026-12-20T09:00:00Z',
  thisDevice: true,
  removedAt: null,
  earlier: false,
  holdsKey: true,
}

export const BEA_LAPTOP: IdentityDevice = {
  device: 'bea10000'.repeat(8),
  name: 'Bea’s laptop',
  platform: 'linux',
  approvedAt: '2026-12-21T09:00:00Z',
  thisDevice: false,
  removedAt: null,
  earlier: false,
  holdsKey: false,
}

export const NONE_VIEW: Extract<IdentityView, { status: 'none' }> = {
  available: true,
  status: 'none',
  keyStore: 'system',
  locked: false,
  workspaceOpen: true,
  folderIdentity: null,
  request: null,
}

export const READY_VIEW: Extract<IdentityView, { status: 'ready' | 'removed' }> = {
  available: true,
  status: 'ready',
  keyStore: 'system',
  locked: false,
  person: ANA_PERSON,
  holdsKey: true,
  holders: 2,
  sheetConfirmed: true,
  canShare: true,
  devices: [THIS_DESKTOP, BEA_LAPTOP],
}

/** 24 invented words for a sheet on screen. */
export const SHEET_WORDS = Array.from({ length: 24 }, (_, i) => `word${String(i + 1)}`)
