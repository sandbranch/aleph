// The text of a GitHub release (scripts/release.ts): one line on how to get it,
// then the pull requests other people made that ship in it, each with its author.

/** A pull request as GitHub's REST API lists it, the parts read here. */
export interface PullRequest {
  number: number
  title: string
  html_url: string
  merged_at: string | null
  merge_commit_sha: string | null
  user: { login: string; type: string } | null
}

/** The merged pull requests of people other than `owner` whose merge commit is among `commits`, oldest first. */
export function outsidePulls(pulls: readonly PullRequest[], commits: ReadonlySet<string>, owner: string): PullRequest[] {
  return pulls
    .filter((p) => p.merged_at !== null && p.merge_commit_sha !== null && commits.has(p.merge_commit_sha))
    .filter((p) => p.user !== null && p.user.type !== 'Bot' && p.user.login !== owner)
    .sort((a, b) => a.number - b.number)
}

export function releaseNotes(version: string, contributed: readonly PullRequest[]): string {
  const intro = `Aleph ${version}. Download the disk image, or let a running Aleph update itself.`
  if (contributed.length === 0) return intro
  const lines = contributed.map((p) => `- ${p.title}, by @${p.user?.login ?? ''} in [#${String(p.number)}](${p.html_url})`)
  return `${intro}\n\n### Contributions\n\nThank you to everyone who sent a change:\n\n${lines.join('\n')}`
}
