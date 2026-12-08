import { describe, expect, test } from 'bun:test'

import { piecesOf } from '../latex/whole.ts'

/**
 * `piecesOf`: a whole file as suggested, cut into the places that differ (#90). Every place quotes
 * the file exactly once, no two overlap, and putting each place's replacement in for its quote makes
 * exactly the suggested text: so nothing outside them is touched, and nothing leaves unseen.
 */

/** Each place found in the file as it is (once), and all put in together, as accepting each does. */
const applied = (source: string, pieces: { find: string; replace: string }[]): string => {
  let out = ''
  let upto = 0
  for (const p of pieces) {
    expect(source.split(p.find).length - 1).toBe(1)
    const at = source.indexOf(p.find)
    expect(at).toBeGreaterThanOrEqual(upto)
    out += source.slice(upto, at) + p.replace
    upto = at + p.find.length
  }
  return out + source.slice(upto)
}

const PAPER = ['\\section{One}', 'Same line.', 'A line to change.', 'Same line.', '', '\\begin{itemize}', '  \\item a', '  \\item b', '\\end{itemize}', 'Same line.', 'End.', ''].join('\n')

describe('piecesOf', () => {
  test('the same text is no place', () => {
    expect(piecesOf(PAPER, PAPER)).toEqual([])
  })

  test('one changed line is one place of that line, unique as it is', () => {
    const text = PAPER.replace('A line to change.', 'A line, changed.')
    expect(piecesOf(PAPER, text)).toEqual([{ find: 'A line to change.\n', replace: 'A line, changed.\n' }])
  })

  test('a line that repeats is quoted with its neighbours until it is unique', () => {
    const text = PAPER.replace('A line to change.\nSame line.', 'A line to change.\nSame line, now different.')
    const pieces = piecesOf(PAPER, text)
    expect(pieces).toHaveLength(1)
    expect(pieces[0]!.find).toContain('Same line.')
    expect(applied(PAPER, pieces)).toBe(text)
  })

  test('a deleted \\item and an insertion are places of their own, and each quotes what it removes', () => {
    const text = PAPER.replace('  \\item b\n', '').replace('End.\n', 'End.\nA new last line.\n')
    const pieces = piecesOf(PAPER, text)
    expect(pieces).toHaveLength(2)
    expect(pieces[0]!.find).toContain('\\item b')
    expect(pieces[0]!.replace).not.toContain('\\item b')
    expect(applied(PAPER, pieces)).toBe(text)
  })

  test('places whose quotes would touch are one place', () => {
    const text = PAPER.replace('A line to change.', 'X').replace('\\section{One}', '\\section{Two}')
    const pieces = piecesOf(PAPER, text)
    expect(applied(PAPER, pieces)).toBe(text)
  })

  test('any edit of random lines: the places put in make exactly the suggested text', () => {
    let seed = 7
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
    const words = ['a', 'b', 'same', '\\item x', '}', '{', '', 'Same line.']
    for (let round = 0; round < 300; round++) {
      const old = Array.from({ length: 1 + Math.floor(random() * 12) }, () => words[Math.floor(random() * words.length)]!)
      const next = old.flatMap((line) => {
        const r = random()
        if (r < 0.15) return []
        if (r < 0.3) return [line, words[Math.floor(random() * words.length)]!]
        if (r < 0.45) return [`${line} changed`]
        return [line]
      })
      const source = `${old.join('\n')}\n`
      const text = `${next.join('\n')}${random() < 0.5 ? '\n' : ''}`
      const pieces = piecesOf(source, text)
      expect(applied(source, pieces), JSON.stringify({ source, text })).toBe(text)
    }
  })
})
