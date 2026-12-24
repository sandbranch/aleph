// The workspace as a folder (docs/plans/workspace-vault.md): resolution,
// create and open. A workspace folder holds `home.org` (EA12a,
// docs/plans/ea12-the-folder-of-org-files.md).

import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evict } from '../../test-support/icloud-placeholders.js'

const { showItemInFolder } = vi.hoisted(() => ({ showItemInFolder: vi.fn() }))

vi.mock('electron', () => ({ dialog: {}, shell: { showItemInFolder } }))

const { createWorkspace, forgetRecentWorkspace, listRecentWorkspaces, openWorkspaceDir, resolveWorkspace, revealWorkspace, statusForDir } =
  await import('./workspace.js')
const { loadConfig, saveConfig } = await import('./config.js')
await import('./workspace-index.js')
await import('./db/index.js')

function withRoot<T>(fn: (root: string, data: string) => T): T {
  // Canonical from the start: recents and keys store canonical paths, and
  // macOS's tmpdir sits behind a symlink.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'aleph-workspace-')))
  const data = join(root, 'appdata')
  mkdirSync(data)
  try {
    return fn(root, data)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function makeWorkspace(root: string, name: string): string {
  const dir = join(root, name)
  mkdirSync(dir)
  writeFileSync(join(dir, 'home.org'), '', 'utf8')
  return dir
}

describe('statusForDir', () => {
  it('is ready with the folder’s home.org', () => {
    withRoot(root => {
      const dir = makeWorkspace(root, 'Notes')
      expect(statusForDir(dir)).toEqual({ path: join(dir, 'home.org'), dir, status: 'ready' })
    })
  })

  it('is missing for a gone folder, and for one with no home.org', () => {
    withRoot(root => {
      expect(statusForDir(join(root, 'gone')).status).toBe('missing')
      const other = join(root, 'other')
      mkdirSync(other)
      writeFileSync(join(other, 'Notes.org'), '', 'utf8')
      expect(statusForDir(other).status).toBe('missing')
    })
  })

  it('is ready with iCloud’s placeholder of its home.org (#1363)', () => {
    withRoot(root => {
      const dir = makeWorkspace(root, 'Notes')
      evict(join(dir, 'home.org'))
      expect(statusForDir(dir)).toEqual({ path: join(dir, 'home.org'), dir, status: 'ready' })
    })
  })

  it('is ready beside files the layout doesn’t name: the load leaves them out', () => {
    withRoot(root => {
      const dir = makeWorkspace(root, 'Notes')
      writeFileSync(join(dir, 'home 2.org'), '', 'utf8')
      expect(statusForDir(dir).status).toBe('ready')
    })
  })
})

describe('resolveWorkspace', () => {
  it('opens the configured folder', () => {
    withRoot((root, data) => {
      const dir = makeWorkspace(root, 'Notes')
      saveConfig(data, { workspaceDir: dir, recentWorkspaces: [dir] })
      expect(resolveWorkspace(data).status).toBe('ready')
    })
  })

  it('is not_configured on a first run', () => {
    withRoot((_root, data) => {
      expect(resolveWorkspace(data)).toEqual({ path: null, dir: null, status: 'not_configured' })
    })
  })
})

describe('createWorkspace', () => {
  it('creates the folder with its home.org, records it, and switches', () => {
    withRoot((root, data) => {
      const target = join(root, 'My Notes')
      const switched: string[] = []
      createWorkspace(data, target, d => switched.push(d))
      expect(existsSync(join(target, 'home.org'))).toBe(true)
      expect(loadConfig(data)?.workspaceDir).toBe(target)
      expect(switched).toEqual([target])
    })
  })

  it('gives the first workspace on the Mac the tips, cut into its files, and any later one an empty home.org', () => {
    withRoot((root, data) => {
      const first = join(root, 'First')
      createWorkspace(data, first, () => {})
      expect(readFileSync(join(first, 'home.org'), 'utf8')).toMatch(/#\+title: Notebook\n\* /)
      // Today's month holds the welcome row; the Calendar and the year say nothing (EA12c).
      expect(readdirSync(join(first, 'calendar'))).toEqual([expect.stringMatching(/^\d{4}-\d{2}\.org$/u)])
      expect(existsSync(join(first, 'calendar.org'))).toBe(false)

      const second = join(root, 'Second')
      createWorkspace(data, second, () => {})
      expect(readFileSync(join(second, 'home.org'), 'utf8')).toBe('')
    })
  })

  it('refuses a target that already exists', () => {
    withRoot((root, data) => {
      const dir = makeWorkspace(root, 'Notes')
      expect(() => { createWorkspace(data, dir, () => {}) }).toThrow(
        `Something already exists at ${dir}, and Aleph leaves it as it is. Choose another name for the new workspace.`,
      )
    })
  })

  it('says which part of a name it refuses, a sentence for each', () => {
    withRoot((root, data) => {
      expect(() => { createWorkspace(data, join(root, '.hidden'), () => {}) }).toThrow(
        '“.hidden” starts with a dot, which hides the folder. Choose another name.',
      )
      // Only the disk's root has no name of its own.
      expect(() => { createWorkspace(data, '/', () => {}) }).toThrow(
        'A workspace needs a name. Type one, then choose Create.',
      )
      expect(() => { createWorkspace(data, join(root, 'gone', 'Notes'), () => {}) }).toThrow(
        `There’s no folder at ${join(root, 'gone')} to create the workspace in. Choose another folder for it.`,
      )
    })
  })
})

describe('openWorkspaceDir', () => {
  it('opens a folder with its home.org', () => {
    withRoot((root, data) => {
      const dir = makeWorkspace(root, 'Notes')
      const switched: string[] = []
      openWorkspaceDir(data, dir, d => switched.push(d))
      expect(switched).toEqual([dir])
    })
  })

  it('refuses a folder with no home.org', () => {
    withRoot((root, data) => {
      const empty = join(root, 'empty')
      mkdirSync(empty)
      expect(() => { openWorkspaceDir(data, empty, () => {}) }).toThrow(
        'This folder holds no home.org, so it isn’t an Aleph workspace. Choose a folder Aleph made, or create a new workspace.',
      )
    })
  })

  it('refuses a gone folder and a file, each with what to do next', () => {
    withRoot((root, data) => {
      const gone = join(root, 'gone')
      expect(() => { openWorkspaceDir(data, gone, () => {}) }).toThrow(
        `Aleph can’t find the workspace at ${gone}. Find its folder, or create a new workspace.`,
      )
      const file = join(root, 'Notes.org')
      writeFileSync(file, '', 'utf8')
      expect(() => { openWorkspaceDir(data, file, () => {}) }).toThrow(
        `Aleph opens a workspace from its folder, and ${file} is a file. Choose a workspace folder, or create a new workspace.`,
      )
    })
  })
})

describe('the server channel’s refusal (docs/plans/test-releases.md, The channels)', () => {
  // Two other channels' data folders, each listing workspaces of the author's.
  function withChannels<T>(fn: (root: string, data: string, refused: string[], own: { open: string; recent: string }) => T): T {
    return withRoot((root, data) => {
      const dev = join(root, 'Aleph Dev')
      const release = join(root, 'Aleph')
      mkdirSync(dev)
      mkdirSync(release)
      const open = makeWorkspace(root, 'Notes')
      const recent = makeWorkspace(root, 'Old notes')
      saveConfig(dev, { workspaceDir: open, recentWorkspaces: [open] })
      saveConfig(release, { workspaceDir: open, recentWorkspaces: [open, recent] })
      return fn(root, data, [dev, release], { open, recent })
    })
  }

  it('refuses to open a workspace another channel has open or lists as recent, and records nothing', () => {
    withChannels((_root, data, refused, own) => {
      const switched: string[] = []
      for (const dir of [own.open, own.recent, `${own.recent}/`]) {
        expect(() => { openWorkspaceDir(data, dir, d => switched.push(d), null, refused) }).toThrow(
          'Aleph Server opens test workspaces only, and this is one of your workspaces in Aleph. Create a new workspace to test in.',
        )
      }
      expect(switched).toEqual([])
      expect(loadConfig(data)).toBeNull()
    })
  })

  it('opens a workspace no other channel lists', () => {
    withChannels((root, data, refused) => {
      const scratch = makeWorkspace(root, 'Test')
      const switched: string[] = []
      openWorkspaceDir(data, scratch, d => switched.push(d), null, refused)
      expect(switched).toEqual([scratch])
    })
  })

  it('opens the Welcome screen when its own config names another channel’s workspace', () => {
    withChannels((root, data, refused, own) => {
      saveConfig(data, { workspaceDir: own.recent, recentWorkspaces: [own.recent] })
      expect(resolveWorkspace(data, refused)).toEqual({ path: null, dir: null, status: 'not_configured' })
      const scratch = makeWorkspace(root, 'Test')
      saveConfig(data, { workspaceDir: scratch, recentWorkspaces: [scratch] })
      expect(resolveWorkspace(data, refused).status).toBe('ready')
    })
  })

  it('refuses nothing where no channel is named, as in the dev and release channels', () => {
    withChannels((_root, data, _refused, own) => {
      const switched: string[] = []
      openWorkspaceDir(data, own.open, d => switched.push(d))
      expect(switched).toEqual([own.open])
    })
  })
})

describe('the recent workspaces', () => {
  it('are none before a workspace is set up', () => {
    withRoot((_root, data) => {
      expect(listRecentWorkspaces(data)).toEqual([])
    })
  })

  it('are listed with their folder’s name, the open one marked, and a gone folder kept and marked', () => {
    withRoot((root, data) => {
      const open = makeWorkspace(root, 'Garden')
      const other = makeWorkspace(root, 'Harbour')
      const gone = join(root, 'Moved')
      saveConfig(data, { workspaceDir: open, recentWorkspaces: [open, other, gone] })
      expect(listRecentWorkspaces(data).map(({ path, name, exists, current }) => ({ path, name, exists, current }))).toEqual([
        { path: open, name: 'Garden', exists: true, current: true },
        { path: other, name: 'Harbour', exists: true, current: false },
        { path: gone, name: 'Moved', exists: false, current: false },
      ])
    })
  })

  it('lose an entry when it is forgotten, and the folder stays on disk', () => {
    withRoot((root, data) => {
      const open = makeWorkspace(root, 'Garden')
      const other = makeWorkspace(root, 'Harbour')
      saveConfig(data, { workspaceDir: open, recentWorkspaces: [open, other] })
      forgetRecentWorkspace(data, other)
      expect(loadConfig(data)).toEqual({ workspaceDir: open, recentWorkspaces: [open] })
      expect(existsSync(join(other, 'home.org'))).toBe(true)
    })
  })

  it('keep the open workspace: forgetting it is refused, with what to do first', () => {
    withRoot((root, data) => {
      const open = makeWorkspace(root, 'Garden')
      saveConfig(data, { workspaceDir: open, recentWorkspaces: [open] })
      expect(() => {
        forgetRecentWorkspace(data, open)
      }).toThrow('The open workspace stays on the list. To remove it, open another workspace first.')
      expect(loadConfig(data)?.recentWorkspaces).toEqual([open])
    })
  })

  it('forget nothing where no workspace is set up', () => {
    withRoot((root, data) => {
      expect(() => {
        forgetRecentWorkspace(data, join(root, 'Garden'))
      }).not.toThrow()
      expect(loadConfig(data)).toBeNull()
    })
  })

  it('show a folder in the file manager only when it is on the list', () => {
    withRoot((root, data) => {
      const open = makeWorkspace(root, 'Garden')
      const stranger = makeWorkspace(root, 'Stranger')
      saveConfig(data, { workspaceDir: open, recentWorkspaces: [open] })
      revealWorkspace(data, open)
      expect(showItemInFolder).toHaveBeenCalledWith(open)
      showItemInFolder.mockClear()
      expect(() => {
        revealWorkspace(data, stranger)
      }).toThrow('This workspace is no longer among your recent workspaces, so Aleph can’t show its folder.')
      expect(showItemInFolder).not.toHaveBeenCalled()
    })
  })
})
