// `.aleph/settings.json` (docs/plans/workspace-settings.md,
// docs/plans/v2-self-contained-workspace.md): the defaults, a write read
// back, a broken or foreign file, each section read on its own, the sections
// at their default left out, stable sorted text, the temporary file gone
// after a write, what a folder holds kept until a write or a read, and a new
// folder starting from the open workspace's sections.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DEFAULT_APPEARANCE, DEFAULT_SIDEBAR_SETTINGS, DEFAULT_WORKSPACE_SETTINGS, numbersFor } from '@aleph/shared'
import { withIndex } from '../../test-support/with-index.js'
import {
  fileZone,
  homeTimeZone,
  numbersFromIndex,
  readWorkspaceSettings,
  recordNumbers,
  seedWorkspaceSettings,
  settingsPath,
  SETTINGS_DIR,
  workspaceSettings,
  writeSettingsToIndex,
  writeWorkspaceSettings,
} from './workspace-settings.js'
import { askCloudForFile } from './platform.js'
import { download, evict, placeholderOf } from '../../test-support/icloud-placeholders.js'

vi.mock('./platform.js', async (original) => ({ ...(await original<typeof import('./platform.js')>()), askCloudForFile: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(askCloudForFile).mockReset()
})

function withFolder(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-ws-settings-'))
  try {
    run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const fileOf = (dir: string): unknown => JSON.parse(readFileSync(settingsPath(dir), 'utf8'))
const TINT = { ...DEFAULT_APPEARANCE, accentHue: 16 }

describe('workspace settings', () => {
  it('reads the defaults from a folder with none', () => {
    withFolder((dir) => {
      expect(readWorkspaceSettings(dir)).toEqual(DEFAULT_WORKSPACE_SETTINGS)
    })
  })

  it('reads back what was written, and writes only what differs from the default', () => {
    withFolder((dir) => {
      expect(writeWorkspaceSettings(dir, { name: 'Notas', emoji: '🦊' })).toMatchObject({ name: 'Notas', emoji: '🦊' })
      expect(readWorkspaceSettings(dir)).toEqual({ ...DEFAULT_WORKSPACE_SETTINGS, name: 'Notas', emoji: '🦊' })
      writeWorkspaceSettings(dir, { emoji: null })
      expect(fileOf(dir)).toEqual({ name: 'Notas' })
      writeWorkspaceSettings(dir, { name: '  ' })
      expect(fileOf(dir)).toEqual({})
    })
  })

  it('leaves a section at its default unwritten, compared by value', () => {
    withFolder((dir) => {
      writeWorkspaceSettings(dir, {
        appearance: { ...DEFAULT_APPEARANCE },
        sidebar: {
          recentCount: 5,
          sections: [
            { id: 'pinned', shown: true },
            { id: 'recent', shown: true },
          ],
        },
        previews: { on: false, sites: {} },
        text: { size: 'default', width: 'wide' },
      })
      expect(fileOf(dir)).toEqual({ text: { size: 'default', width: 'wide' } })
    })
  })

  it('writes stable sorted text', () => {
    withFolder((dir) => {
      writeWorkspaceSettings(dir, {
        previews: { on: true, sites: { 'youtube.com': true, 'arxiv.org': false } },
        name: 'Notas',
        appearance: TINT,
        spellcheck: true,
      })
      const text = readFileSync(settingsPath(dir), 'utf8')
      const file = JSON.parse(text) as { appearance: object }
      expect(Object.keys(file)).toEqual(['appearance', 'name', 'previews', 'spellcheck'])
      expect(Object.keys(file.appearance)).toEqual(['accentHue', 'accentSat', 'chromeDepth', 'chromeHue', 'chromeSat'])
      expect(text.indexOf('arxiv.org')).toBeLessThan(text.indexOf('youtube.com'))
      // The same settings again give the same text, and no write: the file is the one renamed in.
      const written = statSync(settingsPath(dir)).ino
      writeWorkspaceSettings(dir, { name: 'Notas', spellcheck: true })
      expect(readFileSync(settingsPath(dir), 'utf8')).toBe(text)
      expect(statSync(settingsPath(dir)).ino).toBe(written)
    })
  })

  it('reads a broken or foreign file as the defaults, and says so', () => {
    withFolder((dir) => {
      mkdirSync(join(dir, SETTINGS_DIR))
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        writeFileSync(settingsPath(dir), '{"name": "Not', 'utf8')
        expect(readWorkspaceSettings(dir)).toEqual(DEFAULT_WORKSPACE_SETTINGS)
        expect(errors).toHaveBeenLastCalledWith(expect.stringContaining('could not be read; the defaults serve'), expect.any(SyntaxError))
        writeFileSync(settingsPath(dir), '["a list"]', 'utf8')
        expect(readWorkspaceSettings(dir)).toEqual(DEFAULT_WORKSPACE_SETTINGS)
        expect(errors).toHaveBeenLastCalledWith(
          expect.stringContaining('could not be read; the defaults serve'),
          expect.objectContaining({ message: 'it holds another file’s shape' }),
        )
      } finally {
        errors.mockRestore()
      }
      writeFileSync(settingsPath(dir), '{"name": 3, "emoji": "📚"}', 'utf8')
      expect(readWorkspaceSettings(dir)).toEqual({ ...DEFAULT_WORKSPACE_SETTINGS, emoji: '📚' })
    })
  })

  it('reads each section on its own: one not understood is its default, the others kept', () => {
    withFolder((dir) => {
      mkdirSync(join(dir, SETTINGS_DIR))
      writeFileSync(
        settingsPath(dir),
        JSON.stringify({
          appearance: { ...TINT, accentHue: 400 },
          // The face, gone since 2026-11-23 (D141), is read without.
          text: { face: 'mono', size: 'large', width: 'full' },
          calendar: { continuous: true },
          spellcheck: 'on',
          // From before Settings › Previews' switch: on, since a site was said yes to.
          previews: { sites: { 'youtube.com': true }, readAhead: false },
          // Quick capture's keys are this Mac's: never the workspace's.
          shortcuts: { 'row.add-tag': 'Mod+T', 'app.quick-capture': 'Ctrl+Alt+J', 'text.bold': 7 },
          sidebar: 'wide',
        }),
        'utf8',
      )
      expect(readWorkspaceSettings(dir)).toEqual({
        ...DEFAULT_WORKSPACE_SETTINGS,
        text: { size: 'large', width: 'full' },
        calendar: { continuous: true },
        previews: { on: true, sites: { 'youtube.com': true } },
        shortcuts: { 'row.add-tag': 'Mod+T' },
        sidebar: DEFAULT_SIDEBAR_SETTINGS,
      })
    })
  })

  it('keeps what a folder holds until a write or a read takes the file again', () => {
    withFolder((dir) => {
      writeWorkspaceSettings(dir, { spellcheck: true })
      // A sync's change, which the folder's kept settings haven't read.
      writeFileSync(settingsPath(dir), JSON.stringify({ spellcheck: true, calendar: { continuous: true } }), 'utf8')
      expect(workspaceSettings(dir).calendar.continuous).toBe(false)
      // A write starts from the file, the sync's change kept.
      expect(writeWorkspaceSettings(dir, { appearance: TINT })).toMatchObject({ calendar: { continuous: true }, appearance: TINT })
      expect(workspaceSettings(dir)).toMatchObject({ spellcheck: true, calendar: { continuous: true }, appearance: TINT })
      writeFileSync(settingsPath(dir), '{}', 'utf8')
      expect(workspaceSettings(dir).spellcheck).toBe(true)
      expect(readWorkspaceSettings(dir).spellcheck).toBe(false)
      expect(workspaceSettings(dir).spellcheck).toBe(false)
    })
  })

  it('a write with no session open leaves a file that doesn’t read as it was', () => {
    withFolder((dir) => {
      mkdirSync(join(dir, SETTINGS_DIR))
      // A sync caught halfway: the file holds settings this write can't read.
      const half = '{"name": "A made-up garden", "emoji": "🌵", "spellch'
      writeFileSync(settingsPath(dir), half, 'utf8')
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(writeWorkspaceSettings(dir, { spellcheck: true })).toEqual({ ...DEFAULT_WORKSPACE_SETTINGS, spellcheck: true })
        expect(errors).toHaveBeenCalledWith(expect.stringContaining('could not be read; nothing is written over it'))
      } finally {
        errors.mockRestore()
      }
      expect(readFileSync(settingsPath(dir), 'utf8')).toBe(half)
      expect(readdirSync(join(dir, SETTINGS_DIR))).toEqual(['settings.json'])
    })
  })

  it('a write with no session open leaves another file’s settings file as it was (backlog #1367)', () => {
    withFolder((dir) => {
      mkdirSync(join(dir, SETTINGS_DIR))
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        for (const other of ['{"colour": "teal", "zoom": 2}\n', '["a list"]\n', '"a line of text"\n']) {
          writeFileSync(settingsPath(dir), other, 'utf8')
          expect(fileZone(dir)).toBeNull()
          expect(readWorkspaceSettings(dir)).toEqual(DEFAULT_WORKSPACE_SETTINGS)
          expect(writeWorkspaceSettings(dir, { spellcheck: true })).toEqual({ ...DEFAULT_WORKSPACE_SETTINGS, spellcheck: true })
          expect(homeTimeZone(dir, 'Asia/Tokyo')).toBe('Asia/Tokyo')
          expect(readFileSync(settingsPath(dir), 'utf8')).toBe(other)
        }
        expect(errors).toHaveBeenCalledWith(expect.stringContaining('could not be read; nothing is written over it'))
      } finally {
        errors.mockRestore()
      }
      expect(readdirSync(join(dir, SETTINGS_DIR))).toEqual(['settings.json'])
    })
  })

  // #1400 for iCloud, which is asked for the file; #1942 for Nextcloud, which Aleph can't ask (docs/plans/sync-placeholders.md).
  for (const [service, code] of [
    ['iCloud', 'CLOUD_ONLY'],
    ['Nextcloud', 'NEXTCLOUD_ONLY'],
  ] as const) {
    it(`a write with no session open leaves a settings file ${service} keeps online only as it is, reads it as unreadable with ${code}, and reads no zone from it`, async () => {
      withFolder((dir) => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
        writeWorkspaceSettings(dir, { timeZone: 'Europe/Lisbon' })
        evict(settingsPath(dir), service)
        writeWorkspaceSettings(dir, { spellcheck: true })
        expect(existsSync(settingsPath(dir))).toBe(false)
        expect(readdirSync(join(dir, SETTINGS_DIR))).toEqual([basename(placeholderOf(settingsPath(dir), service))])
        expect(fileZone(dir)).toBeNull()
        expect(readWorkspaceSettings(dir)).toEqual(DEFAULT_WORKSPACE_SETTINGS)
        expect(errors).toHaveBeenCalledWith(
          expect.stringContaining('the defaults serve'),
          expect.objectContaining({ code, message: `${service} keeps it online only` }),
        )
        download(settingsPath(dir))
      })
      await Promise.resolve()
      expect(
        vi
          .mocked(askCloudForFile)
          .mock.calls.flat()
          .map((file) => basename(file)),
      ).toEqual(service === 'iCloud' ? ['settings.json'] : [])
    })
  }

  it('leaves no temporary file behind', () => {
    withFolder((dir) => {
      writeWorkspaceSettings(dir, { name: 'Notas' })
      expect(readdirSync(join(dir, SETTINGS_DIR))).toEqual(['settings.json'])
    })
  })
})

describe('a folder with no settings yet', () => {
  it('starts from the open workspace’s sections, its name and emoji its own', () => {
    withFolder((root) => {
      const open = join(root, 'open')
      const fresh = join(root, 'fresh')
      mkdirSync(open)
      mkdirSync(fresh)
      writeWorkspaceSettings(open, { name: 'Notas', emoji: '🦊', appearance: TINT, shortcuts: { 'row.add-tag': 'Mod+T' } })
      seedWorkspaceSettings(fresh, open)
      expect(fileOf(fresh)).toEqual({ appearance: TINT, shortcuts: { 'row.add-tag': 'Mod+T' } })
      expect(readWorkspaceSettings(fresh)).toMatchObject({ name: null, emoji: null, appearance: TINT })
    })
  })

  it('keeps its own once it has them, and is written even when the open workspace’s are the defaults', () => {
    withFolder((root) => {
      const open = join(root, 'open')
      const plain = join(root, 'plain')
      const own = join(root, 'own')
      for (const dir of [open, plain, own]) mkdirSync(dir)
      seedWorkspaceSettings(plain, open)
      expect(fileOf(plain)).toEqual({})
      writeWorkspaceSettings(own, { spellcheck: true })
      writeWorkspaceSettings(open, { appearance: TINT })
      seedWorkspaceSettings(own, open)
      seedWorkspaceSettings(plain, open)
      expect(fileOf(own)).toEqual({ spellcheck: true })
      expect(fileOf(plain)).toEqual({})
    })
  })
})

describe('the numbers (FX2 step 8)', () => {
  it('are recorded at the first open from the Mac’s region: a point and `,` for one, a comma and `;` for another', () => {
    withFolder((dir) => {
      expect(readWorkspaceSettings(dir).numbers).toBeNull()
      expect(recordNumbers(dir, 'pt-PT')).toEqual({ decimalMark: ',', separator: ';' })
      expect(fileOf(dir)).toEqual({ numbers: { decimalMark: ',', separator: ';' } })
      expect(readWorkspaceSettings(dir).numbers).toEqual({ decimalMark: ',', separator: ';' })
    })
  })

  it('are recorded once: a second open on a Mac of another region leaves them as they are', () => {
    withFolder((dir) => {
      recordNumbers(dir, 'en-GB')
      expect(recordNumbers(dir, 'pt-PT')).toEqual({ decimalMark: '.', separator: ',' })
      writeWorkspaceSettings(dir, { numbers: numbersFor('.', ';') })
      expect(recordNumbers(dir, 'pt-PT')).toEqual({ decimalMark: '.', separator: ';' })
      expect(fileOf(dir)).toEqual({ numbers: { decimalMark: '.', separator: ';' } })
    })
  })

  it('read from the index’s two rows, and none while it holds none', () => {
    withIndex('', (ctx) => {
      expect(numbersFromIndex(ctx.db)).toBeNull()
      writeSettingsToIndex(ctx.db, { ...DEFAULT_WORKSPACE_SETTINGS, numbers: numbersFor('.', ';') }, 1)
      expect(numbersFromIndex(ctx.db)).toEqual({ decimalMark: '.', separator: ';' })
      writeSettingsToIndex(ctx.db, { ...DEFAULT_WORKSPACE_SETTINGS, numbers: numbersFor(',') }, 2)
      expect(numbersFromIndex(ctx.db)).toEqual({ decimalMark: ',', separator: ';' })
    })
  })
})
