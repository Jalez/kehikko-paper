import { type Segment, type CellAlign, type TableCell, type TableRow, type TableGrid } from './blocks.ts'
import { ch } from './commands.ts'
import { matchBrace, matchBracket, readCommandName } from './macros.ts'
import { parseInline } from './inline.ts'
import { findEnvEnd } from './offsets.ts'


// ---------------------------------------------------------------------------
// Block parsing
// ---------------------------------------------------------------------------

/** The first non-space index at or after `from`, stopping at `limit`. */
export function skipSpace(src: string, from: number, limit: number): number {
  let i = from;
  while (i < limit && /\s/.test(ch(src, i))) i++;
  return i;
}

/** Consume a `\label{...}` immediately following `pos`, if present. */
export function peekLabel(src: string, pos: number, limit: number): { label?: string; end: number } {
  let i = pos;
  while (i < limit && /\s/.test(ch(src, i))) i++;
  if (!src.startsWith("\\label", i)) return { end: pos };
  const brace = i + "\\label".length;
  if (src[brace] !== "{") return { end: pos };
  const close = matchBrace(src, brace);
  return { label: src.slice(brace + 1, close - 1).trim(), end: close };
}

/** Extract every \includegraphics target inside a source range. */
export function extractGraphics(src: string, start: number, end: number): string[] {
  const out: string[] = [];
  const re = /\\includegraphics\s*(\[[^\]]*\])?\s*\{/g;
  const slice = src.slice(start, end);
  let m: RegExpExecArray | null;
  while ((m = re.exec(slice)) !== null) {
    const braceAt = start + m.index + m[0].length - 1;
    const close = matchBrace(src, braceAt);
    out.push(src.slice(braceAt + 1, close - 1).trim());
  }
  return out;
}

/** Extract the first \caption{...} inside a range as inline segments. */
export function extractCaption(src: string, start: number, end: number): Segment[] {
  const idx = src.indexOf("\\caption", start);
  if (idx === -1 || idx >= end) return [];
  let p = idx + "\\caption".length;
  if (src[p] === "*") p++;
  while (src[p] === "[") {
    const nb = matchBracket(src, p);
    if (nb === p) break;
    p = nb;
  }
  if (src[p] !== "{") return [];
  const close = matchBrace(src, p);
  return parseInline(src, p + 1, close - 1);
}

const RULE_CMDS = new Set(["hline", "toprule", "midrule", "bottomrule", "cline", "cmidrule", "hdashline"]);

/** Column alignments from a tabular preamble like `lcc` or `l|p{4cm}|X`. */
function parseColSpec(spec: string): CellAlign[] {
  const out: CellAlign[] = [];
  for (let i = 0; i < spec.length; i++) {
    const c = spec[i];
    if (c === "l") out.push("left");
    else if (c === "c") out.push("center");
    else if (c === "r" || c === "R") out.push("right");
    else if (c === "p" || c === "m" || c === "b" || c === "X") {
      out.push("left");
      // Skip the width argument that follows p/m/b.
      if (spec[i + 1] === "{") i = matchBrace(spec, i + 1) - 1;
    } else if (c === "*" || c === "@" || c === "!" || c === ">" || c === "<") {
      // Repeats and inserts are not modelled; skip their braced argument.
      if (spec[i + 1] === "{") i = matchBrace(spec, i + 1) - 1;
    }
    // '|' and whitespace carry no column of their own.
  }
  return out;
}

/**
 * Find the top-level occurrences of a delimiter inside a source range,
 * ignoring anything nested in braces or escaped with a backslash.
 */
function topLevelSplits(src: string, start: number, end: number, delim: string): number[] {
  const out: number[] = [];
  let depth = 0;
  let i = start;
  while (i < end) {
    const c = src[i];
    if (c === "\\") {
      // `\\` is a row break and `\&` is a literal ampersand — both are two
      // characters, so stepping over the pair is what keeps them out of the way.
      if (delim === "\\\\" && src[i + 1] === "\\" && depth === 0) {
        out.push(i);
        i += 2;
        continue;
      }
      i += 2;
      continue;
    }
    if (c === "{") { depth++; i++; continue; }
    if (c === "}") { depth--; i++; continue; }
    if (depth === 0 && delim === "&" && c === "&") out.push(i);
    i++;
  }
  return out;
}

/** Parse one cell, unwrapping \multicolumn if present. */
function parseCell(src: string, start: number, end: number, fallback: CellAlign): TableCell {
  let s = start;
  while (s < end && /\s/.test(ch(src, s))) s++;

  if (src.startsWith("\\multicolumn", s)) {
    let p = s + "\\multicolumn".length;
    if (src[p] === "{") {
      const nClose = matchBrace(src, p);
      const span = Number(src.slice(p + 1, nClose - 1).trim()) || 1;
      let q = nClose;
      if (src[q] === "{") {
        const aClose = matchBrace(src, q);
        const align = parseColSpec(src.slice(q + 1, aClose - 1))[0] ?? fallback;
        q = aClose;
        if (src[q] === "{") {
          const cClose = matchBrace(src, q);
          return { segments: parseInline(src, q + 1, cClose - 1), align, colSpan: span };
        }
      }
    }
  }

  return { segments: parseInline(src, start, end), align: fallback, colSpan: 1 };
}

/**
 * Parse a tabular body into a grid.
 *
 * Rendering the real table rather than dumping the source matters for more
 * than looks: every cell keeps its own source range, so a single figure in a
 * results table can be highlighted and questioned on its own.
 *
 * Returns null when the body does not look like a regular grid — better to
 * fall back to showing the source than to render a confidently wrong table.
 */
export function parseTabular(src: string, start: number, end: number): TableGrid | null {
  // Locate the innermost tabular-like environment inside the float.
  const envMatch = /\\begin\{(tabular\*?|tabularx|longtable|array)\}/.exec(src.slice(start, end));
  if (!envMatch) return null;

  const envStart = start + envMatch.index;
  /* Group 1 of a regex that matched — `!` because the alternation is
     entirely inside the group, so a match without it is not reachable. */
  const env = envMatch[1]!;
  let p = envStart + envMatch[0].length;

  // tabularx/tabular* take a width argument before the column spec.
  if (env === "tabularx" || env === "tabular*") {
    while (p < end && /\s/.test(ch(src, p))) p++;
    if (src[p] === "{") p = matchBrace(src, p);
  }
  // An optional [t]/[b] positioning argument may precede the spec.
  while (p < end && /\s/.test(ch(src, p))) p++;
  if (src[p] === "[") p = matchBracket(src, p);
  while (p < end && /\s/.test(ch(src, p))) p++;
  if (src[p] !== "{") return null;

  const specClose = matchBrace(src, p);
  const aligns = parseColSpec(src.slice(p + 1, specClose - 1));
  if (aligns.length === 0) return null;

  const bodyEnd = findEnvEnd(src, specClose, env).contentEnd;
  const rowBreaks = topLevelSplits(src, specClose, bodyEnd, "\\\\");

  // Slice the body into row ranges at each `\\`.
  const ranges: { from: number; to: number }[] = [];
  let cursor = specClose;
  for (const br of rowBreaks) {
    ranges.push({ from: cursor, to: br });
    cursor = br + 2;
  }
  if (cursor < bodyEnd) ranges.push({ from: cursor, to: bodyEnd });

  return tableRows(src, ranges, aligns);
}

function tableRows(src: string, ranges: { from: number; to: number }[], aligns: CellAlign[]): TableGrid | null {
  const rows: TableRow[] = [];
  let pendingRule = false;
  let ruleBelow = false;
  let ruleCount = 0;
  let headerBoundary = -1;

  for (const r of ranges) {
    // Strip leading rule commands; they belong to the row that follows.
    let from = r.from;
    for (;;) {
      while (from < r.to && /\s/.test(ch(src, from))) from++;
      if (src[from] !== "\\") break;
      const cmd = readCommandName(src, from);
      if (!cmd || !RULE_CMDS.has(cmd.name)) break;
      let after = cmd.end;
      if (src[after] === "(") { const c = src.indexOf(")", after); after = c === -1 ? after : c + 1; }
      if (src[after] === "{") after = matchBrace(src, after);
      from = after;
      pendingRule = true;
      ruleCount++;
      // The second rule conventionally closes the header block.
      if (ruleCount === 2 && headerBoundary === -1) headerBoundary = rows.length;
    }

    const text = src.slice(from, r.to);
    if (!text.trim()) {
      if (pendingRule) ruleBelow = true;
      continue;
    }

    const seps = topLevelSplits(src, from, r.to, "&");
    const cells: TableCell[] = [];
    let cellStart = from;
    let col = 0;
    for (const sep of [...seps, r.to]) {
      cells.push(parseCell(src, cellStart, sep, aligns[col] ?? "left"));
      col += cells[cells.length - 1]!.colSpan;
      cellStart = sep + 1;
    }

    if (cells.every((c) => c.segments.length === 0)) {
      if (pendingRule) ruleBelow = true;
      continue;
    }

    rows.push({ cells, ruleAbove: pendingRule, isHeader: false });
    pendingRule = false;
    ruleBelow = false;
  }

  if (rows.length === 0) return null;

  // Mark header rows. With a leading rule the boundary is the second rule;
  // otherwise assume a single header row when there is more than one row.
  const boundary = headerBoundary > 0 ? headerBoundary : rows.length > 1 && rows[0]!.ruleAbove ? 1 : 0;
  for (let i = 0; i < boundary; i++) rows[i]!.isHeader = true;

  // A grid whose rows disagree wildly about width is probably mis-parsed.
  const widths = rows.map((r) => r.cells.reduce((n, c) => n + c.colSpan, 0));
  if (Math.max(...widths) - Math.min(...widths) > Math.max(2, aligns.length - 1)) return null;

  return { rows, ruleBelow };
}

/** Split an itemize/enumerate body into per-\item segment lists. */
export function parseItems(src: string, start: number, end: number): Segment[][] {
  const items: Segment[][] = [];
  const positions: number[] = [];
  let i = start;
  while (i < end) {
    if (src[i] === "\\" && src.startsWith("\\item", i)) {
      positions.push(i);
      i += 5;
      continue;
    }
    if (src[i] === "\\") { i += 2; continue; }
    i++;
  }
  for (let k = 0; k < positions.length; k++) {
    let s = positions[k]! + "\\item".length;
    while (src[s] === "[") {
      const nb = matchBracket(src, s);
      if (nb === s) break;
      s = nb;
    }
    const e = k + 1 < positions.length ? positions[k + 1]! : end;
    const segs = parseInline(src, s, e);
    if (segs.length) items.push(segs);
  }
  return items;
}
