import { useCallback, useEffect, useState } from 'react'
import type { ConnectionsState } from '@aleph/shared'
import {
  getConnections,
  newConnectionToken,
  removeFromClaudeDesktop,
  setConnections,
  setUpClaudeDesktop,
  showClaudeDesktopFile,
} from '../lib/connections-ipc.js'

/**
 * Settings › Connections' state and what its page can do with it
 * (docs/plans/mcp-and-api.md, docs/plans/claude-desktop-setup.md). `initial`
 * is what the pane read as it switched here, so the page draws whole; without
 * it the hook reads its own. Claude Desktop's settings file is read again
 * each time the window comes to the front, since Claude, or a policy, may
 * have changed it meanwhile. `writing` holds while Set up or Remove writes.
 */
export function useConnections(initial: ConnectionsState | null | undefined) {
  const [state, setState] = useState<ConnectionsState | null>(initial ?? null)
  const [writing, setWriting] = useState(false)
  useEffect(() => {
    let live = true
    const read = () => {
      void getConnections().then((s) => {
        if (live) setState(s)
      })
    }
    if (initial === undefined) read()
    window.addEventListener('focus', read)
    return () => {
      live = false
      window.removeEventListener('focus', read)
    }
  }, [initial])
  const write = useCallback(async (call: () => Promise<ConnectionsState | null>) => {
    setWriting(true)
    try {
      setState(await call())
    } finally {
      setWriting(false)
    }
  }, [])
  return {
    state,
    writing,
    set: (patch: { mcp?: boolean; api?: boolean }) => write(() => setConnections(patch)),
    newToken: () => write(newConnectionToken),
    setUpClaude: () => write(setUpClaudeDesktop),
    removeClaude: () => write(removeFromClaudeDesktop),
    showClaudeFile: showClaudeDesktopFile,
  }
}
