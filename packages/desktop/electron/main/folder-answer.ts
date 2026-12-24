// Whether the workspace's folder answers a read, asked off the main thread
// (backlog #34).
//
// An open reads the folder on the main thread. A read can wait: macOS holds
// the first one of the Documents folder until its question is answered, and
// a network volume that went away holds any. The first read at launch is
// made here, on a thread of its own, so what waits is the open alone: the
// window shows, and Quit works. Opening a file is enough to meet the wait,
// and has a sync service download none of it.

import { open, opendir } from 'node:fs/promises'
import { join } from 'node:path'
import { HOME_FILE } from '@aleph/org'
import { settingsPath } from './workspace-settings.js'

/** How long a launch waits for the folder before its window shows without it. The opening screen's own words come 0.3 s after that. */
export const FOLDER_GRACE_MS = 300

/** Settles once the folder has answered, with a file or a refusal: what it holds is the open's to find. */
export async function folderAnswer(dir: string): Promise<void> {
  const touch = async (opened: Promise<{ close(): Promise<void> }>) => {
    await (await opened).close()
  }
  await Promise.allSettled([touch(opendir(dir)), touch(open(join(dir, HOME_FILE))), touch(open(settingsPath(dir)))])
}

/** Whether `answer` came within `ms`. */
export function answeredWithin(answer: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(false)
    }, ms)
    void answer.then(() => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}
