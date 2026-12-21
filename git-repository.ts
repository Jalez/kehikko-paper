import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'


/**
 * The paper's own history, and the one thing this module must never do to it.
 *
 * ## What this is for
 *
 * A paper is a `.tex` file in somebody's repository, and `store.ts` says at the
 * top that the worst thing this app could do is become a second place where one
 * lives. That argument is about STORAGE, and it is still right. This file is
 * the other half of it: if the paper's history is the real one, then a change
 * this app makes to the paper belongs IN that history, made where the paper is,
 * rather than as an untracked diff somebody finds later and cannot attribute.
 *
 * So: a suggestion accepted here makes one commit, and pressing Save makes one
 * commit for whatever has changed since the last. Nothing else here commits.
 *
 * ## The repository is somebody else's, and it is not the paper's
 *
 * This is the fact the whole file is shaped around. A paper lives at
 * `<project>/.kehikot/paper/<epic>/`, and the project is very often NOT the
 * root of a repository — the thesis this was written against sits several
 * levels inside a repository that also holds coursework, notes and scripts. A
 * commit made here therefore lands in a repository full of work that has
 * nothing to do with the paper, next to whatever its owner had half-finished at
 * the moment they accepted a typo fix.
 *
 * Two rules follow, and they are the only two rules in this file that are not
 * negotiable.
 *
 * **1. It commits by PATH, and the paths are always inside the paper.** Every
 * invocation ends in `-- :(literal,top)<the paper's directory>`, which is git's
 * "commit the contents of these paths" mode. In that mode git builds the commit
 * from HEAD plus the working-tree state of the named paths, and what is staged
 * ANYWHERE ELSE is not consulted and not recorded. Measured against a
 * repository with an unrelated file staged: the commit contained one file, and
 * `git status` afterwards still showed the unrelated file staged and
 * uncommitted, exactly as it was. `:(literal,…)` turns off pathspec globbing so
 * a directory with a `*` or a `!` in its name is a directory and not a pattern;
 * `:(top)` makes it relative to the repository root rather than to whatever
 * directory git was invoked from.
 *
 * `git add` is run first, and it is run with the SAME pathspec, for one reason:
 * a paper that has never been committed is untracked, and pathspec-mode commit
 * refuses an untracked path with "no changes added to commit". Staging by
 * explicit path can only ever stage what is under the paper's own directory. It
 * is never `git add -A`, never `git add .`, and never a path this module did
 * not compute itself from the epic and the project.
 *
 * **2. It refuses rather than guesses.** Detached HEAD, a merge or rebase in
 * progress, no identity configured, no repository at all, a paper the
 * repository is told to ignore — each is a state where a commit made by a
 * program is a commit somebody has to undo. Each one answers with a sentence
 * naming the thing to do about it.
 *
 * ## What it will never do
 *
 * No push. No fetch. No branch created, switched or deleted. No `--amend`, no
 * `--force`, no rebase, no reset, no stash, no tag. No `commit -a`. Nothing
 * that reads or writes a second repository. "The current branch" means whatever
 * branch is checked out, and this file contains no code that could change which
 * one that is.
 *
 * ## The bytes are already written before anything here runs
 *
 * `writeRange` renames the new file over the old one and returns. Only then is
 * a commit attempted. That ordering is deliberate and it is the answer to the
 * one failure that would be unforgivable in the other direction: a commit that
 * refuses must never be able to lose an edit. It cannot, because the edit is on
 * disk and this never touches the working tree — the worst a refusal here can
 * do is leave a correct file uncommitted, and say so.
 *
 * ## Hooks are the repository's own, and they are not bypassed
 *
 * No `--no-verify`. A repository with a pre-commit hook has one because its
 * owner wanted one, and a program that quietly skipped it would be writing
 * commits that break their own rules. The cost is that a hook which fails takes
 * the commit with it — and that is reported with the hook's own message, over a
 * paper that is already correct on disk. The same goes for signing: if
 * `commit.gpgsign` is set, this signs, and a signature that cannot be made is a
 * refusal rather than an unsigned commit slipped past a policy.
 */

/** How long any one git invocation may take before it is given up on. */
export const TIMEOUT_MS = 15_000

/** The most of an agent's sentence that goes into a commit body. */
export const MAX_WHY = 600

/** The most of an agent's name that goes into a trailer. */
export const MAX_BY = 120

/**
 * What the paper's directory looks like to git right now.
 *
 * Three answers and not two, for the reason `/api/papers` gives about its own
 * three fields: "there is nothing to commit" and "this cannot be committed at
 * all" are different sentences, the Save button draws a different state for
 * each, and collapsing them would tell somebody their work was saved when the
 * repository had refused to have it.
 */
export type Standing =
  /** A commit here would work, and these are the paths it would carry. */
  | { at: 'ready'; files: string[] }
  /** Nothing has changed under the paper since the last commit. Not an error. */
  | { at: 'clean' }
  /**
   * There is no repository here at all, which is not a fault and not a refusal.
   *
   * Told apart from `refused` deliberately, and the difference is what a reader
   * sees. A paper in a plain folder is a perfectly ordinary way to use this
   * module — it was the only way until this feature — and a page that answered
   * every accepted suggestion with "this could not be committed" would be
   * reporting the ABSENCE of a feature as a failure, once per typo, forever. So
   * this state draws no Save button and says nothing. `refused` is the other
   * thing: there IS a repository, it is the right one, and something about its
   * current state means a commit would be wrong — which a person must be told.
   */
  | { at: 'nogit' }
  /** Committing is not possible, and `why` is a sentence a person can act on. */
  | { at: 'refused'; why: string }

/** What happened when a commit was attempted. */
export type Committed =
  | { at: 'committed'; sha: string; files: string[] }
  | { at: 'clean' }
  | { at: 'nogit' }
  | { at: 'refused'; why: string }

interface Ran {
  ok: boolean
  out: string
  err: string
}

/**
 * One git invocation, with no shell and no way for a path to become a flag.
 *
 * `spawnSync` with an argument array, so nothing here is parsed by `sh` and a
 * directory called `; rm -rf ~` is a directory. Every pathspec is preceded by
 * `--` at the call site, so a path can never be read as an option either.
 *
 * The environment is trimmed rather than inherited whole:
 *
 *  - `GIT_TERMINAL_PROMPT=0` and `GIT_ASKPASS`/`SSH_ASKPASS` emptied, because a
 *    git that asks for a passphrase inside a request handler is a request that
 *    never answers. Nothing here talks to a remote, but a signing key can ask.
 *  - `GIT_OPTIONAL_LOCKS=0` on the reads, so asking what has changed cannot
 *    take the index lock out from under an editor the person is working in.
 *  - `GIT_PAGER=cat`, for the same reason every script sets it.
 *  - `GIT_DIR` and `GIT_WORK_TREE` are REMOVED. This process may have been
 *    started from inside another repository — it usually is, in development —
 *    and an inherited `GIT_DIR` would silently redirect every command in this
 *    file at that one. That is the only way anything here could touch a
 *    repository other than the paper's, and it is closed at the source.
 */
export function run(dir: string, args: string[], locks: boolean): Ran {
  const env = { ...process.env }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  delete env.GIT_COMMON_DIR
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_ASKPASS = ''
  env.SSH_ASKPASS = ''
  env.GIT_PAGER = 'cat'
  if (!locks) env.GIT_OPTIONAL_LOCKS = '0'

  const result = spawnSync('git', args, {
    cwd: dir,
    env,
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.error) return { ok: false, out: '', err: result.error.message }
  return {
    ok: result.status === 0,
    /* Trailing whitespace only, and this is not a nicety. `git status
       --porcelain` puts the two status letters in columns one and two, and an
       unstaged modification leaves column one BLANK — so a full `trim()` eats
       that leading space and every path afterwards is short by a character.
       That was a real bug, caught by a test asserting a filename. */
    out: (result.stdout ?? '').replace(/\s+$/, ''),
    err: (result.stderr ?? '').trim(),
  }
}

/**
 * The repository the paper is in, and the pathspec naming the paper inside it.
 *
 * `--show-toplevel` from the paper's own directory, so this is the repository
 * that actually contains the file — not one guessed from the project path, and
 * not one inherited from wherever this process was started. In a submodule it
 * answers the submodule, which is correct: that is where those bytes have their
 * history.
 */
export function repoOf(dir: string, only?: readonly string[]): { root: string; specs: string[] } | null {
  const top = run(dir, ['rev-parse', '--show-toplevel'], false)
  if (!top.ok || !top.out) return null
  const root = top.out

  /* Every pathspec starts life as an absolute path under the paper's directory
     and is then made relative to the repository root, so a `..` anywhere in a
     caller's file name shows up as a relative path that climbs out — and is
     refused, rather than silently naming something beside the paper. */
  const spec = (path: string): string | null => {
    const rel = relative(root, path)
    /* An empty relative path would mean this IS the repository root, and the
       pathspec would then be the whole repository — the one thing this file
       exists to make impossible. It cannot happen for a paper, which is always
       `<project>/.kehikot/paper/<epic>/` and therefore four segments deep; it is
       checked anyway, because "it cannot happen" is how a whole-repository
       commit gets written. */
    if (!rel || rel === '.' || rel.startsWith('..')) return null
    return `:(literal,top)${rel.split('\\').join('/')}`
  }

  const whole = spec(dir)
  if (!whole) return null
  if (!only || only.length === 0) return { root, specs: [whole] }

  const narrowed: string[] = []
  for (const file of only) {
    const one = spec(resolve(dir, file))
    /* A named file that does not resolve under the paper falls back to nothing
       rather than to the whole paper. Refusing to commit is a state this module
       already handles; committing more than was asked for is not. */
    if (!one || !one.startsWith(whole)) return null
    narrowed.push(one)
  }
  return { root, specs: narrowed }
}

/**
 * Every reason this repository is not one to commit into right now.
 *
 * Each refusal is a sentence with the action in it, because a person reading it
 * is standing in front of a Save button that did not work and the useful thing
 * to tell them is what to do, not what happened.
 */
export function refusal(dir: string, root: string): string | null {
  /* Detached HEAD. `symbolic-ref` is the check rather than `rev-parse
     --abbrev-ref`, because it also answers correctly in a repository with no
     commits yet — where HEAD points at a branch that does not exist, which is
     an ordinary state and NOT a refusal: the commit made there is simply the
     first one on that branch. */
  const head = run(dir, ['symbolic-ref', '--quiet', 'HEAD'], false)
  if (!head.ok) {
    const at = run(dir, ['rev-parse', '--short', 'HEAD'], false)
    return (
      `This repository is not on a branch — HEAD is detached${at.ok && at.out ? ` at ${at.out}` : ''}. `
      + 'Check out a branch and this will be committed to it.'
    )
  }

  /* Something half-finished. Committing into the middle of a merge or a rebase
     would either become the merge commit itself or land on a temporary head
     that the operation is about to throw away — and in both cases the change is
     somewhere its author will not look for it. */
  const gitDir = run(dir, ['rev-parse', '--absolute-git-dir'], false)
  if (gitDir.ok && gitDir.out) {
    const midway: [string, string][] = [
      ['MERGE_HEAD', 'A merge'],
      ['rebase-merge', 'A rebase'],
      ['rebase-apply', 'A rebase'],
      ['CHERRY_PICK_HEAD', 'A cherry-pick'],
      ['REVERT_HEAD', 'A revert'],
      ['BISECT_LOG', 'A bisect'],
    ]
    for (const [entry, name] of midway) {
      if (existsIn(gitDir.out, entry)) {
        return `${name} is in progress in this repository. Finish it or abort it, and this will be committed.`
      }
    }
  }

  /* An identity, and it must be CONFIGURED rather than guessed. Git will happily
     invent `someone@their-laptop.local` from the login name and the hostname
     when `user.email` is unset, and a commit in somebody's thesis attributed to
     an address that does not exist is worse than no commit: it is a wrong
     answer to "who wrote this", written into a history that keeps it. */
  const name = run(dir, ['config', '--get', 'user.name'], false)
  const email = run(dir, ['config', '--get', 'user.email'], false)
  const missing = [!name.ok || !name.out ? 'user.name' : null, !email.ok || !email.out ? 'user.email' : null]
    .filter((one): one is string => one !== null)
  if (missing.length) {
    return (
      `This repository has no ${missing.join(' and no ')} set, so git cannot record who made the change. `
      + `Set it — for example \`git -C ${root} config user.email you@example.com\` — and this will be committed.`
    )
  }

  /* A paper the repository is told to ignore. Without this check the answer
     would be "nothing to commit", which is true of the index and a lie about
     the paper: the file changed, and it is never going to appear in a commit. */
  const ignored = run(dir, ['check-ignore', '--quiet', '--', '.'], false)
  if (ignored.ok) {
    return (
      `${dir} is ignored by git in this repository, so changes to this paper cannot be committed. `
      + 'A `.gitignore` rule covers it — the usual one is `.kehikot/`.'
    )
  }

  return null
}

/**
 * Whether a marker exists inside the git directory.
 *
 * `node:fs` rather than a git command, because these are the entries git itself
 * documents as the markers for an operation in progress, and asking git would
 * be six more processes for a question the filesystem answers once.
 */
function existsIn(gitDir: string, entry: string): boolean {
  return existsSync(join(gitDir, entry))
}

/** The first line of git's complaint, bounded, because it goes on a page. */
export function firstLine(text: string): string {
  const line = text.split('\n').find((one) => one.trim().length > 0) ?? ''
  return line.trim().slice(0, 300)
}
