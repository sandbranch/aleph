// The window's controls where the system draws none over a hidden title bar
// (`windowControls`): Windows and Linux ask for Electron's overlay, the Mac
// keeps its traffic lights. Found by the Ports run of 2026-12-01: the Windows
// build had no minimize, maximize or close at all.

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WINDOW_CONTROLS_HEIGHT, claudeDesktopFolder, windowControls, windowsClaudeFolder } from './platform.js'

describe('windowControls', () => {
  it('asks for none on the Mac, whose traffic lights stay', () => {
    expect(windowControls('darwin', false)).toBeNull()
    expect(windowControls('darwin', true)).toBeNull()
  })

  it('asks for the overlay on Windows and Linux, on no ground of its own, its symbols in the theme’s ink', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const light = windowControls(platform, false)
      const dark = windowControls(platform, true)
      expect(light).toEqual({ color: '#00000000', symbolColor: '#15161e', height: WINDOW_CONTROLS_HEIGHT })
      expect(dark).toEqual({ color: '#00000000', symbolColor: '#e8e9f2', height: WINDOW_CONTROLS_HEIGHT })
    }
  })

  it('is as tall as the chrome band, so its symbols sit on the titlebar’s line', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../../src/styles/outliner.css'), 'utf8')
    const px = (name: string) => Number(new RegExp(`${name}:\\s*(\\d+)px`).exec(css)?.[1])
    expect(css).toMatch(/--chrome-band:\s*calc\(2 \* var\(--titlebar-top\) \+ var\(--titlebar-height\)\)/)
    expect(WINDOW_CONTROLS_HEIGHT).toBe(2 * px('--titlebar-top') + px('--titlebar-height'))
  })
})

/** A spawned child as the fake `spawn` gives it: its `once` listeners kept, so a test can fire `'close'`. */
interface FakeChild {
  once: ReturnType<typeof vi.fn>
  unref: ReturnType<typeof vi.fn>
  listeners: Map<string, () => void>
}

/** What the computer-facing functions run on a platform: a child process and a host name, both fakes. */
async function loadOn(platform: NodeJS.Platform, host = 'studio.local') {
  const execFile = vi.fn()
  const execFileSync = vi.fn()
  const children: FakeChild[] = []
  const spawn = vi.fn(() => {
    const listeners = new Map<string, () => void>()
    const child: FakeChild = {
      once: vi.fn((event: string, listener: () => void) => {
        listeners.set(event, listener)
        return child
      }),
      unref: vi.fn(),
      listeners,
    }
    children.push(child)
    return child
  })
  vi.resetModules()
  vi.doMock('node:child_process', () => ({ execFile, execFileSync, spawn }))
  vi.doMock('node:os', () => ({ hostname: () => host }))
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    const platformModule = await import('./platform.js')
    return { ...platformModule, execFile, execFileSync, spawn, children }
  } finally {
    if (original !== undefined) Object.defineProperty(process, 'platform', original)
  }
}

/** A child process that ends at once, with `error`, as `execFile`'s callback says. */
const answering =
  (error: Error | null) =>
  (_file: string, _args: string[], done: (error: Error | null) => void): void => {
    done(error)
  }

describe('this computer', () => {
  afterEach(() => {
    vi.doUnmock('node:child_process')
    vi.doUnmock('node:os')
    vi.resetModules()
  })

  it('is named, on a Mac, as Sharing shows it', async () => {
    const mac = await loadOn('darwin')
    mac.execFileSync.mockReturnValue('Studio Mac\n')
    expect(mac.computerName()).toBe('Studio Mac')
    expect(mac.execFileSync).toHaveBeenCalledWith('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 })
  })

  it('is named by its host, without .local, when a Mac says an empty name', async () => {
    const mac = await loadOn('darwin', 'studio.local')
    mac.execFileSync.mockReturnValue('  \n')
    expect(mac.computerName()).toBe('studio')
  })

  it('has no name for a Mac whose name cannot be read now', async () => {
    const mac = await loadOn('darwin')
    mac.execFileSync.mockImplementation(() => {
      throw new Error('timed out')
    })
    expect(mac.computerName()).toBeNull()
  })

  it('is named by its host elsewhere, and asks no process', async () => {
    for (const platform of ['win32', 'linux'] as const) {
      const other = await loadOn(platform, 'desk-pc.local')
      expect(other.computerName()).toBe('desk-pc')
      expect(other.hostName()).toBe('desk-pc')
      expect(other.execFileSync).not.toHaveBeenCalled()
    }
  })

  it('says the platform’s own word for itself', async () => {
    expect((await loadOn('darwin')).thisComputerWord()).toBe('This Mac')
    expect((await loadOn('win32')).thisComputerWord()).toBe('This PC')
    expect((await loadOn('linux')).thisComputerWord()).toBe('This computer')
  })
})

describe('the background band', () => {
  afterEach(() => {
    vi.doUnmock('node:child_process')
    vi.doUnmock('node:os')
    vi.resetModules()
  })

  it('puts a process in with -b and out with -B on a Mac, and says what taskpolicy answered', async () => {
    const mac = await loadOn('darwin')
    mac.execFile.mockImplementation(answering(null))
    const done = vi.fn()
    mac.backgroundBand(4242, true, done)
    mac.backgroundBand(4242, false, done)
    expect(mac.execFile).toHaveBeenNthCalledWith(1, '/usr/sbin/taskpolicy', ['-b', '-p', '4242'], expect.any(Function))
    expect(mac.execFile).toHaveBeenNthCalledWith(2, '/usr/sbin/taskpolicy', ['-B', '-p', '4242'], expect.any(Function))
    expect(done).toHaveBeenNthCalledWith(1, null)
    expect(done).toHaveBeenNthCalledWith(2, null)
    mac.execFile.mockImplementation(answering(new Error('no such process')))
    mac.backgroundBand(4242, true, done)
    expect(done).toHaveBeenLastCalledWith('no such process')
  })

  it('changes nothing elsewhere, and says it went well', async () => {
    const other = await loadOn('linux')
    const done = vi.fn()
    other.backgroundBand(4242, true, done)
    expect(done).toHaveBeenCalledWith(null)
    expect(other.execFile).not.toHaveBeenCalled()
  })
})

describe('the system’s appearance and its file manager', () => {
  afterEach(() => {
    vi.doUnmock('node:child_process')
    vi.doUnmock('node:os')
    vi.resetModules()
  })

  it('is read live on a Mac, dark when it says Dark, and left to the caller elsewhere', async () => {
    const mac = await loadOn('darwin')
    expect(mac.liveSystemScheme(() => 'Dark')).toBe('dark')
    expect(mac.liveSystemScheme(() => undefined)).toBe('light')
    const other = await loadOn('win32')
    expect(other.liveSystemScheme(() => 'Dark')).toBeNull()
  })

  it('shows every file selected in Finder, and the first alone where osascript fails', async () => {
    const mac = await loadOn('darwin')
    const showOne = vi.fn()
    mac.execFile.mockImplementation(answering(null))
    mac.revealFiles(['/a/one.org', '/a/two.org'], showOne)
    expect(mac.execFile.mock.calls[0]?.[0]).toBe('/usr/bin/osascript')
    expect(mac.execFile.mock.calls[0]?.[1]).toEqual(expect.arrayContaining(['/a/one.org', '/a/two.org']))
    expect(showOne).not.toHaveBeenCalled()
    mac.execFile.mockImplementation(answering(new Error('osascript failed')))
    mac.revealFiles(['/a/one.org', '/a/two.org'], showOne)
    expect(showOne).toHaveBeenCalledExactlyOnceWith('/a/one.org')
  })

  it('opens the file manager on the first file elsewhere, and does nothing for none', async () => {
    const other = await loadOn('linux')
    const showOne = vi.fn()
    other.revealFiles(['/a/one.org', '/a/two.org'], showOne)
    expect(showOne).toHaveBeenCalledExactlyOnceWith('/a/one.org')
    expect(other.execFile).not.toHaveBeenCalled()
    other.revealFiles([], showOne)
    expect(showOne).toHaveBeenCalledOnce()
  })
})

describe('asking iCloud for a file (#1363)', () => {
  afterEach(() => {
    vi.doUnmock('node:child_process')
    vi.doUnmock('node:os')
    vi.resetModules()
  })

  it('asks iCloud for the file through osascript’s bridge on a Mac', async () => {
    const mac = await loadOn('darwin')
    mac.askCloudForFile('/w/library/2026-10.org')
    expect(mac.execFile).toHaveBeenCalledWith(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', expect.stringContaining('startDownloadingUbiquitousItemAtURLError'), '/w/library/2026-10.org'],
      expect.any(Function),
    )
  })

  it('asks no process elsewhere', async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const other = await loadOn(platform)
      other.askCloudForFile('/w/library/2026-10.org')
      expect(other.execFile).not.toHaveBeenCalled()
    }
  })

  it('asks for several files in one request (#1400)', async () => {
    const mac = await loadOn('darwin')
    mac.askCloudForFile('/w/.aleph/trash.org', '/w/.aleph/settings.json')
    expect(mac.execFile).toHaveBeenCalledExactlyOnceWith(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', expect.stringContaining('argv.map'), '/w/.aleph/trash.org', '/w/.aleph/settings.json'],
      expect.any(Function),
    )
    mac.askCloudForFile()
    expect(mac.execFile).toHaveBeenCalledOnce()
  })
})

describe('files whose bytes a sync service keeps online only (#1399)', () => {
  afterEach(() => {
    vi.doUnmock('node:child_process')
    vi.doUnmock('node:os')
    vi.resetModules()
  })

  it('is one whose flags hold SF_DATALESS, on a Mac, read by stat', async () => {
    const mac = await loadOn('darwin')
    mac.execFileSync.mockReturnValue('40000060\n')
    expect(mac.isOnlineOnly('/w/a.org')).toBe(true)
    expect(mac.execFileSync).toHaveBeenCalledWith('/usr/bin/stat', ['-f', '%Xf', '/w/a.org'], { encoding: 'utf8', timeout: 2000 })
    mac.execFileSync.mockReturnValue('20\n')
    expect(mac.isOnlineOnly('/w/a.org')).toBe(false)
    mac.execFileSync.mockImplementation(() => {
      throw new Error('no such file')
    })
    expect(mac.isOnlineOnly('/w/a.org')).toBe(false)
  })

  it('is none elsewhere, and asks no process', async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const other = await loadOn(platform)
      expect(other.isOnlineOnly('/w/a.org')).toBe(false)
      expect(other.execFileSync).not.toHaveBeenCalled()
    }
  })

  it('has the files downloaded by one cat of their own, each file read by one at a time, and nothing elsewhere', async () => {
    const mac = await loadOn('darwin')
    mac.downloadByReading('/w/a.org', '/w/b.org')
    expect(mac.spawn).toHaveBeenCalledExactlyOnceWith('/bin/cat', ['/w/a.org', '/w/b.org'], { stdio: 'ignore', timeout: 120_000 })
    expect(mac.children[0]?.unref).toHaveBeenCalledOnce()
    mac.downloadByReading('/w/a.org', '/w/c.org')
    expect(mac.spawn).toHaveBeenLastCalledWith('/bin/cat', ['/w/c.org'], { stdio: 'ignore', timeout: 120_000 })
    mac.children[0]?.listeners.get('close')?.()
    mac.downloadByReading('/w/a.org')
    expect(mac.spawn).toHaveBeenCalledTimes(3)
    expect(mac.spawn).toHaveBeenLastCalledWith('/bin/cat', ['/w/a.org'], { stdio: 'ignore', timeout: 120_000 })
    const other = await loadOn('linux')
    other.downloadByReading('/w/a.org')
    expect(other.spawn).not.toHaveBeenCalled()
  })
})

// Where Aleph looks for Claude Desktop's settings (docs/plans/claude-desktop-setup.md):
// the Mac's Application Support, Windows' folders once checked on a Windows
// machine (part 3), nothing on Linux, and a stand-in under test on any of them.
describe('Claude Desktop’s settings folder', () => {
  it('is in Application Support on the Mac, and looked for nowhere else until checked there', () => {
    expect(claudeDesktopFolder('darwin', {}, '/Users/ana')).toBe('/Users/ana/Library/Application Support/Claude')
    expect(claudeDesktopFolder('win32', { APPDATA: 'C:/Users/ana/AppData/Roaming' }, 'C:/Users/ana')).toBeNull()
    expect(claudeDesktopFolder('linux', {}, '/home/ana')).toBeNull()
  })

  it('is the stand-in a test names, on every system', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      expect(claudeDesktopFolder(platform, { ALEPH_CLAUDE_DESKTOP_DIR: '/tmp/stand-in' }, '/Users/ana')).toBe('/tmp/stand-in')
    }
  })

  it('on Windows is the Store build’s own copy when it exists, and the roaming folder otherwise', () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-windows-claude-'))
    try {
      const env = { APPDATA: join(root, 'Roaming'), LOCALAPPDATA: join(root, 'Local') }
      expect(windowsClaudeFolder(env)).toBe(join(root, 'Roaming', 'Claude'))
      // Another app's package, and Claude's with no copy of its own, leave the roaming folder.
      mkdirSync(join(root, 'Local', 'Packages', 'Claude_pzs8sxrjxfjjc'), { recursive: true })
      mkdirSync(join(root, 'Local', 'Packages', 'Microsoft.Paint_8wekyb3d8bbwe', 'LocalCache', 'Roaming', 'Claude'), { recursive: true })
      expect(windowsClaudeFolder(env)).toBe(join(root, 'Roaming', 'Claude'))
      const store = join(root, 'Local', 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude')
      mkdirSync(store, { recursive: true })
      expect(windowsClaudeFolder(env)).toBe(store)
      expect(windowsClaudeFolder({})).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
