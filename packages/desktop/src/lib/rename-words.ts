// The words of a workspace rename that left its folder as it was (#1694,
// docs/plans/rename-the-folder.md, States and motion): the line Settings ›
// Workspace shows under the name's row, saying the name is set and why the
// folder kept its own. Under docs/voice-and-words.md: British, one idea to a
// sentence, the system's reason in Aleph's words.

import type { WorkspaceRenameResult } from '@aleph/shared'

/** The words for a system's refusal, by its error code; the code itself for one Aleph has no words for. */
function systemReason(code: string | undefined): string {
  switch (code) {
    case 'EPERM':
    case 'EACCES':
      return 'the system doesn’t allow Aleph to rename it'
    case 'EBUSY':
      return 'another app is using it'
    case 'ENOENT':
      return 'it isn’t there any more'
    case undefined:
      return 'the system refused to rename it'
    default:
      return `the system refused to rename it (${code})`
  }
}

/**
 * The line under the row for `result`, or null when nothing needs saying: the
 * folder was renamed, or had the name’s form already. `folderName` is the name
 * Aleph made for the folder, `current` the name it has.
 */
export function renameNotice(result: WorkspaceRenameResult, folderName: string | null, current: string): string | null {
  const why = result.why
  if (why === undefined) return null
  const kept = `The name is set. The folder is still called “${current}”, because `
  switch (why) {
    case 'taken':
      return `${kept}another folder called “${folderName ?? ''}” is already beside it. Move that folder away, then press Enter in this field to try again.`
    case 'unwritable':
      return `${kept}Aleph can’t change the folder it stands in. Check that folder’s permissions.`
    case 'unmovable':
      return `${kept}Aleph can’t rename a link, or the top folder of a disk.`
    case 'unnamable':
      return `${kept}nothing in the name can be part of a folder’s name.`
    case 'unsaved':
      return `${kept}a save failed. Press Enter in this field to try again.`
    case 'failed':
      return `${kept}${systemReason(result.detail)}.`
  }
}
