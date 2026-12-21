import type { Check } from '../latex/propose.ts'
import type { Verdict } from './verdicts.ts'

const MAX_ERROR = 240
const NOT_YET = 'Not checked yet whether it compiles.'

/** The words, from what was found with the change and without it. Pure. */
export function checkSaid(found: Verdict | null, base: Verdict | null, what: string, now: boolean, spent: boolean): Check {
  if (!found) {
    if (now) return { state: 'checking', says: 'Checking whether it compiles…' }
    if (spent) return { state: 'later', says: `${NOT_YET} Too much is waiting, or the paper takes long to compile: more is checked once some of it is answered.` }
    return { state: 'later', says: NOT_YET }
  }
  if (found.ok === null) return { state: 'none', says: `Not checked whether it compiles: ${found.why ?? 'it could not be told.'}` }
  if (found.ok) return base?.ok === false ? { state: 'fixes', says: `The paper does not compile now. With ${what} it does.` } : { state: 'ok', says: 'Compiles.' }
  if (!base) return { state: 'later', says: `${NOT_YET} With ${what} it does not; whether it does without is being checked.` }
  const first = short(found.error)
  if (base.ok === null) return { state: 'already', first, says: `With ${what} the paper does not compile (${first}). Whether it did without could not be told.` }
  if (base.ok === false) return { state: 'already', first: short(base.error), says: `The paper already does not compile, with or without ${what}. First error as it is: ${sentence(base.error)}` }
  return { state: 'breaks', first, says: `The paper compiles now and would not with ${what}. First error: ${sentence(found.error)}` }
}

const sentence = (error: string | null): string => short(error).replace(/([^.!?…])$/, '$1.')

/**
 * The errors LaTeX words itself, as an agent is told them: with no name in them
 * but LaTeX's own.
 *
 * A suggestion is a program that runs before anybody has accepted it, and an
 * error can be made to say what the engine can read: any file of the project
 * (`\errmessage`). The person is shown the whole of it, as of their own
 * compile; a caller of the MCP door, which hands out the paper's own files and
 * no others, is not handed the rest of the project through this.
 */
const OWN_WORDS: readonly [RegExp, string][] = [
  [/^Undefined control sequence/, 'Undefined control sequence.'],
  [/^Missing \$ inserted/, 'Missing $ inserted.'],
  [/^Missing \{ inserted/, 'Missing { inserted.'],
  [/^Missing \} inserted/, 'Missing } inserted.'],
  [/^Missing \S{1,12} inserted/, 'Something missing was inserted.'],
  [/^Extra \}/, 'Extra }, or forgotten $.'],
  [/^Extra alignment tab/, 'Extra alignment tab.'],
  [/^Misplaced /, 'Something is misplaced.'],
  [/^Too many \}'s/, "Too many }'s."],
  [/^Paragraph ended before /, 'A paragraph ended before a command was complete: a brace may be missing.'],
  [/^File ended while scanning /, 'The file ended inside a command: a brace may be missing.'],
  [/^Double (?:super|sub)script/, 'Double superscript or subscript.'],
  [/missing \\item/, 'A list without \\item.'],
  [/^LaTeX Error: \\begin\{/, '\\begin and \\end do not match.'],
  [/^LaTeX Error: Environment /, 'An environment is not defined.'],
  [/^(?:! ?)?LaTeX Error: File /, 'A file it names was not found.'],
  [/^LaTeX Error: Not in outer par mode/, 'Not in outer par mode.'],
  [/^LaTeX Error: Can be used only in preamble/, 'Can be used only in the preamble.'],
  [/^Emergency stop/, 'Emergency stop.'],
]

/** The first error as an agent is told it: LaTeX's own words, or where it is and that the person sees the rest. */
export function errorForAgent(first: string): string {
  const [, where = '', message = ''] = /^((?:[\w./-]{1,200}\.tex(?:, line \d{1,6})?: |line \d{1,6}: )?)([\s\S]*)$/.exec(first) ?? []
  return `${where}${OWN_WORDS.find(([one]) => one.test(message))?.[1] ?? 'an error the person sees in full.'}`
}

/** The engine's words as one line of plain text. */
function short(error: string | null): string {
  // eslint-disable-next-line no-control-regex
  const line = (error ?? 'the engine named none').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim()
  return line.length > MAX_ERROR ? `${line.slice(0, MAX_ERROR - 1)}…` : line
}
