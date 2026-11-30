import { describe, expect, test } from 'bun:test'

import { changesBetween, rewrapped, surroundings, tokens, type Segment, type Where } from '../latex/changes.ts'
import { hunkIds, hunksOf } from '../latex/hunks.ts'

/**
 * What a person is shown of a change. The one thing that must never fail is that
 * it is all there: the olds are the passage as it is and the news the passage as
 * it would read, whatever was decided about what to compare with what.
 */

const was = (list: readonly Segment[]) => list.map((s) => s.old).join('')
const now = (list: readonly Segment[]) => list.map((s) => s.new).join('')
/** What is drawn: the same as it stands, a change as [what leaves, what comes]. */
const drawn = (a: string, b: string, where: Where = {}) => changesBetween(a, b, where).map((s) => (s.same ? s.old : [s.old, s.new]))
const changes = (a: string, b: string, where: Where = {}) => changesBetween(a, b, where).filter((s) => !s.same).map((s) => [s.old, s.new])

/** Both sides whole, and neither a change of nothing nor two of a kind in a row. */
function whole(a: string, b: string, where: Where = {}): readonly Segment[] {
  const list = changesBetween(a, b, where)
  expect(was(list)).toBe(a)
  expect(now(list)).toBe(b)
  list.forEach((s, i) => {
    expect(s.old + s.new).not.toBe('')
    if (!s.same) expect(s.old).not.toBe(s.new)
    if (i) expect(s.same).not.toBe(list[i - 1]!.same)
  })
  return list
}

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const PROSE = ['farms', 'and', 'päivä', 'työ', 'the', 'mills', 'are', 'old', 'x', 'Über', '日本', '12', '3.5', 'it', 'is', 'so']
const MARKUP = ['\\section{', '}', '\\cite{a,b}', '\\ref{fig:one}', '$x+1$', '$$y$$', '\\(z\\)', '\\[w\\]', '% note\n', '\n', '\n\n', '\r\n', ' ', '  ', '\t', '&', '\\\\', '\\\\[2pt]', '\\&', '\\%', '\\verb|a  b|', '\\begin{tabular}{ll}', '\\end{tabular}', '\\begin{verbatim}', '\\end{verbatim}', '\\begin{align}', '\\end{align}', '{', '$', '\\', '😀', '👩‍👩‍👧', 'e\u0301', '\ud800', '[', ']', '.', ',', '~', '\\item ']
const some = (next: () => number, from: readonly string[]) => from[Math.floor(next() * from.length)]!
const text = (next: () => number, n: number, markup = 0.5) => Array.from({ length: n }, () => (next() < markup ? some(next, MARKUP) : `${some(next, PROSE)} `)).join('')
/** The text with some of it taken out, put in and put elsewhere. */
const edited = (next: () => number, s: string, markup = 0.5) => {
  let out = s
  for (let n = 1 + Math.floor(next() * 5); n > 0; n--) {
    const at = Math.floor(next() * (out.length + 1))
    const to = Math.min(out.length, at + (next() < 0.6 ? Math.floor(next() * 15) : 0))
    out = out.slice(0, at) + (next() < 0.7 ? text(next, Math.floor(next() * 4), markup) : '') + out.slice(to)
  }
  return out
}

describe('both sides are whole', () => {
  test('whatever the two texts are, and whatever they begin in', () => {
    const next = rng(1)
    const wheres: Where[] = [{}, { verbatim: true }, { comment: true }, { math: true }]
    for (let i = 0; i < 1500; i++) {
      const a = text(next, Math.floor(next() * 40))
      whole(a, next() < 0.15 ? text(next, 20) : edited(next, a), wheres[i % 4])
    }
  })
  test('tables, cut anywhere', () => {
    const next = rng(2)
    const cell = () => some(next, ['1', '2', '3', 'a b', '$x$', '\\textbf{4}', 'c \\& d', '\\makecell{e \\\\ f}', ''])
    const table = (r: number, c: number) => `\\begin{tabular}{l}\n${Array.from({ length: r }, () => Array.from({ length: c }, cell).join(' & ')).join(' \\\\\n')} \\\\\n\\end{tabular}`
    for (let i = 0; i < 600; i++) {
      const a = table(1 + Math.floor(next() * 4), 1 + Math.floor(next() * 4))
      const b = next() < 0.5 ? edited(next, a) : table(1 + Math.floor(next() * 4), 1 + Math.floor(next() * 4))
      whole(`Before. ${a} After.`, `Before. ${b} After.`)
      const cut = Math.floor(next() * a.length)
      whole(a.slice(cut), b.slice(Math.min(cut, b.length)))
    }
  })
  test('empty on either side', () => {
    whole('', 'new')
    whole('old', '')
    expect(changesBetween('', '')).toEqual([])
    expect(changesBetween('same', 'same')).toEqual([{ same: true, old: 'same', new: 'same' }])
  })
  test('the units are the text, in order', () => {
    const next = rng(3)
    for (let i = 0; i < 800; i++) {
      const a = text(next, 30)
      expect(tokens(a, [{}, { verbatim: true }, { comment: true }, { math: true }][i % 4]).map((t) => t.text).join('')).toBe(a)
    }
  })
})

describe('what only adds removes nothing', () => {
  const words = (next: () => number, n: number) => Array.from({ length: n }, () => some(next, PROSE))
  test('words put in anywhere: no word is drawn as leaving; and taken out, none as coming', () => {
    const next = rng(4)
    for (let i = 0; i < 600; i++) {
      const a = words(next, 3 + Math.floor(next() * 30))
      const b = a.flatMap((w) => (next() < 0.2 ? [...words(next, 1 + Math.floor(next() * 4)), w] : [w]))
      for (const [old, put] of changes(a.join(' '), b.join(' '))) {
        expect(old!.trim()).toBe('')
        expect(put).not.toBe('')
      }
      for (const [gone, come] of changes(b.join(' '), a.join(' '))) {
        expect(come!.trim()).toBe('')
        expect(gone).not.toBe('')
      }
    }
  })
  test('however long the passage is', () => {
    const next = rng(5)
    /* With nothing that ends a sentence: one stretch, and too long to compare every word with every other. */
    const a = words(next, 6000).map((w) => (w === '3.5' ? 'x' : w))
    const b = [...a.slice(0, 5), 'PUT', ...a.slice(5, 3000), 'IN', ...a.slice(3000, 5990), 'HERE', ...a.slice(5990)]
    const started = performance.now()
    expect(changes(a.join(' '), b.join(' ')).map(([, put]) => put!.trim())).toEqual(['PUT', 'IN', 'HERE'])
    expect(changes(b.join(' '), a.join(' ')).map(([gone]) => gone!.trim())).toEqual(['PUT', 'IN', 'HERE'])
    expect(performance.now() - started).toBeLessThan(2000)
  })
  test('a whole sentence, a paragraph, a row, an item', () => {
    for (const [a, b, put] of [
      ['One. Three.', 'One. Two. Three.', 'Two. '],
      ['One.\n\nThree.', 'One.\n\nTwo.\n\nThree.', 'Two.\n\n'],
      ['\\item a\n\\item c\n', '\\item a\n\\item b\n\\item c\n', 'b\n\\item '],
    ] as const) {
      const list = changes(a, b)
      expect(list.map(([gone]) => gone)).toEqual([''])
      expect(list[0]![1]).toBe(put)
    }
  })
})

describe('in the units a person reads', () => {
  test('a changed word is a changed word, in any alphabet', () => {
    expect(drawn('to the market', 'to the farm')).toEqual(['to the ', ['market', 'farm']])
    expect(drawn('Se päivä oli.', 'Se päivät oli.')).toEqual(['Se ', ['päivä', 'päivät'], ' oli.'])
    expect(drawn('cafe\u0301 here', 'cafe here')).toEqual([['cafe\u0301', 'cafe'], ' here'])
    expect(drawn('about 0.51 of it', 'about 0.62 of it')).toEqual(['about ', ['0.51', '0.62'], ' of it'])
  })
  test('two changes are two, and the words between stay plain', () => {
    expect(changes('Little piggy went to the market', 'Little red piggy went to the farm')).toEqual([['', 'red '], ['market', 'farm']])
  })
  test('a sentence said another way is one change, not every second word', () => {
    expect(changes('The quick brown fox jumps over it', 'A slow red fox leaps over it')).toEqual([['The quick brown fox jumps', 'A slow red fox leaps']])
  })
  test('things put in on both sides of a space are not read as one, with the space leaving', () => {
    expect(changes('x y', 'x, (y')).toEqual([['', ','], ['', '(']])
    expect(changes('x, (y', 'x y')).toEqual([[',', ''], ['(', '']])
  })
  test('never more words between two changes are taken in than were changed', () => {
    expect(changes('a farms b c d mills e', 'a fields b c d wheels e')).toEqual([['farms', 'fields'], ['mills', 'wheels']])
  })
  test('a command, a citation with its keys, a reference, a formula, verb: whole, old and new', () => {
    expect(changes('see \\cite{a,b} here', 'see \\cite{a,c} here')).toEqual([['\\cite{a,b}', '\\cite{a,c}']])
    expect(changes('see \\autocite[p.~3]{a} here', 'see \\autocite[p.~4]{a} here')).toEqual([['\\autocite[p.~3]{a}', '\\autocite[p.~4]{a}']])
    expect(changes('in \\ref{fig:a-one}.', 'in \\ref{fig:a-two}.')).toEqual([['\\ref{fig:a-one}', '\\ref{fig:a-two}']])
    expect(changes('is $x + 1$ now', 'is $x + 2$ now')).toEqual([['$x + 1$', '$x + 2$']])
    expect(changes('is \\[ x + 1 \\] now', 'is \\[ x + 2 \\] now')).toEqual([['\\[ x + 1 \\]', '\\[ x + 2 \\]']])
    expect(changes('\\begin{align}\nx &= 1 \\\\\ny &= 2\n\\end{align} end', '\\begin{align}\nx &= 1 \\\\\ny &= 3\n\\end{align} end')).toEqual([['\\begin{align}\nx &= 1 \\\\\ny &= 2\n\\end{align}', '\\begin{align}\nx &= 1 \\\\\ny &= 3\n\\end{align}']])
    expect(changes('\\emph{one} two', '\\textbf{one} two')).toEqual([['\\emph', '\\textbf']])
    expect(changes('\\verb|a  b| c', '\\verb|a b| c')).toEqual([['\\verb|a  b|', '\\verb|a b|']])
  })
  test('a dollar that is none, and one that is not closed in its paragraph, start no formula', () => {
    expect(changes('costs \\$5 and more and \\$6.', 'costs \\$5 and much more and \\$6.')).toEqual([['', 'much ']])
    expect(changes('a $ b\n\nc d', 'a $ b\n\nc e')).toEqual([['d', 'e']])
  })
  test('a passage that begins inside a formula: that formula whole, and the prose after it is prose', () => {
    expect(changes('+ 1$ and the rest is $y$ here', '+ 2$ and the rest is $y$ there', { math: true })).toEqual([['+ 1$', '+ 2$'], ['here', 'there']])
  })
})

describe('where the lines are broken', () => {
  test('is no change, and is said', () => {
    expect(changes('one two\nthree four', 'one\ntwo three\n  four')).toEqual([])
    expect(rewrapped(changesBetween('one two\nthree', 'one\ntwo three'))).toBe('only')
    expect(rewrapped(changesBetween('one two\nthree four', 'one\ntwo three fjord'))).toBe('also')
    expect(rewrapped(changesBetween('one two', 'one three'))).toBeNull()
    expect(changes('one\r\ntwo', 'one two')).toEqual([])
    expect(changes('$a +\n b$ c', '$a + b$ c')).toEqual([])
  })
  test('is one where it means something: a paragraph, the end of a comment, verbatim', () => {
    expect(changes('One. Two.', 'One.\n\nTwo.')).toEqual([[' ', '\n\n']])
    expect(changes('One.\n\nTwo.', 'One.\nTwo.')).toEqual([['\n\n', '\n']])
    expect(changes('One.\n  \n\nTwo.', 'One.\n\nTwo.')).toEqual([])
    expect(changes('a % note\nb c', 'a % note b c')).toEqual([['\n', ' ']])
    expect(changes('note\nb c', 'note b c', { comment: true })).toEqual([['\n', ' ']])
    expect(changes('a \\% b\nc', 'a \\% b c')).toEqual([])
    const verb = (s: string) => `\\begin{verbatim}\n${s}\n\\end{verbatim}\nand after`
    expect(changes(verb('a  b'), verb('a b'))).toEqual([['  ', ' ']])
    expect(changes(verb('a b'), verb('a\nb'))).toEqual([[' ', '\n']])
    expect(changes('a b\n\\end{lstlisting} x\ny', 'a\nb\n\\end{lstlisting} x y', { verbatim: true })).toEqual([[' ', '\n']])
  })
  test('space that is not a line break is one', () => {
    expect(changes('a  b', 'a b')).toEqual([['  ', ' ']])
    expect(changes('foo bar', 'foobar')).toEqual([['foo bar', 'foobar']])
  })
})

describe('tables', () => {
  const table = (...rows: string[]) => `\\begin{tabular}{lrr}\n${rows.join('\n')}\n\\end{tabular}`
  test('cell for cell while they agree: a number is never found in another column', () => {
    expect(changes(table('a & 1 & 2 \\\\', 'b & 3 & 4 \\\\'), table('a & 2 & 3 \\\\', 'b & 3 & 5 \\\\'))).toEqual([['1', '2'], ['2', '3'], ['4', '5']])
    expect(changes(table('a & 1 & 2 & 3 & 4 \\\\'), table('a & 2 & 3 & 4 & 5 \\\\'))).toEqual([['1', '2'], ['2', '3'], ['3', '4'], ['4', '5']])
  })
  test('a row put in or taken out is that row, and one changed beside it is its cells', () => {
    const [gone, come] = changes(table('a & 1 & 2 \\\\', 'c & 5 & 6 \\\\'), table('a & 1 & 2 \\\\', 'b & 3 & 4 \\\\', 'c & 5 & 6 \\\\'))[0]!
    expect(gone).toBe('')
    expect(come!.trim()).toBe('b & 3 & 4 \\\\')
    expect(changes(table('a & 1 \\\\', 'b & 2 \\\\', 'c & 3 \\\\'), table('a & 1 \\\\', 'b & 9 \\\\', 'c & 3 \\\\', 'd & 4 \\\\')).map(([a, b]) => [a!.trim(), b!.trim()])).toEqual([['2', '9'], ['', 'd & 4 \\\\']])
  })
  test('a column added is whole rows, old and new', () => {
    const list = changes(table('a & 1 \\\\', 'b & 2 \\\\'), table('a & x & 1 \\\\', 'b & y & 2 \\\\'))
    expect(list).toHaveLength(1)
    expect(list[0]!.map((s) => s.trim())).toEqual([expect.stringContaining('a & 1 \\\\\nb & 2'), expect.stringContaining('a & x & 1 \\\\\nb & y & 2')])
  })
  test('a piece of one, quoted without its beginning', () => {
    expect(changes('Cows & 12 & 13 \\\\\nSheep & 30 & 31 \\\\', 'Cows & 13 & 12 \\\\\nGoats & 30 & 31 \\\\')).toEqual([['12', '13'], ['13', '12'], ['Sheep', 'Goats']])
  })
  test('what is inside braces, escaped or a comment divides nothing', () => {
    expect(changes('a & \\makecell{b \\\\ c} & d \\\\', 'a & \\makecell{b \\\\ e} & d \\\\')).toEqual([['c', 'e']])
    expect(changes('R\\&D is old', 'R\\&D is new')).toEqual([['old', 'new']])
  })
})

describe('what a place is in', () => {
  const at = (marked: string): Where => {
    const i = marked.indexOf('@')
    return surroundings(marked.replace('@', ''))(i)
  }
  test('verbatim and its kind, a comment, a formula, or none', () => {
    expect(at('a @b')).toEqual({})
    expect(at('\\begin{verbatim}\nx $ % @y\n\\end{verbatim}')).toEqual({ verbatim: true })
    expect(at('\\begin{verbatim}x\\end{verbatim} @y')).toEqual({})
    expect(at('\\begin{minted}{c}\n@y')).toEqual({ verbatim: true })
    expect(at('a % b @c')).toEqual({ comment: true })
    expect(at('a \\% b @c')).toEqual({})
    expect(at('a % b\n@c')).toEqual({})
    expect(at('a $x + @y$')).toEqual({ math: true })
    expect(at('a $x$ @y')).toEqual({})
    expect(at('a \\$5 @y')).toEqual({})
    expect(at('a $$x + @y$$')).toEqual({ math: true })
    expect(at('a \\(x + @y\\)')).toEqual({ math: true })
    expect(at('a \\[x\\] @y')).toEqual({})
    expect(at('a $x\n\n@y')).toEqual({})
    expect(at('a % $x\n@y')).toEqual({})
  })
})

describe('too much to compare', () => {
  test('is coarser and still whole, in little time', () => {
    const next = rng(6)
    const a = text(next, 9000, 0.1)
    const b = text(next, 9000, 0.1)
    const started = performance.now()
    whole(a, b)
    expect(performance.now() - started).toBeLessThan(4000)
  })
  test('a long passage with a few sentences changed shows those', () => {
    const sentence = (n: number) => `Sentence number ${n} says that the thing ${n} is as it is.`
    const a = Array.from({ length: 800 }, (_, n) => sentence(n))
    const b = a.map((s, n) => (n === 3 || n === 777 ? s.replace('as it is', 'as it was') : s)).filter((_, n) => n !== 400)
    const list = whole(a.join(' '), b.join(' ')).filter((s) => !s.same).map((s) => [s.old.trim(), s.new.trim()])
    expect(list[0]).toEqual(['is', 'was'])
    expect(list.at(-1)).toEqual(['is', 'was'])
    expect(list.slice(1, -1).map(([, put]) => put).join('')).toBe('')
  })
  test('the answer to one question is not given to another that looks like it', () => {
    expect(changes('a b', 'a\nb')).toEqual([])
    expect(changes('a b', 'a\nb', { verbatim: true })).toEqual([[' ', '\n']])
    whole('ab c', 'd')
    whole('ab', ' cd')
    whole('a', 'b cd')
  })
  test('the same question again costs nothing', () => {
    const a = 'word '.repeat(900)
    expect(changesBetween(a, `${a}x`)).toBe(changesBetween(a, `${a}x`))
  })
})

/* Reasons and first-seen times are kept under these ids (`review.json`), for changes that are waiting now. */
test('the ids of changes found in a file are the ones they had', () => {
  const base = 'The päivä is long.\n\nAnother line, here, for ages.\n'
  const hunks = hunksOf(base, 'The päivät is long.\n\nAnother line here, for ages.\n')
  expect(hunks.map((h) => [h.oldText, h.newText])).toEqual([['', 't'], [',', '']])
  expect(hunkIds('main.tex', base, hunks)).toEqual(['d-092a7b00a256', 'd-1c7e4cb3ebf4'])
})
