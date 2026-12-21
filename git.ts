import { type Standing, type Committed, run, repoOf, refusal, firstLine } from './git-repository.ts'
export { type Standing, type Committed } from './git-repository.ts'
export { acceptMessage, saveMessage } from './commit-message.ts'
export { type IndexEntry, type GitView, gitView, gitDirOf, gitBlob, stageText, stageFile, unstageFile, standingStaged, commitStaged } from './git-index.ts'


/**
 * What committing this paper would do, without doing any of it.
 *
 * This is what the Save button reads. It runs on the poll beside the proposal
 * list, so it must be cheap and must never take a lock — see `run`.
 */
export function standing(dir: string | null, only?: readonly string[]): Standing {
  if (!dir) return { at: 'nogit' }
  const repo = repoOf(dir, only)
  if (!repo) return { at: 'nogit' }
  const no = refusal(dir, repo.root)
  if (no) return { at: 'refused', why: no }

  const changed = run(dir, ['status', '--porcelain', '-z', '--', ...repo.specs], false)
  if (!changed.ok) {
    return { at: 'refused', why: `git could not say what has changed here: ${firstLine(changed.err)}` }
  }
  const files = namesIn(changed.out)
  return files.length ? { at: 'ready', files } : { at: 'clean' }
}

/**
 * Commit whatever has changed under the paper, as one commit, on this branch.
 *
 * `subject` and `body` are composed by the caller — see `doors.ts`, which has
 * the two shapes and the argument for what each one records.
 *
 * Nothing to commit is not an error and never was: accepting a change that
 * produces bytes identical to the ones already there, or pressing Save with
 * nothing changed, answers `clean` and does nothing.
 */
export function commitPaper(
  dir: string | null,
  subject: string,
  body: string,
  only?: readonly string[],
): Committed {
  const where = standing(dir, only)
  if (where.at !== 'ready') return where
  /* `standing` has already answered `nogit` for both of these; they are here so
     the types are narrowed by the code rather than by a comment. */
  if (!dir) return { at: 'nogit' }
  const repo = repoOf(dir, only)
  if (!repo) return { at: 'nogit' }

  /* Staged by the paper's own pathspec and nothing else. See the essay: this is
     here for the untracked case, which pathspec-mode commit refuses on its own,
     and it can reach nothing outside the paper's directory. */
  const staged = run(dir, ['add', '--', ...repo.specs], true)
  if (!staged.ok) {
    return { at: 'refused', why: `git would not stage this paper's files: ${firstLine(staged.err)}` }
  }

  const message = body ? `${subject}\n\n${body}` : subject
  /*
   * `--cleanup=whitespace` and not the default.
   *
   * The default is `strip`, which deletes every line beginning with `#`. The
   * body of one of these commits is a sentence an agent wrote, and a sentence
   * beginning with a `#` — a section number, a channel, a LaTeX comment being
   * discussed — would silently become an empty commit body. Whitespace cleanup
   * still trims the blank lines and leaves the words alone.
   *
   * `--only` is implied by the pathspec and is written out anyway, because it
   * is the flag that says what this whole file is about and a reader should not
   * have to know that a trailing pathspec implies it.
   */
  const made = run(dir, ['commit', '--only', '--cleanup=whitespace', '-m', message, '--', ...repo.specs], true)
  if (!made.ok) {
    return {
      at: 'refused',
      why:
        `The change is written to the file, but git would not commit it: ${firstLine(made.err) || firstLine(made.out)}`,
    }
  }
  const sha = run(dir, ['rev-parse', '--short', 'HEAD'], false)
  return { at: 'committed', sha: sha.ok ? sha.out : '', files: where.files }
}

/**
 * The paths out of `git status --porcelain -z`.
 *
 * `-z` because a `.tex` file with a space or a quote in its name comes back
 * quoted and escaped in the ordinary format, and unquoting that correctly is a
 * parser nobody should write twice. NUL-separated records need no unquoting at
 * all.
 *
 * A rename emits two records — the new path then the old — and this keeps both
 * rather than trying to pair them: the list is shown to a person and counted,
 * and an extra path in a display is a smaller wrong than a dropped one.
 */
function namesIn(out: string): string[] {
  return out
    .split('\0')
    .map((record) => (record.length > 3 ? record.slice(3) : ''))
    .filter((one) => one.length > 0)
}
