/**
 * SyncTeX, read here rather than by a `synctex` binary.
 *
 * ## Why this file exists at all
 *
 * A compiled PDF is a picture of the paper and the `.tex` is the paper. The
 * moment the two sit side by side, somebody clicks a sentence in the picture
 * and expects the cursor to land in the source, and selects a line of source
 * and expects to be shown where it came out. An engine run with SyncTeX on
 * writes the table that answers both: for every box and every piece of glue it
 * shipped, which input file and which LINE of it was being read when that node
 * was made, and where on which page it landed.
 *
 * The usual way to ask that table a question is the `synctex` command, which
 * ships with TeX Live. This machine has Tectonic and no `synctex`, and a module
 * that needed a second install to tell a click from a line would be a module
 * that works on one desk. The format is line-oriented text behind gzip, so it
 * is parsed here. Pure: bytes in, a table out, and two questions asked of it.
 *
 * ## What the table can and cannot say, which is the honest part
 *
 * SyncTeX records BOXES, GLUE, KERNS and MATH switches. It does not record
 * glyphs. So the finest thing it knows about a sentence is where the spaces
 * are — every inter-word glue carries the source line the space was typed on —
 * and everything this file answers is built from that:
 *
 *  - **Line, not column.** A record names a line. There is no column in what
 *    Tectonic or pdfTeX write. Finer than a line is somebody else's job: the
 *    page reads the PDF's own text. A pressed word is looked for in the line
 *    named here (`src/pdf/words.ts`); and a passage of source is looked for on
 *    the page itself, with what `forward` answers as the hint and the fallback
 *    rather than as the mark (`src/pdf/find.ts`).
 *  - **Inside a paragraph it is good to the space.** A source line's words end
 *    at the glue typed after them, so the extent of one source line on one
 *    printed line is the run between the last glue of the line before it and
 *    its own last glue. Hyphenation does not disturb that: a word broken across
 *    two printed lines has glue only at its ends.
 *  - **Maths is one lump.** Inline maths is bracketed by two `$` records and a
 *    display is a box; nothing inside either is told apart.
 *  - **Floats answer from where they LANDED.** A figure typed on line 40 and
 *    floated to the top of the next page is found on that next page, which is
 *    right, and the click on its caption goes to the caption's line.
 *  - **Anything a macro typeset answers with the line that CALLED it.** A
 *    `\maketitle`, a bibliography printed from a `.bbl`, a table of contents:
 *    the click lands on the command, or in a file this paper does not own, and
 *    `reverse` refuses the second rather than opening a file from the bundle.
 *
 * ## Coordinates
 *
 * Scaled points — 65536 to a TeX point — measured from the TOP-LEFT corner of
 * the page, `y` running down to a BASELINE, with a height above it and a depth
 * below. Everything is handed out in PDF points (72 to the inch), still from
 * the top-left and still running down, because that is the arithmetic a canvas
 * wants: multiply by the scale and draw.
 */

/** A box or a leaf, as the file records it. Positions in PDF points from the top-left. */
export interface SyncNode {
  /** One-based page. */
  page: number
  /** Which `Input:` this was read from. */
  tag: number
  line: number
  x: number
  /** The baseline. */
  y: number
  w: number
  h: number
  d: number
  /** Index of the enclosing HORIZONTAL box in `boxes`, or -1. */
  box: number
}

export interface SyncTable {
  /** Input tag to the name the engine wrote. Empty for files out of the engine's own bundle. */
  inputs: Map<number, string>
  pages: number
  /** Every horizontal box, in file order. */
  boxes: SyncNode[]
  /** Every leaf — glue, kern, math switch, rule, current point, void box — in file order. */
  leaves: SyncNode[]
}

/** TeX scaled points in one PDF point: 65536 × 72.27 / 72. */
const SP_PER_BP = 65781.76

/**
 * How many records one table may hold before the rest is ignored.
 *
 * A bound and not a budget, like every other size in this module: the thesis on
 * this machine is 55 pages and about a hundred and fifty thousand records. It
 * exists so that a build directory holding something that merely looks like a
 * SyncTeX file cannot take the server's memory with it.
 */
const MAX_RECORDS = 4_000_000

interface Scale {
  unit: number
  magnification: number
  xOffset: number
  yOffset: number
}

function preamble(first: number, line: string, inputs: Map<number, string>, scale: Scale): boolean {
  /* `I` — and the preamble's other capitals, all `Name:value`. */
  if (first === 73 && line.startsWith('Input:')) {
    const colon = line.indexOf(':', 6)
    if (colon !== -1) inputs.set(Number(line.slice(6, colon)), line.slice(colon + 1))
    return true
  }
  if (first === 85 && line.startsWith('Unit:')) {
    scale.unit = Number(line.slice(5)) || 1
    return true
  }
  if (first === 77 && line.startsWith('Magnification:')) {
    scale.magnification = Number(line.slice(14)) || 1000
    return true
  }
  if (first === 88 && line.startsWith('X Offset:')) {
    scale.xOffset = Number(line.slice(9)) || 0
    return true
  }
  if (first === 89 && line.startsWith('Y Offset:')) {
    scale.yOffset = Number(line.slice(9)) || 0
    return true
  }
  return false
}

/**
 * Parse the text of a `.synctex` file — already gunzipped — into a table.
 *
 * Total: a line this does not recognise is skipped, never thrown on. The format
 * has grown records over the years (`f` forms, columns after the line number)
 * and a reader that died on the first unfamiliar one would turn "a newer
 * engine" into "navigation is broken" with nothing on screen to say why.
 */
export function parseSynctex(text: string): SyncTable {
  const inputs = new Map<number, string>()
  const boxes: SyncNode[] = []
  const leaves: SyncNode[] = []
  const scale: Scale = { unit: 1, magnification: 1000, xOffset: 0, yOffset: 0 }
  let page = 0
  let pages = 0
  /* The stack of open boxes. A vertical box is pushed as -1 so that `)` and
     `]` stay balanced without a vertical box ever being a leaf's parent. */
  const open: number[] = []
  let records = 0

  const toBp = (value: number, offset: number) => (scale.unit * value * (scale.magnification / 1000) + offset) / SP_PER_BP

  let at = 0
  while (at < text.length && records < MAX_RECORDS) {
    let end = text.indexOf('\n', at)
    if (end === -1) end = text.length
    const first = text.charCodeAt(at)
    const line = text.slice(at, end)
    at = end + 1

    if (first >= 65 && first <= 90 && preamble(first, line, inputs, scale)) continue

    /* `{n` opens a page, `}n` closes it. */
    if (first === 123) {
      page = Number(line.slice(1)) || page + 1
      if (page > pages) pages = page
      open.length = 0
      continue
    }
    if (first === 125) {
      page = 0
      continue
    }
    if (page === 0) continue

    /* `)` and `]` close whatever was opened last. */
    if (first === 41 || first === 93) {
      open.pop()
      continue
    }

    /* Everything else worth reading is `<kind>tag,line[,column]:x,y[:W[,H,D]]`. */
    const kind = line[0]
    if (kind === undefined || !'([hvxkg$r'.includes(kind)) continue
    const node = record(line)
    if (!node) continue
    records += 1

    const made: SyncNode = {
      page,
      tag: node.tag,
      line: node.line,
      x: toBp(node.x, scale.xOffset),
      y: toBp(node.y, scale.yOffset),
      w: (scale.unit * node.w) / SP_PER_BP,
      h: (scale.unit * node.h) / SP_PER_BP,
      d: (scale.unit * node.d) / SP_PER_BP,
      box: nearestBox(open),
    }

    if (kind === '(') {
      boxes.push(made)
      open.push(boxes.length - 1)
    } else if (kind === '[') {
      open.push(-1)
    } else {
      leaves.push(made)
    }
  }

  return { inputs, pages, boxes, leaves }
}

/** The innermost open horizontal box, skipping the vertical ones stacked above it. */
function nearestBox(open: readonly number[]): number {
  for (let i = open.length - 1; i >= 0; i -= 1) if (open[i]! >= 0) return open[i]!
  return -1
}

/** One record's numbers, or null when the line is not shaped like one. */
function record(line: string): { tag: number; line: number; x: number; y: number; w: number; h: number; d: number } | null {
  const parts = line.slice(1).split(':')
  const link = parts[0]?.split(',')
  const point = parts[1]?.split(',')
  if (!link || link.length < 2 || !point || point.length < 2) return null
  const size = parts[2]?.split(',') ?? []
  const tag = Number(link[0])
  const at = Number(link[1])
  const x = Number(point[0])
  const y = Number(point[1])
  if (!Number.isFinite(tag) || !Number.isFinite(at) || !Number.isFinite(x) || !Number.isFinite(y)) return null
  return { tag, line: at, x, y, w: Number(size[0]) || 0, h: Number(size[1]) || 0, d: Number(size[2]) || 0 }
}
