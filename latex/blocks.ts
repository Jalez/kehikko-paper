/**
 * A LaTeX -> renderable-block parser that never loses the source offsets.
 *
 * The whole point of this file: the reader sees prose and figures, but every
 * span on screen still knows the byte range in the .tex file it came from. That
 * is what lets a highlight in the browser turn into an exact edit range for the
 * AI, with no diffing or fuzzy matching.
 *
 * Two kinds of segment come out of inline parsing:
 *   - literal:  rendered text is character-identical to the source, so an
 *               offset inside the rendered text maps 1:1 onto the source.
 *   - derived:  the rendering differs from the source (\autocite{x} shows as
 *               [x]), so any selection touching it snaps to the whole segment.
 *
 * Keeping that distinction is what makes selection mapping honest rather than
 * approximate — we never claim a precise offset we cannot actually justify.
 */

export type SegmentStyle = "emph" | "bold" | "code" | "cite" | "ref" | "math" | "quote" | "todo";

export interface Segment {
  /** What the reader sees. */
  text: string;
  /** Byte offset of this segment's source in the containing file. */
  srcStart: number;
  srcEnd: number;
  /** True when `text` is character-identical to source[srcStart..srcEnd]. */
  literal: boolean;
  /**
   * A run of source whitespace rendered as one space, and nothing else.
   *
   * ## Why this is worth a field rather than being inferred
   *
   * It is the ONE kind of derived segment whose rendering rule is total and
   * reversible: every run of whitespace renders as a single space, and a single
   * space written back over the whole run reproduces exactly what the reader
   * sees. That makes it safe to write THROUGH, which no other derived segment
   * is — `\autocite{jones}` renders as `[jones]`, and there is no rule that
   * gets `\autocite{jones}` back from those seven characters.
   *
   * A consumer could try to infer it: a derived segment whose text is one
   * space. That is wrong, and wrong in the direction that damages a file. `~`
   * also renders as one space, and it is a NON-BREAKING space — a thing the
   * author chose on purpose. A plain space written over it would silently
   * change the typesetting of the document, which is exactly the class of edit
   * this module refuses to make on somebody's behalf. So the producer says so,
   * once, in the one place that knows.
   *
   * Never set on a run containing a blank line. A blank line ends a paragraph
   * in LaTeX, so a space written over one would weld two paragraphs together —
   * a structural change made while somebody was correcting a word. Such a run
   * stays an ordinary derived segment, and stays unwritable.
   */
  gap?: boolean;
  styles: SegmentStyle[];
  /** For cite/ref segments: the key(s) being referenced. */
  keys?: string[];
  /**
   * For cite/ref segments: the command that produced it — `autocite`,
   * `textcite`, `ref`, `Cref` — without its backslash.
   *
   * Kept because the command is the whole difference between two renderings
   * of one key: `\textcite{a}` puts the author in the sentence and the year in
   * brackets, `\parencite{a}` puts both in brackets, and `\Cref` capitalises
   * where `\cref` does not. The parser cannot render any of those — see the
   * essay on the four fields below — but it is the only thing that saw which
   * command was written, so it says.
   */
  cmd?: string;
  /**
   * The four fields the parser never sets.
   *
   * ## Why a `\ref` leaves this file as `§key` and a `\cite` as `[key]`
   *
   * A cross-reference is only meaningful once the WHOLE document is known.
   * The label it names usually lives in another file, and the number LaTeX
   * prints for it depends on how many chapters, figures and tables came before
   * it in `\include` order — a fact no single file's parse can know. A citation
   * is the same shape one file over: the key means nothing without the `.bib`.
   * So this parser emits a placeholder that is honest about what it does not
   * know, and `store.ts`, which does see every file in reading order and can
   * open the bibliography, rewrites the text and fills these in. See
   * `latex/labels.ts` and `latex/bib.ts`.
   *
   * They are declared HERE rather than on some wrapper type because the
   * resolved segment travels the same wire as the unresolved one — the page,
   * the door and the notes module all read one `Segment` shape — and a second
   * type for "a segment after resolution" would be a second thing for every
   * consumer to know about, for four optional fields.
   *
   * A resolved segment is still derived, and MORE so: `Chapter 6` has even
   * less to do with `\ref{ch:conclusion}` than `§ch:conclusion` had. Nothing
   * about `literal`, `gap` or the offsets changes when these are filled in.
   */
  /** One line for the tooltip: what this resolved to, or what is wrong. */
  note?: string;
  /** True when a key named here has nothing behind it — no label, no entry. */
  unresolved?: boolean;
  /** For a resolved reference: the block it points at, for a click to go to. */
  target?: { file: string; id: string };
  /** For a citation: what is behind each key, for the card a click opens. */
  sources?: CiteSource[];
}

/**
 * One entry behind a citation, as the card that opens on a click shows it.
 *
 * Reading "(VanLehn, 2011)" answers what is cited; it does not answer whether
 * that is the source the author meant, which is the question that comes up
 * right after an agent has added one. The card answers it with the whole entry
 * and, where the bibliography records a DOI or a URL, somewhere to go and read
 * it. A key with no entry gets a card too, saying so — see `latex/bib.ts`.
 */
export interface CiteSource {
  key: string;
  /** "VanLehn (2011)", or the key itself when there is no entry. */
  label: string;
  /** The whole entry on one line, or what is missing. */
  detail: string;
  /** Somewhere to read it, if the entry says where. Never invented. */
  link: string | null;
}

export type Block =
  | {
      kind: "heading"; id: string; srcStart: number; srcEnd: number; level: number; segments: Segment[]; label?: string;
      /**
       * False for the starred form, which LaTeX leaves out of the numbering.
       *
       * The star used to be stripped and forgotten, which was fine while the
       * only thing read off a heading was its level. It is not fine once
       * `latex/labels.ts` counts headings to number a `\ref`: this thesis
       * opens with `\chapter*{Abstract}` and `\chapter*{Tiivistelmä}`, and a
       * counter that saw those would call the introduction Chapter 3.
       */
      numbered: boolean;
    }
  | { kind: "paragraph"; id: string; srcStart: number; srcEnd: number; segments: Segment[] }
  | { kind: "figure"; id: string; srcStart: number; srcEnd: number; graphics: string[]; caption: Segment[]; label?: string }
  | { kind: "list"; id: string; srcStart: number; srcEnd: number; ordered: boolean; items: Segment[][] }
  | {
      kind: "equation"; id: string; srcStart: number; srcEnd: number; latex: string; label?: string;
      /** `equation`, `align*` … kept because the star is what decides whether it is numbered. */
      env: string;
    }
  | {
      kind: "table"; id: string; srcStart: number; srcEnd: number; raw: string;
      caption: Segment[]; label?: string;
      /** Parsed grid, or null when the body was too irregular to trust. */
      grid: TableGrid | null;
    }
  | {
      kind: "verbatim"; id: string; srcStart: number; srcEnd: number; raw: string; env: string;
      /**
       * The `label=` and `caption=` a listing carries in its option group.
       *
       * `\begin{lstlisting}[caption={…},label={lst:x}]` is how the `listings`
       * package labels a listing — there is no `\label` inside a verbatim body,
       * because inside one a backslash is a backslash. So the option group is
       * the only place a listing's label can be, and `raw` no longer includes
       * it: `basicstyle=\ttfamily\small` is an instruction to LaTeX and not a
       * line of the author's code, and drawing it in the code box was
       * presenting it as one.
       *
       * `title` and not `caption`, because `caption` on a block means a run
       * of segments to `inBytes` and to every consumer that walks captions,
       * and a string under that name was a type error in three places — which
       * is the check working as its own comment promises.
       */
      label?: string;
      title?: string;
    }
  | { kind: "comment"; id: string; srcStart: number; srcEnd: number; text: string }
  | { kind: "preamble"; id: string; srcStart: number; srcEnd: number; raw: string }
  /** \include{chapters/3_methods} — the edge that defines document order. */
  | {
      kind: "include";
      id: string;
      srcStart: number;
      srcEnd: number;
      target: string;
      /** The command that pulled it in — `include`, `input`, `subfile` — which decides whether the file can be compiled alone. */
      via?: string;
    }
  /** \maketitle, \tableofcontents, \printbibliography … structural, not prose. */
  | { kind: "structure"; id: string; srcStart: number; srcEnd: number; command: string }
  | { kind: "unknown"; id: string; srcStart: number; srcEnd: number; raw: string; env?: string };

/**
 * A run of segments as one line of plain text — a heading's title, mostly.
 *
 * One function because three places read a heading's words: the outline in
 * `store.ts`, `passage.section` published from the page, and `list_sections`.
 * A section is matched by its TITLE across modules, so two spellings of one
 * heading would be a link that never resolves.
 */
export function plainText(segments: readonly { text: string }[]): string {
  return segments
    .map((s) => s.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

type Spanned = { file: string; kind: string; srcStart: number; srcEnd: number };

/**
 * A section's byte span: from its heading to the next heading of any level in
 * the same file, else to the end of what that file holds. Shared by the page
 * (`passage.section`) and the door (`list_sections`) so the two agree.
 */
export function spanOf(blocks: readonly Spanned[], heading: Spanned): { from: number; to: number } {
  const same = blocks.filter((b) => b.file === heading.file);
  const next = same.find((b) => b.kind === "heading" && b.srcStart > heading.srcStart);
  const end = next ? next.srcStart : Math.max(heading.srcEnd, ...same.map((b) => b.srcEnd));
  return { from: heading.srcStart, to: end };
}

export type CellAlign = "left" | "center" | "right";

export interface TableCell {
  segments: Segment[];
  align: CellAlign;
  colSpan: number;
}

export interface TableRow {
  cells: TableCell[];
  /** A horizontal rule sits above this row. */
  ruleAbove: boolean;
  isHeader: boolean;
}

export interface TableGrid {
  rows: TableRow[];
  /** True when a rule closes the table. */
  ruleBelow: boolean;
}

export interface ParsedDocument {
  /** Path relative to the project's tex root. */
  path: string;
  blocks: Block[];
  /** Byte length of the source this was parsed from, for staleness checks. */
  sourceLength: number;
}
