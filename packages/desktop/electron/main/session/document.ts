// The document your devices keep in step (EA13a), opened on the index.
// Split out of workspace-session.ts (code health, CH3 step 4): the code is moved as it was,
// its shared names read from the open's context (`./context.ts`).
import { WorkspaceDocument } from '../document/document.js'
import { DocumentTriggers, nameDropped, type Dropped } from '../document/triggers.js'
import { type SessionOpen } from './context.js'

export function installDocument(s: SessionOpen): void {
  // And for the document your devices keep in step (EA13a,
  // docs/plans/ea13-devices-in-sync.md): its own triggers, its buckets in
  // app data, and its log and base in the folder. It takes each write once
  // the call has answered the window.
  s.document = null
  try {
    s.document = new WorkspaceDocument(s.db, { dir: s.dir, folder: s.folder, zone: s.zone, writes: () => s.role.writing })
    // Read before the open, which may seed or join it.
    const seeded = s.document.store.meta('seeded') === '1'
    // An index built again from files that may lack this computer's edits
    // takes them from the document (EA13b); one that held an edit the
    // files lacked at a crash is read whole into it. One the jobs process
    // built is a rebuild too (part 8a), whatever path this open took; the
    // document work the job already did (a join, `intoIndex`) is done (8b).
    const intoIndex =
      s.builtByJob?.documentDone !== true &&
      (s.opened.path === 'rebuilt' || s.builtByJob !== null) &&
      (s.anotherWrites || s.opened.heldBack === true || s.builtByJob?.heldBack === true)
    s.document.open({ intoIndex, whole: s.opened.path === 'recovered' })
    // What a rebuild dropped goes from the record too, where the document reads the rebuilt index (#2031); the jobs process's document work (a join, `intoIndex`) read the document into it.
    nameRebuilt(s, s.opened.dropped ?? s.builtByJob?.dropped, seeded && !intoIndex && s.builtByJob?.documentDone !== true)
    // What the open wrote into the index before the session (#114, `openWorkspaceIndex`): read now.
    s.document.changed()
  } catch (err) {
    console.error('[document] the document could not open; the session goes on without it:', err)
    s.document = null
    // The triggers the open installed name nothing for no one.
    new DocumentTriggers(s.db).uninstall()
  }
}

/**
 * What a rebuild built the index without, of what the index before it held,
 * goes from the shared record too (#2016, #2031), once the document reads the
 * rebuilt index as the side ahead (`readsIndex`). Never after the document was
 * read into the index (`intoIndex`, a join, a seed's start), whose files may
 * lack what it holds, and never into a document still seeding.
 */
export function nameRebuilt(s: SessionOpen, dropped: Dropped | undefined, readsIndex: boolean): void {
  if (s.document === null || dropped === undefined || !readsIndex || s.document.store.meta('seeded') !== '1') return
  nameDropped(s.db, dropped)
  s.document.changed()
}
