import { describe, expect, it } from 'vitest'
import { renameNotice } from './rename-words.js'

describe('renameNotice', () => {
  it('says nothing when the folder was renamed, or had the name already', () => {
    expect(renameNotice({ folder: 'renamed' }, 'Studio', 'Notes')).toBeNull()
    expect(renameNotice({ folder: 'kept' }, 'Notes', 'Notes')).toBeNull()
  })

  it('says the name is set and why the folder kept its own', () => {
    expect(renameNotice({ folder: 'kept', why: 'taken' }, 'Studio', 'Notes')).toBe(
      'The name is set. The folder is still called “Notes”, because another folder called “Studio” is already beside it. Move that folder away, then press Enter in this field to try again.',
    )
    expect(renameNotice({ folder: 'kept', why: 'unwritable' }, 'Studio', 'Notes')).toContain('permissions')
    expect(renameNotice({ folder: 'kept', why: 'unmovable' }, 'Studio', 'Notes')).toContain('a link')
    expect(renameNotice({ folder: 'kept', why: 'unnamable' }, null, 'Notes')).toContain('nothing in the name')
  })

  it('says the folder kept its name because a save failed', () => {
    expect(renameNotice({ folder: 'kept', why: 'unsaved' }, 'Studio', 'Notes')).toBe(
      'The name is set. The folder is still called “Notes”, because a save failed. Press Enter in this field to try again.',
    )
  })

  it('gives a system refusal in Aleph’s words, and an unknown code as it is', () => {
    expect(renameNotice({ folder: 'kept', why: 'failed', detail: 'EPERM' }, 'Studio', 'Notes')).toContain('doesn’t allow Aleph')
    expect(renameNotice({ folder: 'kept', why: 'failed', detail: 'EBUSY' }, 'Studio', 'Notes')).toContain('another app is using it')
    expect(renameNotice({ folder: 'kept', why: 'failed', detail: 'EIO' }, 'Studio', 'Notes')).toContain('(EIO)')
  })
})
