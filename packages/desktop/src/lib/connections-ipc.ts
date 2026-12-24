// Settings › Connections' reads and writes from the main process, beside
// `ipc.ts` (docs/plans/mcp-and-api.md, docs/plans/claude-desktop-setup.md):
// the MCP and the local API, this computer's, and Aleph's entry in Claude
// Desktop's settings file. Each is null outside the app.

import type { ConnectionsState } from '@aleph/shared'
import { bridgeOrNone } from './bridge-or-none.js'

export async function getConnections(): Promise<ConnectionsState | null> {
  return typeof bridgeOrNone()?.getConnections === 'function' ? window.aleph.getConnections() : null
}

export async function setConnections(patch: { mcp?: boolean; api?: boolean }): Promise<ConnectionsState | null> {
  return typeof bridgeOrNone()?.setConnections === 'function' ? window.aleph.setConnections(patch) : null
}

export async function newConnectionToken(): Promise<ConnectionsState | null> {
  return typeof bridgeOrNone()?.newConnectionToken === 'function' ? window.aleph.newConnectionToken() : null
}

/** Adds Aleph to Claude Desktop's settings, or updates its entry there. */
export async function setUpClaudeDesktop(): Promise<ConnectionsState | null> {
  return typeof bridgeOrNone()?.setUpClaudeDesktop === 'function' ? window.aleph.setUpClaudeDesktop() : null
}

/** Takes Aleph out of Claude Desktop's settings. */
export async function removeFromClaudeDesktop(): Promise<ConnectionsState | null> {
  return typeof bridgeOrNone()?.removeFromClaudeDesktop === 'function' ? window.aleph.removeFromClaudeDesktop() : null
}

/** Shows Claude Desktop's settings file in the system's file manager. */
export async function showClaudeDesktopFile(): Promise<void> {
  if (typeof bridgeOrNone()?.showClaudeDesktopFile === 'function') await window.aleph.showClaudeDesktopFile()
}
