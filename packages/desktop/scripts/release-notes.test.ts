import { describe, expect, it } from 'vitest'

import { outsidePulls, releaseNotes, type PullRequest } from './release-notes'

const pull = (number: number, login: string, more: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title: `change ${String(number)}`,
  html_url: `https://example.com/pull/${String(number)}`,
  merged_at: '2026-01-02T00:00:00Z',
  merge_commit_sha: `sha${String(number)}`,
  user: { login, type: 'User' },
  ...more,
})

describe('the text of a release', () => {
  it("names other people's pull requests that ship in it, oldest first", () => {
    const pulls = [
      pull(7, 'dana'),
      pull(6, 'owner'),
      pull(5, 'robin', { merged_at: null }),
      pull(4, 'helper', { user: { login: 'helper', type: 'Bot' } }),
      pull(3, 'robin'),
      pull(2, 'dana'),
    ]
    const shipped = outsidePulls(pulls, new Set(['sha7', 'sha6', 'sha5', 'sha4', 'sha3']), 'owner')
    expect(shipped.map((p) => p.number)).toEqual([3, 7])
    const text = releaseNotes('1.2.3', shipped)
    expect(text).toContain('- change 3, by @robin in [#3](https://example.com/pull/3)\n- change 7, by @dana')
  })

  it('says only how to get it when nobody else sent a change', () => {
    expect(releaseNotes('1.2.3', [])).toBe('Aleph 1.2.3. Download the disk image, or let a running Aleph update itself.')
  })
})
