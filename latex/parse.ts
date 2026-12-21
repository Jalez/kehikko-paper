import { type Block, type ParsedDocument } from './blocks.ts'
import { HEADING_LEVELS, VERBATIM_ENVS, FIGURE_ENVS, TABLE_ENVS, LIST_ENVS, MATH_ENVS, INCLUDE_CMDS, STRUCTURE_CMDS, ch } from './commands.ts'
import { type Macro, withMacros, findMacros, nextId, matchBrace, matchBracket, readCommandName, isCommentStart } from './macros.ts'
import { parseInline } from './inline.ts'
import { skipSpace, peekLabel, extractGraphics, extractCaption, parseTabular, parseItems } from './tables.ts'
import { inBytes, byteLengthOf, findEnvEnd, listingOptions, findLabelIn } from './offsets.ts'
export { type SegmentStyle, type Segment, type CiteSource, type Block, plainText, spanOf, type CellAlign, type TableCell, type TableRow, type TableGrid, type ParsedDocument } from './blocks.ts'
export { TODO_MACROS } from './commands.ts'
export { type Macro, findMacros } from './macros.ts'
export { parseInline } from './inline.ts'


/**
 * Parse a full .tex source into blocks.
 *
 * `path` is carried through so blocks can be addressed as (path, srcStart).
 *
 * `exists` answers `\IfFileExists{f}{…}{…}` — whether LaTeX would find `f`.
 * The parser reads no disk, so the question is put to whoever called it:
 * `store.ts` answers it with the same fence every include goes through. Left
 * out, nothing exists and the false branch is taken, which is the answer a
 * parse of a string with no directory behind it can honestly give.
 */
export function parseLatex(
  src: string,
  path: string,
  macros: ReadonlyMap<string, Macro> = findMacros(src),
  exists: (target: string) => boolean = () => false,
): ParsedDocument {
  return withMacros(macros, () => parseBlocks(src, path, exists));
}

function parseBlocks(src: string, path: string, exists: (target: string) => boolean): ParsedDocument {
  const blocks: Block[] = [];
  let i = 0;

  // Fold the preamble into one collapsed block — it is real source the AI may
  // need to edit, but nobody wants to scroll through fontspec setup.
  const docBegin = src.indexOf("\\begin{document}");
  if (docBegin > 0) {
    blocks.push({
      kind: "preamble",
      id: nextId("preamble"),
      srcStart: 0,
      srcEnd: docBegin + "\\begin{document}".length,
      raw: src.slice(0, docBegin),
    });
    i = docBegin + "\\begin{document}".length;
  }

  /*
   * The block loop, over one range of the source.
   *
   * A range and not the whole file because of `\IfFileExists{f}{yes}{no}`:
   * the branch LaTeX would take is parsed in place, as blocks of this file at
   * their own offsets, and it has to stop at the brace that closes the branch
   * rather than run on into the other one. Everything in it that used to say
   * `src.length` says `limit`, and for the file as a whole the two are equal.
   */
  const scan = (from: number, limit: number): void => {
    let i = from;
    while (i < limit) {
      // Skip blank space between blocks.
      if (/\s/.test(ch(src, i))) { i++; continue; }

      // Comment runs collapse into a single block so provenance notes stay visible.
      if (isCommentStart(src, i)) {
        const startAt = i;
        while (i < limit) {
          if (!isCommentStart(src, i)) break;
          const nl = src.indexOf("\n", i);
          i = nl === -1 ? limit : nl + 1;
          // Keep consuming only if the next line is also a comment.
          let j = i;
          while (j < limit && /[ \t]/.test(ch(src, j))) j++;
          if (!isCommentStart(src, j)) break;
          i = j;
        }
        const text = src
          .slice(startAt, i)
          .split("\n")
          .map((l) => l.replace(/^\s*%+\s?/, ""))
          .join("\n")
          .trim();
        if (text) {
          blocks.push({ kind: "comment", id: nextId("comment"), srcStart: startAt, srcEnd: i, text });
        }
        continue;
      }

      if (src[i] === "\\") {
        const cmd = readCommandName(src, i);

        if (cmd && HEADING_LEVELS[cmd.name.replace(/\*$/, "")] !== undefined && src[cmd.end] === "{") {
          const bare = cmd.name.replace(/\*$/, "");
          const close = matchBrace(src, cmd.end);
          const { label, end: afterLabel } = peekLabel(src, close, limit);
          blocks.push({
            kind: "heading",
            id: nextId("heading"),
            srcStart: i,
            srcEnd: afterLabel,
            level: HEADING_LEVELS[bare]!,
            segments: parseInline(src, cmd.end + 1, close - 1),
            label,
            numbered: !cmd.name.endsWith("*"),
          });
          i = afterLabel;
          continue;
        }

        /*
         * `\IfFileExists{chapters/recode.tex}{…}{…}`, at the start of a block,
         * resolved the way LaTeX resolves it: whichever branch applies is
         * parsed in place, as blocks of this file at their own offsets, and
         * the other branch is skipped. A paper uses it for a part that appears
         * once a script has produced its file — `{\input{f}}` in the true
         * branch — and before this the whole line was read as a paragraph, so
         * the file the PDF plainly contains was in no file list, no section
         * list and no `read_paper`.
         *
         * The head — `\IfFileExists{…}` itself — becomes a `structure` block,
         * so the line is still real source with a block over it rather than a
         * gap. Only a well-formed call with all three groups is taken;
         * anything else falls through to prose, which is what it was before.
         *
         * Ported from the reader this module had before version 2
         * (`paper-input-and-pdf-figures`), where it was written for the thesis.
         */
        if (cmd && cmd.name === "IfFileExists" && src[cmd.end] === "{") {
          const nameClose = matchBrace(src, cmd.end);
          const yesOpen = skipSpace(src, nameClose, limit);
          const yesClose = src[yesOpen] === "{" ? matchBrace(src, yesOpen) : yesOpen;
          const noOpen = skipSpace(src, yesClose, limit);
          const noClose = src[noOpen] === "{" ? matchBrace(src, noOpen) : noOpen;
          if (yesClose > yesOpen && noClose > noOpen && noClose <= limit) {
            const target = src.slice(cmd.end + 1, nameClose - 1).trim();
            blocks.push({
              kind: "structure",
              id: nextId("structure"),
              srcStart: i,
              srcEnd: nameClose,
              command: src.slice(i, nameClose),
            });
            if (exists(target)) scan(yesOpen + 1, yesClose - 1);
            else scan(noOpen + 1, noClose - 1);
            i = noClose;
            continue;
          }
        }

        if (cmd && INCLUDE_CMDS.has(cmd.name) && src[cmd.end] === "{") {
          const close = matchBrace(src, cmd.end);
          blocks.push({
            kind: "include",
            id: nextId("include"),
            srcStart: i,
            srcEnd: close,
            target: src.slice(cmd.end + 1, close - 1).trim(),
            via: cmd.name,
          });
          i = close;
          continue;
        }

        if (cmd && STRUCTURE_CMDS.has(cmd.name.replace(/\*$/, ""))) {
          let e = cmd.end;
          // Swallow an optional [..] title and an empty {} terminator.
          e = matchBracket(src, e);
          if (src[e] === "{") e = matchBrace(src, e);
          blocks.push({
            kind: "structure",
            id: nextId("structure"),
            srcStart: i,
            srcEnd: e,
            command: src.slice(i, e).trim(),
          });
          i = e;
          continue;
        }

        if (cmd && cmd.name === "end") {
          // A stray \end{document} or similar: consume and move on.
          const close = src[cmd.end] === "{" ? matchBrace(src, cmd.end) : cmd.end;
          i = close;
          continue;
        }

        if (cmd && cmd.name === "begin" && src[cmd.end] === "{") {
          const nameClose = matchBrace(src, cmd.end);
          const env = src.slice(cmd.end + 1, nameClose - 1).trim();
          const bodyEnd = findEnvEnd(src, nameClose, env);
          const contentEnd = bodyEnd.contentEnd;
          const blockEnd = bodyEnd.blockEnd;
          const { label, end: afterLabel } = peekLabel(src, blockEnd, limit);

          if (FIGURE_ENVS.has(env)) {
            const inner = findLabelIn(src, nameClose, contentEnd);
            blocks.push({
              kind: "figure",
              id: nextId("figure"),
              srcStart: i,
              srcEnd: afterLabel,
              graphics: extractGraphics(src, nameClose, contentEnd),
              caption: extractCaption(src, nameClose, contentEnd),
              label: inner ?? label,
            });
          } else if (TABLE_ENVS.has(env)) {
            const inner = findLabelIn(src, nameClose, contentEnd);
            blocks.push({
              kind: "table",
              id: nextId("table"),
              srcStart: i,
              srcEnd: afterLabel,
              raw: src.slice(i, blockEnd),
              caption: extractCaption(src, nameClose, contentEnd),
              label: inner ?? label,
              grid: parseTabular(src, nameClose, contentEnd),
            });
          } else if (LIST_ENVS.has(env)) {
            blocks.push({
              kind: "list",
              id: nextId("list"),
              srcStart: i,
              srcEnd: afterLabel,
              ordered: env === "enumerate",
              items: parseItems(src, nameClose, contentEnd),
            });
          } else if (MATH_ENVS.has(env)) {
            const inner = findLabelIn(src, nameClose, contentEnd);
            blocks.push({
              kind: "equation",
              id: nextId("equation"),
              srcStart: i,
              srcEnd: afterLabel,
              latex: src.slice(nameClose, contentEnd).trim(),
              label: inner ?? label,
              env,
            });
          } else if (VERBATIM_ENVS.has(env)) {
            const options = listingOptions(src, nameClose, contentEnd);
            blocks.push({
              kind: "verbatim",
              id: nextId("verbatim"),
              srcStart: i,
              srcEnd: afterLabel,
              raw: src.slice(options.end, contentEnd),
              env,
              label: options.label,
              title: options.caption,
            });
          } else if (env === "document" || env === "abstract" || env === "center") {
            // Transparent wrappers: step inside and keep parsing normally.
            i = nameClose;
            continue;
          } else {
            blocks.push({
              kind: "unknown",
              id: nextId("env"),
              srcStart: i,
              srcEnd: afterLabel,
              raw: src.slice(i, blockEnd),
              env,
            });
          }
          i = afterLabel;
          continue;
        }
      }

      // Anything else is running prose: consume to the next blank line or to the
      // next construct that starts its own block.
      const paraStart = i;
      let j = i;
      while (j < limit) {
        if (src[j] === "\n") {
          // A blank line ends the paragraph.
          let k = j + 1;
          while (k < limit && /[ \t\r]/.test(ch(src, k))) k++;
          if (k >= limit || src[k] === "\n") { j = k; break; }
          // A line starting a new construct also ends it.
          //
          // `\include` and `\input` are constructs too, and they were not on
          // this list: a chapter that ended in prose with `\include{chapters/2}`
          // on the very next line — no blank line between — swallowed the
          // include into the paragraph, where the unknown-command fallback
          // rendered it as the bare word `chapters/2` and the chapter it named
          // was never opened. The thesis's own `main.tex` carries a comment
          // about exactly this ("an \input abstract shows up in the reading
          // view as a bare filename"). LaTeX's `\include` starts a new page, so
          // it is never mid-paragraph in any document that compiles.
          if (src[k] === "\\") {
            const c2 = readCommandName(src, k);
            const bare = c2?.name.replace(/\*$/, "");
            if (
              c2 &&
              (bare === "begin" || bare === "end" || (bare && HEADING_LEVELS[bare] !== undefined) || INCLUDE_CMDS.has(c2.name) || c2.name === "IfFileExists")
            ) {
              j = j + 1;
              break;
            }
          }
          if (isCommentStart(src, k)) { j = j + 1; break; }
          j = k;
          continue;
        }
        if (src[j] === "\\") {
          const c2 = readCommandName(src, j);
          if (c2 && (c2.name === "begin" || c2.name === "end")) break;
          if (c2) { j = c2.end; continue; }
        }
        j++;
      }
      if (j <= paraStart) j = paraStart + 1;
      const segments = parseInline(src, paraStart, j);
      if (segments.some((s) => s.text.trim().length > 0)) {
        blocks.push({ kind: "paragraph", id: nextId("para"), srcStart: paraStart, srcEnd: j, segments });
      }
      i = j;
    }
  };
  scan(i, src.length);

  return { path, blocks: inBytes(blocks, src), sourceLength: byteLengthOf(src) };
}
