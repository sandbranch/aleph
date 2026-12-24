import { describe, expect, it } from 'vitest'
import { DEV_NAME, RELEASE_NAME, SERVER_NAME } from '../channel'
import { identityOn } from './gate'

describe('whether identity is on (D19)', () => {
  it('is on in the server channel, with or without the variable', () => {
    expect(identityOn(SERVER_NAME, {})).toBe(true)
    expect(identityOn(SERVER_NAME, { ALEPH_IDENTITY: '1' })).toBe(true)
    expect(identityOn(SERVER_NAME, { ALEPH_IDENTITY: '0' })).toBe(true)
  })

  it('is on in the dev channel only when ALEPH_IDENTITY is 1', () => {
    expect(identityOn(DEV_NAME, {})).toBe(false)
    expect(identityOn(DEV_NAME, { ALEPH_IDENTITY: '1' })).toBe(true)
    expect(identityOn(DEV_NAME, { ALEPH_IDENTITY: '0' })).toBe(false)
    expect(identityOn(DEV_NAME, { ALEPH_IDENTITY: 'true' })).toBe(false)
    expect(identityOn(DEV_NAME, { ALEPH_IDENTITY: '' })).toBe(false)
  })

  it('is off in the release channel, even with the variable', () => {
    expect(identityOn(RELEASE_NAME, {})).toBe(false)
    expect(identityOn(RELEASE_NAME, { ALEPH_IDENTITY: '1' })).toBe(false)
  })

  it('is off under a name no channel has', () => {
    expect(identityOn('Something Else', { ALEPH_IDENTITY: '1' })).toBe(false)
  })
})
