import { ch } from './commands.ts'


/**
 * A macro the paper defined for itself, and why this parser expands them.
 *
 * Every paper in this workspace opens by defining its own three words:
 *
 *     \newcommand{\gh}[1]{\texttt{gh\##1}}
 *     \newcommand{\mr}[1]{\texttt{!#1}}
 *     \newcommand{\work}[1]{\par\smallskip\noindent\emph{#1}\par\smallskip}
 *
 * Without expansion the fallback for an unknown command applies — drop the
 * wrapper, keep the argument — and `\work{\gh{111}}` renders as the bare
 * string `111`. That is not a small cosmetic loss. `gh#111` is a reference to a
 * piece of work and `111` is a number, and a reading view that turns one into
 * the other is a reading view that disagrees with the PDF about what the paper
 * says. The whole claim of this app is that you read the prose instead of the
 * markup, which is only worth anything if the prose is the same prose.
 *
 * ## What is expanded, and the much longer list of what is not
 *
 * One-argument `\newcommand` and `\renewcommand`, with a body that is
 * substituted textually for `#1` and then parsed as ordinary inline content. No
 * `\def`, no optional-argument defaults, no `\newenvironment`, no recursion
 * guard beyond a depth limit. This is not a TeX engine and must not grow into
 * one: a paper that needs more than this is a paper that should be read in the
 * PDF, and a half-built macro processor would be a program that renders MOST
 * papers correctly, which is the worst of the available outcomes.
 *
 * ## The offsets an expansion can honestly claim
 *
 * None, inside itself. The text that comes out of a macro body is not in the
 * file — `gh#` appears nowhere in `\gh{111}` — so every segment produced by an
 * expansion is marked derived and given the range of the WHOLE macro call. That
 * is the same contract the citation and cross-reference renderings already
 * keep, and it is what stops this file from ever claiming a byte range it
 * cannot justify. Styles survive the expansion (`\texttt` in the body still
 * makes the result `code`), because a style is a fact about the rendering and
 * not a claim about the source.
 */
export interface Macro {
  arity: number;
  body: string;
}

/**
 * The macros in force while the current document is being parsed.
 *
 * Module-level, alongside `idCounter`, and for the same unglamorous reason:
 * `parseInline` is called recursively from a dozen places and is exported for
 * use on a bare range, and threading a table through every one of those
 * signatures would be a large change to a file that is otherwise copied
 * verbatim from a program that worked. It is set by `parseLatex` and restored
 * afterwards, so a caller that parses one document inside another gets its own
 * table back rather than the inner document's.
 *
 * It is set explicitly and not derived per file, because a paper's macros are
 * defined in `main.tex` and USED in `chapters/*.tex`, which have no preamble at
 * all. A chapter parsed with a table rebuilt from its own text would find no
 * macros and render every reference in the paper as a naked number — which is
 * exactly the bug this exists to fix, reintroduced one file over.
 */
export let activeMacros: ReadonlyMap<string, Macro> = new Map();

/**
 * Read every one-argument macro definition out of a source.
 *
 * Scans raw text rather than blocks because these live in the preamble, which
 * the parser deliberately folds into one opaque block. A definition whose body
 * cannot be brace-matched is skipped rather than guessed at: an unbalanced body
 * substituted into prose would corrupt every paragraph after it, and a missing
 * macro only costs the fallback that was there before.
 */
export function findMacros(src: string): Map<string, Macro> {
  const out = new Map<string, Macro>();
  const define = /\\(?:re)?newcommand\s*\{?\s*\\([a-zA-Z]+)\s*\}?\s*(?:\[(\d)\])?\s*\{/g;
  for (;;) {
    const m = define.exec(src);
    if (!m) break;
    const name = m[1]!;
    const arity = m[2] ? Number(m[2]) : 0;
    if (arity !== 1) continue;
    const open = m.index + m[0].length - 1;
    const close = matchBrace(src, open);
    if (close <= open) continue;
    out.set(name, { arity, body: src.slice(open + 1, close - 1) });
  }
  return out;
}

/**
 * Substitute one argument into a macro body.
 *
 * `\#` is TeX's escaped hash and is NOT a parameter — `\gh`'s body is
 * `\texttt{gh\##1}`, so a naive replace of every `#1` would be correct here by
 * luck and wrong on `\#1`, which means a literal hash followed by a one. The
 * escape is protected first, substituted around, and restored.
 */
export function expandMacro(macro: Macro, argument: string): string {
  const GUARD = "\u0000HASH\u0000";
  return macro.body.split("\\#").join(GUARD).split("#1").join(argument).split(GUARD).join("\\#");
}

/**
 * Block ids, and why the counter is reset per parse rather than per process.
 *
 * It used to run monotonically for the life of the program, which was harmless
 * where this parser came from — one document, parsed once, ids never leaving
 * the process. Here it is not. The page uses these ids as anchors for the
 * section list, and a module serves the same paper repeatedly: parsed a second
 * time with a running counter, every heading in `heading-11 … heading-30`
 * becomes `heading-41 …`, and a link a reader had in front of them scrolls
 * nowhere. So `parseLatex` resets it, and the ids for a given source are the
 * same ids every time that source is read — which is what an anchor has to
 * mean.
 *
 * The reset is per FILE, not per paper, so `readPaper` merging a main file with
 * its chapters would collide: each chapter would start again at `heading-1`.
 * That is why `PlacedBlock` carries `file` and the page keys anchors on the
 * pair, rather than on an id the parser never promised to make unique across
 * documents.
 */
let idCounter = 0;
export function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/** Find the index just past the `{...}` group starting at `open`. Brace-aware. */
export function matchBrace(src: string, open: number): number {
  if (src[open] !== "{") return open;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") { i++; continue; }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return src.length;
}

/** Find the index just past a `[...]` optional group, or `pos` if none. */
export function matchBracket(src: string, pos: number): number {
  if (src[pos] !== "[") return pos;
  let depth = 0;
  for (let i = pos; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") { i++; continue; }
    if (c === "[") depth++;
    else if (c === "]") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return pos;
}

/** Read a command name starting at a backslash. Returns null if not a command. */
export function readCommandName(src: string, pos: number): { name: string; end: number } | null {
  if (src[pos] !== "\\") return null;
  let i = pos + 1;
  if (i >= src.length) return null;
  // Single non-letter control symbols like \\ \, \% are one char long.
  if (!/[a-zA-Z]/.test(ch(src, i))) return { name: ch(src, i), end: i + 1 };
  while (i < src.length && /[a-zA-Z*]/.test(ch(src, i))) i++;
  return { name: src.slice(pos + 1, i), end: i };
}

/** True when the `%` at `pos` is a real comment start (not an escaped \%). */
export function isCommentStart(src: string, pos: number): boolean {
  if (src[pos] !== "%") return false;
  let backslashes = 0;
  for (let i = pos - 1; i >= 0 && src[i] === "\\"; i--) backslashes++;
  return backslashes % 2 === 0;
}

export function withMacros<T>(macros: ReadonlyMap<string, Macro>, parse: () => T): T {
  idCounter = 0;
  /* Saved and restored rather than simply assigned, so that a caller which is
     itself mid-parse — `summarizeRange` on a range of another document, say —
     is not left with this document's macros in force. */
  const outerMacros = activeMacros;
  activeMacros = macros;
  try {
    return parse();
  } finally {
    activeMacros = outerMacros;
  }
}
