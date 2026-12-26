// What the instance needs of the Node that runs it (the N3 plan's D34): the Unicode data the
// rules of names read, and `node:sqlite` as Node 24 has it.

import { NAME_RULES_UNICODE } from '@aleph/shared'

const OLDEST_NODE = 24

/** Whether a Unicode version such as `17.0` is at least `needed`, compared by major number and then minor. */
function reaches(version: string, needed: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number)
  const [neededMajor = 0, neededMinor = 0] = needed.split('.').map(Number)
  return major > neededMajor || (major === neededMajor && minor >= neededMinor)
}

/** One sentence for each thing `versions`, as `process.versions` gives them, is missing. None when the instance can run. */
export function runtimeProblems(versions: { node: string; unicode?: string }): string[] {
  const problems: string[] = []
  const { node, unicode } = versions
  if (unicode === undefined || !reaches(unicode, NAME_RULES_UNICODE)) {
    const found = unicode === undefined ? 'none' : `version ${unicode}`
    problems.push(`This Node has Unicode ${found}, and the instance needs Unicode ${NAME_RULES_UNICODE} or later.`)
  }
  if (Number(node.split('.')[0]) < OLDEST_NODE) problems.push(`This is Node ${node}, and the instance needs Node ${OLDEST_NODE} or later.`)
  return problems
}
