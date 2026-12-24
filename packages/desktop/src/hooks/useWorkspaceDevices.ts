import { useEffect, useState } from 'react'
import type { WorkspaceDevices } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { now } from '@aleph/shared/clock'

/** How often the list is read again: the beat each running computer writes its file at (EA13b). */
const EVERY_MS = 30_000

/**
 * The devices that share the workspace (EA13c), as Settings › Workspace
 * shows them, with the time they were read at: read as it mounts and again
 * every 30 seconds, so a row's text follows its device in place. Null
 * without the document.
 */
export function useWorkspaceDevices(): { list: WorkspaceDevices; now: number } | null {
  const [read, setRead] = useState<{ list: WorkspaceDevices; now: number } | null>(null)
  useEffect(() => {
    let alive = true
    const again = () => {
      localDataService.listDevices().then(
        list => {
          if (alive) setRead(list === null ? null : { list, now: now() })
        },
        () => {},
      )
    }
    again()
    const timer = setInterval(again, EVERY_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])
  return read
}
