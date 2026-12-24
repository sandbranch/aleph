// Workspace configuration.
//
// A single JSON file in the app data directory recording which folder is
// the workspace (docs/plans/workspace-vault.md), and which ones were open
// recently. Deliberately tiny: everything else about the workspace lives
// in the folder itself.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CONFIG_FILE_NAME = 'config.json'

export interface WorkspaceConfig {
  /** The workspace folder. */
  workspaceDir: string
  /** Most recent first, the current workspace included. Folder paths. */
  recentWorkspaces: string[]
  /** A rename of the workspace's folder under way (#1694, `workspace-rename.ts`): it ends with the config's paths written, which drop this. */
  moving?: { from: string; to: string }
}

function configPath(appDataDir: string): string {
  return join(appDataDir, CONFIG_FILE_NAME)
}

function readRaw(appDataDir: string): Record<string, unknown> | null {
  const path = configPath(appDataDir)
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  } catch (err) {
    console.warn('[config] the config can’t be read, so the setup screen opens:', err instanceof Error ? err.message : err)
    // A corrupt config must not block startup — the user is sent to the
    // setup screen instead, and their org file is untouched.
    return null
  }
}

function readRecents(raw: Record<string, unknown>): string[] {
  return Array.isArray(raw['recentWorkspaces'])
    ? raw['recentWorkspaces'].filter((p): p is string => typeof p === 'string' && p !== '')
    : []
}

/** Returns null when no workspace folder has been configured yet. */
export function loadConfig(appDataDir: string): WorkspaceConfig | null {
  const raw = readRaw(appDataDir)
  if (raw === null) return null
  const dir = raw['workspaceDir']
  if (typeof dir !== 'string' || dir === '') return null
  const moving = raw['moving']
  const m = typeof moving === 'object' && moving !== null ? (moving as Record<string, unknown>) : null
  const from = m?.['from']
  const to = m?.['to']
  return {
    workspaceDir: dir,
    recentWorkspaces: readRecents(raw),
    ...(typeof from === 'string' && typeof to === 'string' && from !== '' && to !== '' ? { moving: { from, to } } : {}),
  }
}

export function saveConfig(appDataDir: string, cfg: WorkspaceConfig): void {
  mkdirSync(appDataDir, { recursive: true })
  writeFileSync(configPath(appDataDir), `${JSON.stringify(cfg, null, 2)}\n`, 'utf8')
}
