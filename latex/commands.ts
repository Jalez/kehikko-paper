import { type SegmentStyle } from './blocks.ts'


export const HEADING_LEVELS: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
};

export const VERBATIM_ENVS = new Set(["verbatim", "lstlisting", "minted", "Verbatim", "alltt"]);
export const FIGURE_ENVS = new Set(["figure", "figure*", "SCfigure", "wrapfigure"]);
export const TABLE_ENVS = new Set(["table", "table*", "longtable", "tabularx"]);
export const LIST_ENVS = new Set(["itemize", "enumerate", "description"]);
export const MATH_ENVS = new Set(["equation", "equation*", "align", "align*", "gather", "gather*", "displaymath", "multline", "multline*"]);

/** Citation-ish commands and how many leading optional args to ignore. */
export const CITE_CMDS = new Set([
  "cite", "autocite", "parencite", "textcite", "citep", "citet",
  "footcite", "supercite", "citeauthor", "citeyear", "fullcite",
]);
export const REF_CMDS = new Set(["ref", "autoref", "Cref", "cref", "eqref", "pageref", "nameref"]);
export const STYLE_CMDS: Record<string, SegmentStyle> = {
  emph: "emph",
  textit: "emph",
  textsl: "emph",
  textbf: "bold",
  textsc: "bold",
  texttt: "code",
  textrm: "emph",
  underline: "emph",
};

/** Commands whose braced argument should be dropped entirely, not rendered. */
export const DROP_WITH_ARG = new Set([
  "label", "index", "hypersetup", "vspace", "hspace", "caption*",
  "addcontentsline", "cite*", "nocite", "graphicspath",
]);

/**
 * todonotes macros that already exist in this thesis.
 *
 * These are the coloured boxes the author sees in the compiled PDF. The
 * workbench lifts them out of the prose and onto the margin rail, where they
 * can be answered — so the notes that were previously write-only become a
 * conversation. The note's text leaves the reading flow (it reappears in the
 * rail) but the macro still renders a pin glyph, which gives the rail something
 * to anchor its leader line to and shows the reader where the note lives.
 */
export const TODO_MACROS: Record<string, string> = {
  missing: "missing",
  alt: "alternative",
  thought: "question",
  attention: "claim",
  todo: "todo",
};

/** File-inclusion commands: these define the document's chapter order. */
export const INCLUDE_CMDS = new Set(["include", "input", "subfile", "includeonly"]);

/**
 * Structural commands that occupy a line of their own. They carry no prose but
 * they are real source, so they get a block rather than vanishing into a gap —
 * an invisible line is a line the AI could clobber without anyone noticing.
 */
export const STRUCTURE_CMDS = new Set([
  "maketitle", "tableofcontents", "listoffigures", "listoftables", "listoftodos",
  "printbibliography", "clearpage", "newpage", "appendix", "frontmatter",
  "mainmatter", "backmatter", "bibliography", "bibliographystyle",
]);

/** Single-token escapes: source is 2 chars, rendering is 1. */
export const CHAR_ESCAPES: Record<string, string> = {
  "%": "%", "&": "&", "_": "_", "#": "#", "$": "$", "{": "{", "}": "}",
};

/** Zero-arg commands that render as a literal glyph or nothing. */
export const SYMBOL_CMDS: Record<string, string> = {
  ldots: "…", dots: "…", textellipsis: "…",
  "\\": "\n", newline: "\n", par: "\n",
  quad: " ", qquad: "  ", ",": " ", ";": " ", ":": " ", " ": " ",
  textendash: "–", textemdash: "—",
  ae: "æ", oe: "œ", aa: "å", AA: "Å", o: "ø", O: "Ø", ss: "ß",
  LaTeX: "LaTeX", TeX: "TeX",
  bigskip: "", medskip: "", smallskip: "", noindent: "", centering: "",
  clearpage: "", newpage: "", hline: "", toprule: "", midrule: "", bottomrule: "",
};

/**
 * Accent escapes, held as combining marks rather than as finished letters.
 *
 * ## The fault this exists to fix, which was the worst kind
 *
 * There was no rule here at all. `\"a` was read as a command named `"`, nothing
 * recognised it, and the unknown-bare-command fallback at the bottom of
 * `parseInline` applied: drop the command, keep what follows. So the owner's
 * thesis said `tiivistelm\"a` and the reading column said `tiivistelma`.
 *
 * That is worse than rendering the source would have been, and the ranking
 * matters because it is what decides the fallback below. `tiivistelm\"a` on
 * screen is visibly unrendered markup — ugly, and self-announcing. `tiivistelma`
 * is a Finnish word with its umlaut quietly removed, indistinguishable from the
 * author misspelling their own language. This document is a Finnish/English
 * thesis, so that is not an edge case for its author; it is most of the Finnish.
 *
 * ## Why marks and `normalize`, rather than a table of finished letters
 *
 * The obvious spelling is a map from `\"a` to `ä`, and it needs a row for every
 * letter every accent can sit on: `\"a \"e \"i \"o \"u \"y \"A …` is seven rows
 * for one accent before anybody writes a Czech name. This thesis's bibliography
 * already needs s-caron and c-acute, so the long tail is not hypothetical.
 *
 * A combining mark plus `String.prototype.normalize("NFC")` is the whole table
 * in fifteen rows, and it is the Unicode standard's own answer to this question
 * rather than this file's. Where no precomposed character exists the result
 * stays decomposed, which is still the right letter and still renders — a far
 * better answer than the escape.
 *
 * NFC and not NFD, and the reason is `src/reader/pages.ts` rather than
 * typography: sheets are packed from the LENGTH of a block's rendered text, so
 * a decomposed `a` + U+0308 would charge two characters of line for a letter
 * drawn as one, and every accented word in the document would push the page
 * break a little further than it should.
 *
 * ## Two kinds of key, which the scan has to tell apart
 *
 * A non-letter accent binds tight: `\"a` is complete, because `"` can never be
 * part of a command name and `readCommandName` therefore stops after one
 * character. A letter-named one cannot — `\v` is a caron and `\vspace` is not —
 * so those are only read as accents when the whole name is the single letter,
 * which greedy name reading already guarantees, and when something follows that
 * can actually be accented.
 *
 * ## Shared with the notes module by copy, deliberately
 *
 * `notes/readable.ts` in `kehikko-notes` carries this same table and says so.
 * It was written from THIS file's `CHAR_ESCAPES` and `STYLE_CMDS` and found
 * this gap on the way past. Neither imports the other: modules meet through the
 * host or not at all, and a cross-module import for a hundred lines of pure
 * text handling would buy a hidden dependency at the price of a duplication
 * nobody can see. Copied, the failure mode of drift is two texts that read
 * slightly differently side by side — visible, and explicable. Imported, it
 * would be a channel neither manifest declares.
 */
export const ACCENT_MARKS: Record<string, string> = {
  '"': "̈", "'": "́", "`": "̀", "^": "̂", "~": "̃",
  "=": "̄", ".": "̇",
  u: "̆", v: "̌", H: "̋", r: "̊",
  c: "̧", k: "̨", d: "̣", b: "̱",
};

/**
 * The dotless letters, which exist only to be accented.
 *
 * `\"\i` is how TeX spells `ï`: the dot is removed so the diaeresis has
 * somewhere to sit. Unicode composes `ï` from a plain dotted `i`, so the base
 * this wants is `i` and not `ı`. Outside an accent's argument `\i` is left to
 * the ordinary command path, because there it is a letter this table has no
 * claim on.
 */
export const DOTLESS: Record<string, string> = { i: "i", j: "j" };

/**
 * One letter with a mark on it, composed where Unicode has a composition.
 *
 * The mark goes after the FIRST character rather than after the whole argument,
 * so that `\"{oo}` — which nobody writes on purpose but which a truncated
 * source can produce — accents the letter it names instead of hanging a
 * diaeresis off the end of a word.
 */
export function accented(base: string, mark: string): string {
  return (base[0] + mark + base.slice(1)).normalize("NFC");
}

/**
 * One character of the source, or the empty string past its end.
 *
 * Every scan in this file walks an index forward and tests the character it
 * lands on, and under `noUncheckedIndexedAccess` those reads are honestly typed
 * `string | undefined`. The temptation is to silence that with a `!`. It would
 * be wrong: `/[a-zA-Z]/.test(undefined)` is `true`, because `test` stringifies
 * its argument and "undefined" is all letters — so a file ending mid-command
 * would have the parser read a name off the end of the string rather than stop.
 * The empty string is the answer that makes every one of those tests false,
 * which is what "there is no character there" should mean.
 */
export function ch(src: string, i: number): string {
  return src[i] ?? "";
}
