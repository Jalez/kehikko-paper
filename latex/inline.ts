import { type SegmentStyle, type Segment } from './blocks.ts'
import { CITE_CMDS, REF_CMDS, STYLE_CMDS, DROP_WITH_ARG, TODO_MACROS, CHAR_ESCAPES, SYMBOL_CMDS, ACCENT_MARKS, DOTLESS, accented, ch } from './commands.ts'
import { activeMacros, expandMacro, matchBrace, matchBracket, readCommandName, isCommentStart } from './macros.ts'

/** How deep one macro may expand into another before this gives up. */
const MAX_MACRO_DEPTH = 8;
let macroDepth = 0;

// ---------------------------------------------------------------------------
// Inline parsing: source range -> styled, source-mapped segments
// ---------------------------------------------------------------------------

/**
 * Parse the inline content of source[start..end) into segments.
 *
 * `inherited` styles are pushed down into nested content so that highlighting
 * inside \emph{...} still yields exact literal offsets.
 */
export function parseInline(src: string, start: number, end: number, inherited: SegmentStyle[] = []): Segment[] {
  const out: Segment[] = [];
  let literalStart = -1;
  let i = start;

  const flushLiteral = (upto: number) => {
    if (literalStart < 0) return;
    const text = src.slice(literalStart, upto);
    if (text.length > 0) {
      out.push({ text, srcStart: literalStart, srcEnd: upto, literal: true, styles: [...inherited] });
    }
    literalStart = -1;
  };

  const pushDerived = (text: string, s: number, e: number, styles: SegmentStyle[], keys?: string[], cmd?: string) => {
    out.push({ text, srcStart: s, srcEnd: e, literal: false, styles: [...inherited, ...styles], keys, cmd });
  };

  const context = { src, end, inherited, out, pushDerived };
  while (i < end) {
    const c = src[i];

    // Comments inside a paragraph: drop through end of line.
    if (isCommentStart(src, i)) {
      flushLiteral(i);
      const nl = src.indexOf("\n", i);
      i = nl === -1 || nl > end ? end : nl + 1;
      continue;
    }

    const punctuation = punctuationAt(src, i);
    if (punctuation) {
      flushLiteral(i);
      pushDerived(punctuation.text, i, i + punctuation.width, []);
      i += punctuation.width;
      continue;
    }

    // Inline math.
    if (c === "$") {
      flushLiteral(i);
      const isDouble = src[i + 1] === "$";
      const delim = isDouble ? "$$" : "$";
      let close = src.indexOf(delim, i + delim.length);
      if (close === -1 || close > end) close = end;
      // Keep the raw LaTeX; the client renders it with KaTeX. Math segments
      // are derived, so a selection touching one snaps to the whole span — the
      // rendered maths has no honest per-character source correspondence.
      const latex = src.slice(i + delim.length, close);
      pushDerived(latex, i, Math.min(close + delim.length, end), ["math"]);
      i = Math.min(close + delim.length, end);
      continue;
    }

    // Brace groups with no command in front: transparent, just recurse.
    if (c === "{") {
      flushLiteral(i);
      const close = Math.min(matchBrace(src, i), end);
      out.push(...parseInline(src, i + 1, close - 1, inherited));
      i = close;
      continue;
    }

    if (c === "\\") {
      const cmd = readCommandName(src, i);
      if (!cmd) { i++; continue; }
      flushLiteral(i);
      i = inlineCommand(context, i, cmd.name, cmd.end);
      continue;
    }

    if (literalStart < 0) literalStart = i;
    i++;
  }

  flushLiteral(end);
  return normalizeWhitespace(out);
}

interface InlineContext {
  src: string;
  end: number;
  inherited: SegmentStyle[];
  out: Segment[];
  pushDerived(text: string, start: number, end: number, styles: SegmentStyle[], keys?: string[], cmd?: string): void;
}

function punctuationAt(src: string, i: number) {
  if (src[i] === "~") return { text: " ", width: 1 };
  if (src[i] !== src[i + 1]) return null;
  if (src[i] === "`") return { text: "“", width: 2 };
  if (src[i] === "'") return { text: "”", width: 2 };
  return null;
}

function inlineCommand(context: InlineContext, i: number, name: string, p: number): number {
  const { src, pushDerived } = context;

  // \% \& \_ ... render as the bare character.
  if (CHAR_ESCAPES[name] !== undefined) {
    pushDerived(CHAR_ESCAPES[name], i, p, []);
    return p;
  }

  // Symbol commands: no arguments, fixed rendering. Swallow a following
  // brace pair used purely to terminate the name (\LaTeX{}).
  if (SYMBOL_CMDS[name] !== undefined) {
    let e = p;
    if (src[e] === "{" && src[e + 1] === "}") e += 2;
    const text = SYMBOL_CMDS[name];
    if (text) pushDerived(text, i, e, []);
    return e;
  }
  const mark = ACCENT_MARKS[name];
  if (mark !== undefined) return accent(context, i, name, p, mark);

  // Skip optional args so \autocite[see][12]{key} lands on the real arg.
  while (src[p] === "[") {
    const nb = matchBracket(src, p);
    if (nb === p) break;
    p = nb;
  }
  // Citations render as a bracketed key list — a PLACEHOLDER, which
  // `store.ts` rewrites once it has opened the bibliography. See the essay
  // on `Segment.note` for why that cannot happen here.
  if (CITE_CMDS.has(name)) {
    const close = src[p] === "{" ? matchBrace(src, p) : p;
    const keys = src.slice(p + 1, Math.max(p + 1, close - 1)).split(",").map((k) => k.trim()).filter(Boolean);
    pushDerived(`[${keys.join(", ")}]`, i, close, ["cite"], keys, name);
    return close;
  }

  // Cross-references render as a marker, for the same reason and with the
  // same resolver. Split on commas because `\cref{a,b}` is one command
  // naming two labels, and a resolver handed `a,b` as one key would say
  // there is no such label when there are two.
  if (REF_CMDS.has(name)) {
    const close = src[p] === "{" ? matchBrace(src, p) : p;
    const keys = src.slice(p + 1, Math.max(p + 1, close - 1)).split(",").map((k) => k.trim()).filter(Boolean);
    pushDerived(`§${keys.join(", ")}`, i, close, ["ref"], keys, name);
    return close;
  }
  return commandContent(context, i, name, p);
}

// An accent escape: not markup around a letter, but the letter itself.
//
// Placed here — after the two escape tables, before the optional-argument
// skip — for two reasons. It must come after them because a key in either
// would otherwise be shadowed (they do not in fact overlap, and this
// ordering is what keeps that true if one of them ever grows). It must
// come before the `[` skip because `\'[` is an accented bracket in
// principle and never an optional argument, and because everything below
// this point assumes the command takes a braced argument in the ordinary
// way, which an accent does not.
//
// Mathematics never reaches here at all: `$…$` is consumed whole by the
// branch above and handed to KaTeX verbatim, so `$\hat{x}$` keeps its
// backslash. Composing a combining circumflex into maths would hand the
// renderer something that is not LaTeX.
function accent(context: InlineContext, i: number, name: string, p: number, mark: string): number {
  const { src, end, inherited, out, pushDerived } = context;
  // `\c{c}` and `\c c` are both cedillas, and a letter-named accent is
  // allowed the space that separates it from its argument — TeX eats it.
  // A control symbol is not: `\" a` is a diaeresis on a space, and
  // guessing otherwise would be this parser being cleverer about the
  // author's source than the compiler that produced their PDF.
  let at = p;
  if (/^[a-zA-Z]$/.test(name)) while (src[at] === " ") at++;

  let base = "";
  let after = at;
  if (src[at] === "{") {
    const close = Math.min(matchBrace(src, at), end);
    const inner = src.slice(at + 1, close - 1);
    // Only a plain letter or a dotless one. Anything else — a nested
    // command, a brace group, an empty `\^{}` — is left to the paths
    // below, which keep the group and its content rather than guessing at
    // a base that is not a letter.
    if (DOTLESS[inner.slice(1)] !== undefined && inner.startsWith("\\")) base = DOTLESS[inner.slice(1)]!;
    else if (/^[^\\{}]+$/.test(inner)) base = inner;
    if (base) after = close;
  } else if ((src[at] === "\\" && DOTLESS[ch(src, at + 1)] !== undefined) && !/[a-zA-Z]/.test(ch(src, at + 2))) {
    base = DOTLESS[ch(src, at + 1)]!;
    after = at + 2;
  } else if (/^[a-zA-Z]$/.test(ch(src, at))) {
    base = ch(src, at);
    after = at + 1;
  }

  if (base) {
    // Derived, because the rendering is shorter than the source it came
    // from and no offset inside it would mean anything: a selection that
    // lands on the `ä` gets the whole `\"a`, which is the only edit range
    // that could honestly be sent back to be rewritten.
    pushDerived(accented(base, mark), i, after, []);
    return after;
  }

  // Nothing to accent. The escape is emitted as ITSELF — a literal
  // segment whose text is exactly the source it points at, so the offset
  // invariant holds — rather than being dropped by the fallback at the
  // bottom of this function.
  //
  // This is the one place the unknown-command policy is deliberately not
  // followed, and it is worth saying why. Dropping an unrecognised
  // wrapper is safe: `\foo{words}` still shows its words. Dropping an
  // unrecognised ACCENT is exactly the bug this branch was written to
  // remove, one character further along. Showing `\"` is ugly and
  // self-announcing, which is the failure a reader can act on.
  out.push({ text: src.slice(i, p), srcStart: i, srcEnd: p, literal: true, styles: [...inherited] });
  return p;
}

function commandContent(context: InlineContext, i: number, name: string, p: number): number {
  const { src, inherited, out, pushDerived } = context;
  // Styling commands: recurse so inner text keeps exact offsets.
  if (STYLE_CMDS[name]) {
    const close = src[p] === "{" ? matchBrace(src, p) : p;
    if (close > p) {
      out.push(...parseInline(src, p + 1, close - 1, [...inherited, STYLE_CMDS[name]]));
    }
    return close;
  }

  // Author's todonotes, and the one behaviour in this parser that was
  // changed rather than copied.
  //
  // Where it came from, this collapsed to a bare pin glyph and the note's
  // text was lifted out onto a margin rail, where it could be answered.
  // There is no rail here: this app reads a paper and takes no writes. Kept
  // as it was, the text of every annotation an author wrote would vanish
  // behind a ◆ pointing at nothing — a silent loss, and the worst kind,
  // because the page would still look complete. So the pin stays (it says
  // at a glance that this is a note rather than the argument) and the text
  // follows it in the reading flow, carrying the `todo` style down into
  // whatever markup is inside it.
  if (TODO_MACROS[name] !== undefined) {
    const close = src[p] === "{" ? matchBrace(src, p) : p;
    pushDerived("◆\u00a0", i, p, ["todo"]);
    if (close > p) out.push(...parseInline(src, p + 1, close - 1, [...inherited, "todo"]));
    return Math.max(close, p);
  }

  // Commands whose content should vanish from the rendered view.
  if (DROP_WITH_ARG.has(name)) {
    const close = src[p] === "{" ? matchBrace(src, p) : p;
    return Math.max(close, p);
  }

  // A macro the paper defined for itself. See `Macro` above for why these
  // are expanded at all and for the offsets an expansion may claim.
  const macro = activeMacros.get(name);
  if (macro && src[p] === "{" && macroDepth < MAX_MACRO_DEPTH) {
    const close = matchBrace(src, p);
    const expanded = expandMacro(macro, src.slice(p + 1, close - 1));
    macroDepth += 1;
    // Parsed in its own buffer, because the expansion is not in the file:
    // the offsets the recursive call produces are offsets into a string
    // that exists for one statement, and letting a single one of them
    // escape would be this parser telling a lie of exactly the kind it was
    // written to make impossible. So every segment that comes back is
    // flattened onto the range of the macro call itself.
    const inner = parseInline(expanded, 0, expanded.length, inherited);
    macroDepth -= 1;
    for (const seg of inner) {
      out.push({ ...seg, srcStart: i, srcEnd: close, literal: false });
    }
    return close;
  }

  // Unknown command with an argument: drop the wrapper, keep the content.
  if (src[p] === "{") {
    const close = matchBrace(src, p);
    out.push(...parseInline(src, p + 1, close - 1, inherited));
    return close;
  }

  // Unknown bare command: drop it.
  return p;
}

/**
 * Make hard-wrapped source read as flowing prose without losing exactness.
 *
 * A .tex paragraph is wrapped at ~90 columns, so its literal text is full of
 * newlines that must render as single spaces. Rewriting the segment wholesale
 * would force it to derived, and a derived segment cannot be subdivided — which
 * would make a one-sentence annotation decorate the entire paragraph.
 *
 * So instead of collapsing in place, we *split*: each run of words stays a
 * literal segment with exact offsets, and only the whitespace between them
 * becomes a derived single space. Precision is preserved everywhere it
 * actually matters, and it is given up only on the gaps between words.
 *
 * ## The gaps are MARKED, and that turned out to matter a great deal
 *
 * Each of those single spaces carries `gap: true`. The paragraph above says
 * precision "is given up" on them, and that was read downstream as "these are
 * as unwritable as a citation is" — which locked every paragraph in a
 * hard-wrapped thesis while its headings, having no collapsed whitespace in
 * them, stayed editable. Measured at 1% of paragraph characters against 100% of
 * heading characters; `dev/typeable.probe.ts` is the probe and the person using
 * it put it plainly: "so I can edit the titles of sections but not the text
 * itself?"
 *
 * Precision is not what is given up here. What is given up is the one-for-one
 * CHARACTER mapping, and that is not the same claim as "this cannot be written
 * back". The rule collapsing these is total and it inverts: any run of
 * whitespace renders as one space, and one space written over the whole run
 * reproduces exactly what the reader sees. The flag says which segments that
 * argument applies to, so that `latex/edit.ts` can write through them and go on
 * refusing everything else. See the essay on `gap` in `Segment`.
 */
function normalizeWhitespace(segments: Segment[]): Segment[] {
  const out: Segment[] = [];

  for (const seg of segments) {
    if (!seg.literal) {
      if (seg.text.length > 0) out.push(seg);
      continue;
    }

    const re = /\s+/g;
    let last = 0;
    let m: RegExpExecArray | null;

    while ((m = re.exec(seg.text)) !== null) {
      // A lone space already renders correctly; leave it inside the literal run.
      if (m[0] === " ") continue;

      if (m.index > last) {
        out.push({
          ...seg,
          text: seg.text.slice(last, m.index),
          srcStart: seg.srcStart + last,
          srcEnd: seg.srcStart + m.index,
          literal: true,
        });
      }
      out.push({
        ...seg,
        text: " ",
        srcStart: seg.srcStart + m.index,
        srcEnd: seg.srcStart + m.index + m[0].length,
        literal: false,
        /* A blank line is not a gap. It ends a paragraph, so a space written
           over it would weld two paragraphs into one while somebody was
           correcting a word. Defensive rather than reachable — a paragraph
           block already ends at the blank line that would produce this — and it
           is here because the day some other block kind hands whitespace to
           this function, the failure would be structural and silent. */
        gap: !/\n[^\S\n]*\n/.test(m[0]),
      });
      last = m.index + m[0].length;
    }

    if (last < seg.text.length) {
      out.push({
        ...seg,
        text: seg.text.slice(last),
        srcStart: seg.srcStart + last,
        srcEnd: seg.srcEnd,
        literal: true,
      });
    }
  }

  // Drop whitespace that ended up at the very edges, so a paragraph does not
  // render with a stray leading or trailing space.
  while (out.length && !out[0]!.literal && out[0]!.text.trim() === "") out.shift();
  while (out.length && !out[out.length - 1]!.literal && out[out.length - 1]!.text.trim() === "") out.pop();

  return out.filter((s) => s.text.length > 0);
}
