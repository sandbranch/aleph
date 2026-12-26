import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { present, type NodeVersion, type ReloadPlace, type UnreadFile, type WorkspaceReload } from '@aleph/shared'
import { currentToast, dismissToast } from '../lib/toast.js'
import { leftOutToastText, reloadToastActions, reloadToastText, reloadVersion, unreadToastText, useWorkspaceReloadToast } from './useWorkspaceReloadToast.js'

const heard = vi.hoisted(() => ({ unread: null as ((files: UnreadFile[]) => void) | null }))
vi.mock('../services/local-data-service.js', () => ({
  localDataService: {
    onWorkspaceReloaded: vi.fn(() => () => {}),
    onWorkspaceLeftOut: vi.fn(() => () => {}),
    onWorkspaceUnread: vi.fn((callback: (files: UnreadFile[]) => void) => {
      heard.unread = callback
      return () => {}
    }),
  },
}))
vi.mock('../contexts/HistoryContext.js', () => ({ useHistory: () => ({ openHistory: vi.fn() }) }))

afterEach(() => {
  const left = currentToast()
  if (left !== null) dismissToast(left.id)
})

const v = (writer: NodeVersion['writer'], at: number, changed: number): NodeVersion => ({ commit: `${writer}${at}`, at, writer, changed, self: false, first: false })
const place = (blockId: string, rows: number): ReloadPlace => ({ blockId, label: blockId, ancestors: [], rows })
const reload = (places: ReloadPlace[], versioned = true): WorkspaceReload => ({ changed: [], headings: 1, conflicts: 0, places, at: 100_000, versioned })

describe('the version Show what changed opens', () => {
  it('is the reload’s own when it marks rows, as a script’s rows with ids do', () => {
    expect(reloadVersion([v('aleph', 101_000, 1), v('outside', 99_000, 2), v('aleph', 50_000, 3)], 100_000)).toBe(1)
  })

  it('is Aleph’s save after it when the rows came with no ids, which that save gives them', () => {
    expect(reloadVersion([v('aleph', 140_000, 4), v('aleph', 101_000, 1), v('outside', 99_000, 0), v('aleph', 50_000, 3)], 100_000)).toBe(1)
  })

  it('is the reload’s own when nothing since marks a row, and the newest with no reload found', () => {
    expect(reloadVersion([v('outside', 99_000, 0), v('aleph', 50_000, 3)], 100_000)).toBe(0)
    expect(reloadVersion([v('aleph', 10_000, 1)], 100_000)).toBe(0)
  })
})

describe('the reload toast’s action', () => {
  it('opens one place, lists several with their rows, and is none without a version or a place', () => {
    const opened: string[] = []
    const one = reloadToastActions(reload([place('item', 1)]), (p) => opened.push(p.blockId))
    expect(one.map((a) => [a.label, a.menu])).toEqual([['Show what changed', undefined]])
    present(one[0]).run()
    expect(opened).toEqual(['item'])
    const several = reloadToastActions(reload([place('day', 2), place('item', 1)]), (p) => opened.push(p.blockId))
    expect(present(present(several[0]).menu).map((e) => [e.title, e.aside])).toEqual([['day', '2 rows'], ['item', '1 row']])
    present(present(present(several[0]).menu)[1]).run()
    expect(opened).toEqual(['item', 'item'])
    expect(reloadToastActions(reload([place('item', 1)], false), () => {})).toEqual([])
    expect(reloadToastActions(reload([]), () => {})).toEqual([])
  })
})

describe('the reload toast’s words', () => {
  const counts = (headings: number, conflicts: number): WorkspaceReload => ({ ...reload([]), headings, conflicts })

  it('says how many headings changed, in the singular for one, and none when the whole folder was read again', () => {
    expect(reloadToastText(counts(0, 0))).toBe('Updated from the file')
    expect(reloadToastText(counts(1, 0))).toBe('Updated from the file: 1 heading')
    expect(reloadToastText(counts(4, 0))).toBe('Updated from the file: 4 headings')
  })

  it('adds how many were kept beside yours when there are conflicts', () => {
    expect(reloadToastText(counts(4, 2))).toBe('Updated from the file: 4 headings, 2 kept beside yours')
    expect(reloadToastText(counts(0, 1))).toBe('Updated from the file, 1 kept beside yours')
  })

  it('names up to three files left out, and two with a count past that', () => {
    expect(leftOutToastText(['a.org'])).toBe('Left out of the workspace: a.org')
    expect(leftOutToastText(['a.org', 'b.org', 'c.org'])).toBe('Left out of the workspace: a.org, b.org, c.org')
    expect(leftOutToastText(['a.org', 'b.org', 'c.org', 'd.org'])).toBe('Left out of the workspace: a.org, b.org and 2 more')
    expect(leftOutToastText(['a.org', 'b.org', 'c.org', 'd.org', 'e.org'])).toBe('Left out of the workspace: a.org, b.org and 3 more')
  })
})

describe('the unread toast’s words (#1362)', () => {
  const file = (path: string, code = 'EIO'): UnreadFile => ({ path, code })
  const stay = 'stay as they were, and Aleph tries again by itself.'

  it('names one file, and says its nodes stay', () => {
    expect(unreadToastText([file('library/2026-10.org')])).toBe(`Aleph couldn’t read library/2026-10.org. Its nodes ${stay}`)
  })

  it('names up to three files, and two with a count past that', () => {
    expect(unreadToastText([file('a.org'), file('b.org'), file('c.org')])).toBe(`Aleph couldn’t read a.org, b.org, c.org. Their nodes ${stay}`)
    expect(unreadToastText([file('a.org'), file('b.org'), file('c.org'), file('d.org')])).toBe(`Aleph couldn’t read a.org, b.org and 2 more. Their nodes ${stay}`)
    expect(unreadToastText([file('a.org'), file('b.org'), file('c.org'), file('d.org'), file('e.org')])).toBe(`Aleph couldn’t read a.org, b.org and 3 more. Their nodes ${stay}`)
  })

  it('names the workspace folder, and the Calendar and the Library as folders', () => {
    expect(unreadToastText([file('')])).toBe(`Aleph couldn’t read the workspace folder. Its nodes ${stay}`)
    expect(unreadToastText([file('calendar')])).toBe(`Aleph couldn’t read the Calendar folder. Its nodes ${stay}`)
    expect(unreadToastText([file('library')])).toBe(`Aleph couldn’t read the Library folder. Its nodes ${stay}`)
  })

  it('gives the reason only when every code is a refused permission', () => {
    expect(unreadToastText([file('a.org', 'EACCES')])).toBe(`Aleph couldn’t read a.org. It has no permission to open it. Its nodes ${stay}`)
    expect(unreadToastText([file('a.org', 'EACCES'), file('b.org', 'EACCES')])).toBe(`Aleph couldn’t read a.org, b.org. It has no permission to open them. Their nodes ${stay}`)
    expect(unreadToastText([file('a.org', 'EACCES'), file('b.org', 'EIO')])).toBe(`Aleph couldn’t read a.org, b.org. Their nodes ${stay}`)
  })

  it('gives iCloud as the reason when every file is one iCloud keeps online only (#1363)', () => {
    expect(unreadToastText([file('library/2026-10.org', 'CLOUD_ONLY')])).toBe(
      'Aleph couldn’t read library/2026-10.org. iCloud keeps it online only. Its nodes stay as they were, and Aleph tries again by itself.',
    )
    expect(unreadToastText([file('library/2026-10.org', 'CLOUD_ONLY'), file('calendar/2026-09.org', 'CLOUD_ONLY')])).toBe(
      'Aleph couldn’t read library/2026-10.org, calendar/2026-09.org. iCloud keeps them online only. Their nodes stay as they were, and Aleph tries again by itself.',
    )
    expect(unreadToastText([file('library/2026-10.org', 'CLOUD_ONLY'), file('calendar/2026-09.org', 'EIO')])).toBe(
      'Aleph couldn’t read library/2026-10.org, calendar/2026-09.org. Their nodes stay as they were, and Aleph tries again by itself.',
    )
  })

  it('names Nextcloud or ownCloud and how to pin the folder when every file is one they keep online only (#1942)', () => {
    const pin = (service: string) =>
      `${service} keeps it online only, and Aleph can’t download it itself. In ${service}, choose “Make always available locally” for the workspace folder.`
    const pinMany = (service: string) =>
      `${service} keeps them online only, and Aleph can’t download them itself. In ${service}, choose “Make always available locally” for the workspace folder.`
    expect(unreadToastText([file('library/2026-10.org', 'NEXTCLOUD_ONLY')])).toBe(
      `Aleph couldn’t read library/2026-10.org. ${pin('Nextcloud')} Its nodes stay as they were, and Aleph tries again by itself.`,
    )
    expect(unreadToastText([file('library/2026-10.org', 'NEXTCLOUD_ONLY'), file('calendar/2026-09.org', 'NEXTCLOUD_ONLY')])).toBe(
      `Aleph couldn’t read library/2026-10.org, calendar/2026-09.org. ${pinMany('Nextcloud')} Their nodes stay as they were, and Aleph tries again by itself.`,
    )
    expect(unreadToastText([file('library/2026-10.org', 'OWNCLOUD_ONLY')])).toBe(
      `Aleph couldn’t read library/2026-10.org. ${pin('ownCloud')} Its nodes stay as they were, and Aleph tries again by itself.`,
    )
    expect(unreadToastText([file('library/2026-10.org', 'NEXTCLOUD_ONLY'), file('calendar/2026-09.org', 'CLOUD_ONLY')])).toBe(
      'Aleph couldn’t read library/2026-10.org, calendar/2026-09.org. Their nodes stay as they were, and Aleph tries again by itself.',
    )
  })

  it('names no service when every file is one whose bytes a sync service keeps online only (#1399)', () => {
    expect(unreadToastText([file('library/2026-10.org', 'ONLINE_ONLY')])).toBe(
      'Aleph couldn’t read library/2026-10.org. Its sync service keeps it online only. Its nodes stay as they were, and Aleph tries again by itself.',
    )
    expect(unreadToastText([file('library/2026-10.org', 'ONLINE_ONLY'), file('calendar/2026-09.org', 'ONLINE_ONLY')])).toBe(
      'Aleph couldn’t read library/2026-10.org, calendar/2026-09.org. Their sync service keeps them online only. Their nodes stay as they were, and Aleph tries again by itself.',
    )
    expect(unreadToastText([file('library/2026-10.org', 'ONLINE_ONLY'), file('calendar/2026-09.org', 'CLOUD_ONLY')])).toBe(
      'Aleph couldn’t read library/2026-10.org, calendar/2026-09.org. Their nodes stay as they were, and Aleph tries again by itself.',
    )
  })

  it('shows as a failure toast when the session reports a file', () => {
    renderHook(useWorkspaceReloadToast)
    heard.unread?.([file('a.org', 'EACCES')])
    expect(currentToast()).toMatchObject({ text: unreadToastText([file('a.org', 'EACCES')]), actions: [], failed: true })
  })
})
