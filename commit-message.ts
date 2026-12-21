import { MAX_WHY, MAX_BY } from './git-repository.ts'


/**
 * A commit message for a suggestion somebody accepted.
 *
 * ## Who it says made this change
 *
 * The AUTHOR is the person, by not being set at all: git uses the repository's
 * configured `user.name` and `user.email`, which is why those being unset is a
 * refusal rather than something to work around. That is the honest reading of
 * what happened. An agent WROTE the words; it could not put them in the file,
 * and the thing that changed the paper was a person deciding to. A commit is a
 * record of a change to a repository, and the person who made that change is
 * the person who pressed Accept.
 *
 * `--author` naming the agent was considered and refused. It would attribute a
 * decision the agent is deliberately unable to make — the whole point of
 * `propose_edit` not writing — to the agent, and it would put a fabricated
 * email address in somebody's history, since `by` is free text an agent chose
 * for itself and is trusted for nothing.
 *
 * So the proposer is recorded as a TRAILER instead. `Proposed-by:` and not
 * `Co-authored-by:`, deliberately: `Co-authored-by` is parsed by git and by
 * forges, which expect `Name <email>` and will attach the commit to whatever
 * account that address belongs to. Handing that mechanism a string an agent
 * made up is how somebody else's face ends up on a commit they never saw.
 * `Proposed-by:` is a plain trailer, read by people.
 *
 * The `why` sentence goes in the body, which is the one place a reader of the
 * history will look for the reason. It is the agent's own words, bounded and
 * flattened, and it is never trusted for anything but being displayed.
 */
export function acceptMessage(file: string, why: string, by: string): { subject: string; body: string } {
  const who = oneLine(by, MAX_BY)
  const reason = oneLine(why, MAX_WHY)
  /*
   * `by` is what the proposal carries, and today it is always the string
   * `propose_edit` fills in, because that tool takes no argument for it: this
   * module genuinely does not know which agent on the canvas made a suggestion.
   * The trailer says what is known rather than more than that. If the tool ever
   * grows a `by` argument, this line already carries it — and the reason it
   * would still not be a `Co-authored-by` is two paragraphs up.
   */
  const trailer = `Proposed-by: ${who || 'an agent that did not say who it was'}`
  return {
    subject: `Accept a suggested change in ${oneLine(file, 120)}`,
    /* The reason, a blank line, then the trailer — the shape git itself expects,
       so `git interpret-trailers` and every tool built on it find it. A proposal
       with no sentence in it leaves the body as the trailer alone rather than as
       a blank line followed by one. */
    body: reason ? `${reason}\n\n${trailer}` : trailer,
  }
}

/**
 * A commit message for Save.
 *
 * It says what a person did — pressed Save — and lists what was in it, and it
 * deliberately claims nothing about WHERE the changes came from. Save commits
 * whatever has changed under the paper since the last commit, and some of that
 * may have been typed in this reader while some of it was typed in the author's
 * real editor with the file open beside this page. A subject saying "typed in
 * the reader" would be a guess this program cannot check.
 */
export function saveMessage(epic: string, files: string[]): { subject: string; body: string } {
  if (files.length === 1) return { subject: `Save ${oneLine(files[0] ?? '', 120)}`, body: '' }
  return {
    subject: `Save the ${oneLine(epic, 80)} paper`,
    body: ['Changed since the last commit:', '', ...files.map((one) => `  ${oneLine(one, 200)}`)].join('\n'),
  }
}

/**
 * Free text from an agent, made safe to put in a commit message.
 *
 * Control characters out, newlines collapsed to spaces, bounded. A commit
 * message is not a security boundary and this is not pretending to be one — it
 * is that a trailer has to be one line to be a trailer, and that a subject with
 * a carriage return in it makes `git log --oneline` print something a person
 * cannot read.
 */
function oneLine(text: string, max: number): string {
  return text
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}
