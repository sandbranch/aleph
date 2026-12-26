// A recorded org file the folder lacks (backlog #2019, docs/plans/returning-files.md, part one): absence carries no
// content, so its rows, its record and Aleph's copy of it stay. The computer that writes the files waits a minute for
// it, from the first reload of this session that found it gone, and then writes it again from the index.
import { recordFound } from '../org-file-state.js'
import { holdsHome } from '../workspace-folder.js'
import { type SessionOpen, type Found, goneWaitLimit } from './context.js'
import { now as clockNow } from '@aleph/shared'

export function installGone(s: SessionOpen): void {
  /** The files of `s.gone` that `changed` doesn't hold as gone are back in the folder, changed or not. */
  s.goneBack = (changed: ReadonlyMap<string, Found | null>): void => {
    for (const path of [...s.gone.keys()]) {
      if (changed.get(path) === null) continue
      s.gone.delete(path)
      console.log(`[org] ${path} is back in the folder`)
    }
  }

  /**
   * Each file `changed` holds as gone, taken out of it: its rows stay. One
   * that has waited `goneWaitLimit()` is written again from the index, while
   * the folder holds `home.org` (decisions 3 to 5).
   */
  s.keepGone = (changed: Map<string, Found | null>): void => {
    const now = clockNow()
    for (const [path, file] of [...changed]) {
      if (file !== null) continue
      changed.delete(path)
      const since = s.gone.get(path)
      if (since === undefined) {
        s.gone.set(path, now)
        console.log(`[org] ${path} is gone from the folder: its rows stay, and Aleph writes it again if it isn't back in a minute`)
        continue
      }
      if (now - since < goneWaitLimit() || !holdsHome(s.folder)) continue
      s.gone.delete(path)
      // Its record forgotten, the save finds a file to write, and the writer renders it.
      recordFound(s.db, new Map(), [path])
      s.writer.touch([path])
      s.markDirty()
      s.armSave(0)
      console.log(`[org] ${path} was gone from the folder for a minute; Aleph wrote it again from what it holds`)
    }
  }
}
