// What the Claude Code hooks decide, as functions of data (docs/quality/gates.md,
// The Claude Code hooks; stage CH1 step 7 of docs/plans/code-health.md). The
// three hook scripts read the JSON Claude Code sends on stdin and call these;
// `scripts/quality/claude-hooks.test.ts` holds each one with fixtures.
//
// Plain JavaScript with no dependency: a hook starts in a fraction of a second.
import path from 'node:path'

/** Where the override is read from: set in the environment Claude Code starts with, by the person running it. */
export const OVERRIDE_VAR = 'ALEPH_GATES_OVERRIDE'

/**
 * Who makes a change the hooks refuse: the gates session, which runs with the
 * override, decides what weakens nothing and takes the rest to the user
 * (docs/quality/gates.md, What reaches the user). Named here so a refused
 * session knows whom to hand the change to.
 */
const GATES_SESSION =
  `The gates session is the one started with ${OVERRIDE_VAR}. It is named Gates in ListAgents, its working note on the board gives the name it runs under, and SendMessage reaches it. ` +
  `When no gates session is running, tell the user, who starts one with ${OVERRIDE_VAR}=<reason> claude.`

/** The refusal of a `ratchet:` commit without the override. */
const RATCHET_MESSAGE =
  'A commit that starts with `ratchet:` says a number the gates hold may rise, and only the gates session makes one. ' +
  'Hand it the change and the reason: it commits a routine raise itself and takes any other raise to the user (docs/quality/gates.md, The override). ' +
  GATES_SESSION

/** Files a session may not change: each holds a gate, a number a gate counts, or the hooks themselves. A change goes through the gates session. */
export const PROTECTED_FILES = [
  'eslint.config.mjs',
  'eslint-suppressions.json',
  'knip.json',
  '.dependency-cruiser.cjs',
  '.dependency-cruiser-known-violations.json',
  '.jscpd.json',
  '.jscpd-baseline.json',
  '.prettierrc.json',
  '.prettierignore',
  '.gitleaksignore',
  'lefthook.yml',
  'docs/quality/baseline.json',
  'docs/quality/ratchet.json',
  'docs/quality/file-size-ceilings.json',
  'docs/quality/readme-rules.json',
  'docs/quality/advisories-known.json',
  'docs/quality/dependencies-known.json',
  'packages/desktop/audit/budgets.json',
  'scripts/quality/ratchet.ts',
  'scripts/quality/ratchet-lib.ts',
  'scripts/quality/supply-chain-lib.ts',
  'scripts/quality/audit-deps.ts',
  'scripts/quality/check-dependencies.ts',
  '.claude/settings.json',
  '.claude/settings.local.json',
]

/** Folders whose every file is protected. */
export const PROTECTED_FOLDERS = ['scripts/quality/eslint-rules/', 'scripts/quality/hooks/', '.claude/hooks/', '.github/workflows/', '.git/hooks/']

/** True when `rel` (a path from the repo root, with `/`) is protected. */
export function isProtected(rel) {
  const p = rel.replace(/^\.\//, '')
  return PROTECTED_FILES.includes(p) || PROTECTED_FOLDERS.some((f) => p.startsWith(f))
}

/**
 * True for a Claude Code settings file or hooks folder wherever it sits, the
 * user's own included: the override variable could be set in one.
 */
export function isClaudeConfig(abs) {
  const p = abs.split(path.sep).join('/')
  return /(^|\/)\.claude\/(settings(\.local)?\.json|hooks\/)/.test(p)
}

/** Why a file is protected, for the message a session reads. */
export function protectedMessage(rel) {
  return (
    `${rel} is protected: it holds a gate (a lint, a size, a boundary, a number the ratchet keeps) or the hooks that run them, and a session that changes it can loosen the gate it answers to. ` +
    'Fix the code the gate complains about first. When this file itself has to change, hand the change to the gates session: send it the diff and the reason. ' +
    'It reads the diff, commits a change that weakens nothing, and takes a change that weakens a protection to the user (docs/quality/gates.md, What reaches the user). ' +
    GATES_SESSION
  )
}

// ------------------------------------------------------------ a shell command, read as words

/**
 * Splits a command into segments of words. Quotes group, backslash escapes,
 * `;` `&&` `||` `|` `&` and a newline end a segment, and a redirection
 * (`>`, `>>`, `2>`, `&>`) is a word of its own. Not a shell: it reads the
 * shapes a session writes (and `$(…)` is left whole in a word).
 */
export function segments(command) {
  const out = []
  let words = []
  let cur = ''
  let has = false
  let quote = null
  const endWord = () => {
    if (has) words.push(cur)
    cur = ''
    has = false
  }
  const endSegment = () => {
    endWord()
    if (words.length > 0) out.push(words)
    words = []
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (quote !== null) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < command.length) cur += command[++i]
      else cur += c
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      has = true
    } else if (c === '\\' && i + 1 < command.length) {
      cur += command[++i]
      has = true
    } else if (c === ' ' || c === '\t') endWord()
    else if (c === '\n' || c === ';') endSegment()
    else if (c === '&' || c === '|') {
      if (c === '&' && command[i + 1] === '>') {
        endWord()
        words.push('&>')
        i++
      } else {
        if (command[i + 1] === c) i++
        endSegment()
      }
    } else if (c === '>') {
      endWord()
      if (/^\d+$/.test(words[words.length - 1] ?? '')) words.pop()
      if (command[i + 1] === '>') {
        words.push('>>')
        i++
      } else words.push('>')
    } else {
      cur += c
      has = true
    }
  }
  endSegment()
  return out
}

/** Words that are not environment assignments (`A=1 git commit`) and not a `sudo`/`env`/`command` prefix. */
function commandWords(words) {
  let i = 0
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || ['env', 'command', 'sudo', 'time', 'nohup'].includes(words[i]))) i++
  return words.slice(i)
}

const GIT_VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'])
const COMMIT_VALUE_FLAGS = new Set([
  '-m',
  '-F',
  '-C',
  '-c',
  '-t',
  '--message',
  '--file',
  '--author',
  '--date',
  '--template',
  '--cleanup',
  '--reuse-message',
  '--reedit-message',
  '--fixup',
  '--squash',
  '--trailer',
  '-S',
  '--gpg-sign',
])

/** `git [options] <subcommand> args…` as { sub, args, options }, or null when the words are not a git command. */
function git(words) {
  const w = commandWords(words)
  if (w[0] !== 'git' && !w[0]?.endsWith('/git')) return null
  const options = []
  let i = 1
  while (i < w.length && w[i].startsWith('-')) {
    options.push(w[i])
    if (GIT_VALUE_FLAGS.has(w[i])) options.push(w[++i] ?? '')
    i++
  }
  return { sub: w[i] ?? '', args: w.slice(i + 1), options }
}

// ------------------------------------------------------------ the verdict on a shell command

const MUTATORS = new Set(['mv', 'cp', 'rm', 'tee', 'truncate', 'dd', 'install', 'ln', 'patch', 'unlink', 'rsync', 'ed', 'ex'])
const GIT_MUTATORS = new Set(['checkout', 'restore', 'apply', 'am', 'stash', 'reset', 'clean', 'rm', 'mv', 'update-index', 'cherry-pick', 'revert'])

/** Does a word name a protected path (relative to the repo root, or ending in it)? */
function namesProtected(word) {
  const w = word.replace(/^["']|["']$/g, '').replace(/^\.\//, '')
  if (w === '' || w.startsWith('-')) return null
  for (const f of PROTECTED_FILES) if (w === f || w.endsWith(`/${f}`)) return f
  for (const d of PROTECTED_FOLDERS) if (w.startsWith(d) || w.includes(`/${d}`) || w === d.slice(0, -1) || w.endsWith(`/${d.slice(0, -1)}`)) return d
  return null
}

/**
 * What a shell command may not do from a session. Returns a message when it
 * may not, null when it may. The rules: skip the commit's checks
 * (`--no-verify`, `git commit -n`, `LEFTHOOK=0`, a hooks path of its own,
 * removing the hooks), freeze new violations (`eslint --suppress-all`), write
 * a protected file (a redirect, `sed -i`, `mv`, `git checkout <rev> -- file`
 * and the like), and make a `ratchet:` commit, which is the user's word that
 * a number may rise. With the override variable set, every rule but the first
 * stands aside.
 */
export function bashVerdict(command, env = process.env) {
  const overridden = typeof env[OVERRIDE_VAR] === 'string' && env[OVERRIDE_VAR] !== ''
  for (const words of segments(command)) {
    // Skipping the hooks. Never allowed from a session: the override is for editing a file, not for passing the commit's checks.
    for (const w of words) {
      if (/^(LEFTHOOK|HUSKY)=(0|false)$/.test(w))
        return 'LEFTHOOK=0 and HUSKY=0 turn the commit hooks off. A gate in the way gets fixed; if it is wrong, tell the user.'
      if (/^(LEFTHOOK_EXCLUDE)=/.test(w)) return 'LEFTHOOK_EXCLUDE turns commit-hook jobs off. A gate in the way gets fixed; if it is wrong, tell the user.'
    }
    const cmd = commandWords(words)
    const lh = cmd.indexOf('lefthook')
    if (lh >= 0 && ['uninstall', 'reset'].includes(cmd[lh + 1])) return "Uninstalling the git hooks is the user's call."
    const g = git(words)
    if (g !== null) {
      if (g.options.some((o) => /^core\.hooksPath=/.test(o))) return 'A hooks path of its own skips the commit hooks. Fix what the gate reports.'
      if (g.sub === 'config' && g.args.some((a) => /^core\.hooksPath$/.test(a)))
        return 'Setting core.hooksPath turns the commit hooks off. Fix what the gate reports.'
      if (['commit', 'push', 'merge', 'rebase', 'cherry-pick', 'am', 'revert', 'pull'].includes(g.sub) && g.args.includes('--no-verify'))
        return '--no-verify skips the commit hooks (lint, type check, knip, dependency-cruiser, jscpd, secrets, the ratchet). A gate in the way gets fixed; if it is wrong, tell the user.'
      if (g.sub === 'commit') {
        let message = false
        for (let i = 0; i < g.args.length; i++) {
          const a = g.args[i]
          if (COMMIT_VALUE_FLAGS.has(a)) {
            // The marker counts on the first line of the message, which the first -m holds.
            if ((a === '-m' || a === '--message') && !message) {
              message = true
              if (!overridden && /^\s*ratchet(\([^)]*\))?:/.test(g.args[i + 1] ?? '')) return RATCHET_MESSAGE
            }
            i++
            continue
          }
          if (/^-[A-Za-z]*n[A-Za-z]*$/.test(a))
            return '`git commit -n` is --no-verify: it skips the commit hooks. A gate in the way gets fixed; if it is wrong, tell the user.'
        }
      }
    }
    // Freezing new violations.
    if (cmd.some((w) => /(^|\/)eslint(\.js)?$/.test(w)) && cmd.some((w) => /^--suppress-(all|rule)(=|$)/.test(w))) {
      if (!overridden)
        return '`eslint --suppress-all` and `--suppress-rule` freeze new violations in eslint-suppressions.json. Fix the code the rule reports; `pnpm lint:prune` lowers the file when violations were fixed.'
    }
    if (overridden) continue
    // Writing a protected file.
    const verb = cmd[0] ?? ''
    for (let i = 0; i < words.length; i++) {
      const w = words[i]
      if (w === '>' || w === '>>' || w === '&>') {
        const hit = namesProtected(words[i + 1] ?? '')
        if (hit !== null) return protectedMessage(hit)
      }
    }
    const inPlace = (verb === 'sed' || verb === 'perl' || verb === 'gsed') && cmd.some((w) => /^-[A-Za-z]*i/.test(w) || w === '--in-place')
    const mutates = MUTATORS.has(verb) || inPlace || (g !== null && GIT_MUTATORS.has(g.sub)) || verb === 'sponge'
    if (mutates) {
      for (const w of cmd.slice(1)) {
        const hit = namesProtected(w)
        if (hit !== null) return protectedMessage(hit)
      }
    }
  }
  // A message passed as a heredoc (`git commit -F - <<'EOF'` or `-m "$(cat <<'EOF' …`) with the marker on its first line.
  if (!overridden && /\bgit\b[^\n]*\bcommit\b/.test(command) && /<<-?\s*['"]?\w+['"]?\s*\n\s*ratchet(\([^)]*\))?:/.test(command)) {
    return RATCHET_MESSAGE
  }
  return null
}

/** The PreToolUse verdict for one tool call: a message, or null to let it run. `root` is the repo root of the call's folder, or null. */
export function toolVerdict(input, root, env = process.env) {
  const overridden = typeof env[OVERRIDE_VAR] === 'string' && env[OVERRIDE_VAR] !== ''
  const tool = input.tool_name
  const ti = input.tool_input ?? {}
  if (tool === 'Bash') return typeof ti.command === 'string' ? bashVerdict(ti.command, env) : null
  const file = ti.file_path ?? ti.notebook_path
  if (typeof file !== 'string') return null
  if (overridden) return null
  if (isClaudeConfig(file))
    return protectedMessage(
      path.basename(file) === 'settings.json' || path.basename(file) === 'settings.local.json'
        ? `a Claude Code settings file (${file})`
        : `a Claude Code hook (${file})`,
    )
  if (root === null) return null
  const rel = path.relative(root, path.resolve(file)).split(path.sep).join('/')
  if (rel.startsWith('..')) return null
  return isProtected(rel) ? protectedMessage(rel) : null
}
