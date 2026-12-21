import { type Segment, type Block } from './blocks.ts'
import { ch } from './commands.ts'
import { matchBrace, matchBracket } from './macros.ts'
import { parseInline } from './inline.ts'


/**
 * Every offset this parser produces, converted from UTF-16 units to UTF-8
 * bytes, once, at the boundary.
 *
 * ## The bug this closes, which had been correct-looking for its whole life
 *
 * Every scan in this file walks a JavaScript string, so `match.index`,
 * `indexOf` and every `i++` count UTF-16 code units. `Segment.srcStart` has
 * said "byte offset" since it was written, and on ASCII the two agree exactly,
 * which is why nothing ever caught it. On a document with an em dash in it they
 * do not: a `—` is one unit and three bytes, so every offset after the first
 * one in a file is short by two per dash.
 *
 * That was survivable while the offsets never left this module — a citation a
 * reader pastes into a conversation is a couple of bytes wide and still finds
 * the passage. It stopped being survivable the moment they became a
 * `passage.set`: the protocol says bytes, in as many words and with the reason
 * ("the consumer that opens the file reads bytes and a character count would
 * need the encoding to be agreed on as well"), and the module that consumes
 * them opens the file and counts bytes. Two modules using the same numbers to
 * mean different things is a highlight landing two characters off per em dash
 * above it, with nothing on either side able to notice.
 *
 * ## Why here, and not a conversion where the numbers cross the wire
 *
 * That was looked at and it is worse, for a specific reason. `lib/selection.ts`
 * gets an EXACT offset inside a literal span by adding the rendered characters
 * before the cursor to the span's own start. If the span's start were bytes and
 * the addend characters, the exact case — the one thing that file is careful
 * about — would be quietly wrong in a way a whole-span snap never is. So the
 * two halves are converted together: the spans carry bytes, and that file
 * measures its addend in bytes too.
 *
 * Converting HERE rather than inside the scanners keeps the scanners working in
 * the units JavaScript actually indexes strings in, which is the only way any
 * of them can be read. The one rule that follows: after this function nothing
 * may slice `src` with a block's offsets. Nothing does — `store.ts` and
 * `doors.ts` use them for identity and for display, and the page uses them to
 * name a passage — and a caller that started to would be reading from the wrong
 * place on the first accented character, which is exactly the failure above.
 */
export function inBytes(blocks: Block[], src: string): Block[] {
  const at = byteOffsets(src);
  const clamp = (i: number) => at[Math.max(0, Math.min(i, src.length))] ?? 0;
  const segment = (s: Segment): Segment => ({ ...s, srcStart: clamp(s.srcStart), srcEnd: clamp(s.srcEnd) });
  return blocks.map((block) => {
    const moved = { ...block, srcStart: clamp(block.srcStart), srcEnd: clamp(block.srcEnd) };
    /* Written per field rather than per kind, so a block that grows a third run
       of segments is a compile error here instead of a span that silently keeps
       character offsets. */
    if ("segments" in moved) moved.segments = moved.segments.map(segment);
    if ("caption" in moved) moved.caption = moved.caption.map(segment);
    if ("items" in moved) moved.items = moved.items.map((item) => item.map(segment));
    return moved;
  });
}

/**
 * A UTF-8 byte offset for every UTF-16 position in the string, plus one past
 * the end.
 *
 * A surrogate pair is four bytes across two units and is counted two per unit,
 * which keeps the running total right without either half claiming the other's.
 * The same arithmetic the consumer of these offsets uses on its side, on
 * purpose: two programs agreeing about what a byte is cannot be arranged by
 * both being approximately right.
 *
 * A whole array rather than counting from the start for each offset, because a
 * paper has thousands of segments and the quadratic version is measurable on a
 * thirty-kilobyte chapter.
 */
function byteOffsets(src: string): number[] {
  const out = new Array<number>(src.length + 1);
  let byte = 0;
  for (let i = 0; i < src.length; i++) {
    out[i] = byte;
    const code = src.charCodeAt(i);
    byte += code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code <= 0xdfff ? 2 : 3;
  }
  out[src.length] = byte;
  return out;
}

/** How many bytes the source is, in the units every offset above is now in. */
export function byteLengthOf(src: string): number {
  let byte = 0;
  for (let i = 0; i < src.length; i++) {
    const code = src.charCodeAt(i);
    byte += code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code <= 0xdfff ? 2 : 3;
  }
  return byte;
}

/** Locate the matching \end{env}, honouring nesting of the same environment. */
export function findEnvEnd(src: string, from: number, env: string): { contentEnd: number; blockEnd: number } {
  const openTag = `\\begin{${env}}`;
  const closeTag = `\\end{${env}}`;
  let depth = 1;
  let i = from;
  while (i < src.length) {
    const nextOpen = src.indexOf(openTag, i);
    const nextClose = src.indexOf(closeTag, i);
    if (nextClose === -1) return { contentEnd: src.length, blockEnd: src.length };
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth++;
      i = nextOpen + openTag.length;
      continue;
    }
    depth--;
    if (depth === 0) return { contentEnd: nextClose, blockEnd: nextClose + closeTag.length };
    i = nextClose + closeTag.length;
  }
  return { contentEnd: src.length, blockEnd: src.length };
}

/**
 * The `[key=value,…]` option group a listing opens with, if it has one.
 *
 * Read for `label` and `caption` only, and the caption reduced to its text
 * through `parseInline` so that a `\texttt` in it does not reach a tooltip as
 * markup. The values are brace-matched rather than split on commas, because a
 * caption is prose and prose has commas in it — every listing caption in this
 * thesis does.
 *
 * `end` is where the code starts: just past the group, or exactly `from` when
 * there is none. Only a group that holds a `key=value` counts, so a verbatim
 * body whose first line happens to be an array literal in brackets is left as
 * the code it is.
 */
export function listingOptions(src: string, from: number, limit: number): { label?: string; caption?: string; end: number } {
  if (src[from] !== "[") return { end: from };
  const close = matchBracket(src, from);
  if (close === from || close > limit) return { end: from };
  const out: { label?: string; caption?: string; end: number } = { end: from };
  let i = from + 1;
  while (i < close - 1) {
    const eq = src.indexOf("=", i);
    if (eq === -1 || eq >= close - 1) break;
    const name = src.slice(i, eq).trim();
    if (!/^[a-zA-Z]+$/.test(name)) break;
    out.end = close;
    let v = eq + 1;
    while (src[v] === " ") v++;
    let valueEnd: number;
    let inner: [number, number];
    if (src[v] === "{") {
      valueEnd = Math.min(matchBrace(src, v), close - 1);
      inner = [v + 1, valueEnd - 1];
    } else {
      /* Unbraced values carry no commas of their own, so the next comma ends
         it — and a value with none runs to the end of the group. */
      let j = v;
      while (j < close - 1 && src[j] !== ",") j++;
      valueEnd = j;
      inner = [v, j];
    }
    if (name === "label") out.label = src.slice(inner[0], inner[1]).trim();
    else if (name === "caption") out.caption = parseInline(src, inner[0], inner[1]).map((s) => s.text).join("").trim();
    i = valueEnd;
    while (src[i] === "," || /\s/.test(ch(src, i))) i++;
  }
  return out;
}

/** Find a \label{...} anywhere inside a range (figures put it after \caption). */
export function findLabelIn(src: string, start: number, end: number): string | undefined {
  const idx = src.indexOf("\\label", start);
  if (idx === -1 || idx >= end) return undefined;
  const brace = idx + "\\label".length;
  if (src[brace] !== "{") return undefined;
  const close = matchBrace(src, brace);
  return src.slice(brace + 1, close - 1).trim();
}
