import { describe, expect, test } from 'bun:test'

import type { Proposal } from '../latex/propose.ts'
import { cardsOf, countsOf, countsSaid, declinedWith, filtered, heldBackSaid, lineIn, movedIn, nextRow, outOfDateSaid, rowOf, rowsOf, sizeSaid, textOf } from '../src/change-list.ts'
import { piecesOf, segmentsOf, type Piece } from '../src/editor/drawn.ts'
import { footerItems, type FooterState } from '../src/footer.ts'
import { headerOf, type HeaderState } from '../src/header.ts'
import { stopsOf } from '../src/suggestions.ts'

/** What the list of every change is made of (2.26.0, #90): what is listed, in what order, what goes together, and in which words. */

let n = 0
const change = (over: Partial<Proposal> = {}): Proposal => {
  n += 1
  return { id: `p${n}`, file: 'main.tex', from: n * 100, to: n * 100 + 4, text: 'new', was_text: 'old', was: 'h', why: `Why ${n}`, by: 'agent', at: n, asked: { find: 'old', replace: 'new' }, ...over }
}
/** Numbers that are the same every run. */
function random(seed: number) {
  let s = seed
  return (most: number) => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * most)
  }
}

describe('what is listed', () => {
  test('every change once, whatever it is, and those that go together in one card', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const r = random(seed)
      const files = ['main.tex', 'b.tex', 'gone.tex']
      const list: Proposal[] = []
      for (let i = 0; i < 1 + r(14); i++) {
        const kind = (['staged', undefined, 'disk', 'new', 'deleted'] as const)[r(5)]
        list.push(change({
          file: files[r(3)]!,
          from: r(4) * 10,
          at: r(5),
          ...(kind ? { kind } : {}),
          ...(r(3) === 0 ? { group: `g${r(3)}` } : {}),
          ...(r(3) === 0 ? { alt: `alt-${r(3)}` } : {}),
          ...(r(4) === 0 ? { held: (['changed', 'ambiguous', 'gone'] as const)[r(3)]! } : {}),
        }))
      }
      const cards = cardsOf(list, ['main.tex', 'b.tex'])
      const rows = rowsOf(cards)
      expect(rows.map((p) => p.id).sort()).toEqual(list.map((p) => p.id).sort())
      const cardOf = (p: Proposal) => cards.findIndex((card) => rowsOf([card]).includes(p))
      for (const a of list) {
        for (const b of list) {
          if ((a.group && a.group === b.group) || (a.alt && a.alt === b.alt)) expect(cardOf(a)).toBe(cardOf(b))
        }
        /* And nothing is tied that the server does not tie. */
        for (const card of cards) {
          if (card.changes.length < 2) continue
          for (const one of card.changes) expect(one.members.some((m) => m.alt !== undefined)).toBe(true)
        }
        /* What Decline would take with it is in the same card, so it has been drawn. */
        for (const p of declinedWith(list, a)) expect(cardOf(p)).toBe(cardOf(a))
      }
      expect(new Set(cards.map((card) => card.key)).size).toBe(cards.length)
      for (const card of cards) for (const one of card.changes) expect(new Set(one.members.map((m) => m.group ?? m.id)).size).toBe(1)
      const counts = countsOf(cards)
      expect(counts.places).toBe(list.length)
      expect(counts.by.staged + counts.by.disk + counts.by.stale).toBe(counts.changes)
      for (const f of ['staged', 'disk', 'stale'] as const) {
        const left = filtered(cards, f)
        /* A card is shown whole. */
        for (const card of left) expect(cards).toContain(card)
        expect(left.length > 0).toBe(counts.by[f] > 0)
      }
      /* The same list in another order is the same cards. */
      expect(cardsOf([...list].reverse(), ['main.tex', 'b.tex']).map((card) => rowsOf([card]).map((p) => p.id))).toEqual(cards.map((card) => rowsOf([card]).map((p) => p.id)))
    }
  })

  test('in the order it is read: the files as they are shown, the place in each, and what has no place after', () => {
    const a = change({ from: 50 })
    const b = change({ from: 10 })
    const c = change({ file: 'b.tex', from: 1 })
    const gone = change({ from: 0, held: 'gone' })
    const left = change({ file: 'left.tex', from: 0, kind: 'deleted' })
    expect(rowsOf(cardsOf([left, gone, a, c, b], ['main.tex', 'b.tex'])).map((p) => p.id)).toEqual([b, a, gone, c, left].map((p) => p.id))
  })

  test('what the walk leaves out is listed too', () => {
    const list = [change(), change({ held: 'gone' }), change({ kind: 'deleted', file: 'x.tex' }), change({ alt: 'v', from: 900 }), change({ alt: 'v', from: 900 })]
    expect(stopsOf(list.filter((p) => p.held !== 'gone' && p.kind !== 'deleted'), ['main.tex'])).toHaveLength(2)
    expect(rowsOf(cardsOf(list, ['main.tex']))).toHaveLength(5)
  })

  test('a group in three places and a version of one of them are one card of two changes', () => {
    const g = [change({ group: 'g', from: 1 }), change({ group: 'g', from: 2, alt: 'v' }), change({ group: 'g', from: 3 })]
    const other = change({ from: 2, alt: 'v' })
    const cards = cardsOf([other, ...g], ['main.tex'])
    expect(cards).toHaveLength(1)
    expect(cards[0]!.changes.map((one) => one.members.length).sort()).toEqual([1, 3])
    expect(countsSaid(countsOf(cards))).toBe('2 changes in 4 places')
    /* Declining either declines both; as the door answers it. */
    expect(declinedWith([other, ...g], other).map((p) => p.id).sort()).toEqual([other, ...g].map((p) => p.id).sort())
    expect(declinedWith([other, ...g], g[0]!).map((p) => p.id)).toEqual(g.map((p) => p.id))
  })

  test('a filter never parts versions: a card with one of a kind is there whole', () => {
    const cards = cardsOf([change({ alt: 'v', from: 5 }), change({ alt: 'v', from: 5, kind: 'disk' }), change({ from: 90 })], ['main.tex'])
    expect(countsOf(cards).by).toEqual({ staged: 2, disk: 1, stale: 0 })
    expect(filtered(cards, 'disk').map((card) => card.changes.length)).toEqual([2])
    expect(filtered(cards, 'staged')).toHaveLength(2)
    expect(filtered(cards, 'stale')).toEqual([])
    expect(filtered(cards, null)).toEqual(cards)
  })

  test('what is in the file comes before what was suggested for it', () => {
    const s = change({ alt: 'v', at: 1 })
    const d = change({ alt: 'v', at: 9, kind: 'disk' })
    expect(cardsOf([s, d], ['main.tex'])[0]!.changes.map((one) => one.members[0]!.id)).toEqual([d.id, s.id])
  })

  test('counts in words', () => {
    expect(countsSaid(countsOf(cardsOf([change()], ['main.tex'])))).toBe('1 change')
    expect(countsSaid(countsOf(cardsOf([change({ group: 'k' }), change({ group: 'k' })], ['main.tex'])))).toBe('1 change in 2 places')
    expect(countsSaid(countsOf(cardsOf([change(), change()], ['main.tex'])))).toBe('2 changes')
  })
})

describe('in words', () => {
  test('why one is out of date, each way there is, and why a group with one is held back', () => {
    expect(outOfDateSaid(change())).toBeNull()
    expect(outOfDateSaid(change({ held: 'changed' }))).toContain('was changed since')
    expect(outOfDateSaid(change({ held: 'ambiguous' }))).toContain('more than once')
    expect(outOfDateSaid(change({ held: 'gone' }))).toContain('not in the file any more')
    expect(outOfDateSaid(change({ held: 'gone', asked: undefined }))).toContain('without the passage')
    const [card] = cardsOf([change({ group: 'h' }), change({ group: 'h', held: 'changed' }), change({ group: 'h' })], ['main.tex'])
    expect(heldBackSaid(card!.changes[0]!)).toContain('None of its 3 places')
    expect(card!.changes[0]!.kind).toBe('stale')
    expect(heldBackSaid(cardsOf([change()], ['main.tex'])[0]!.changes[0]!)).toBeNull()
  })

  const size = (before: string, after: string) => sizeSaid(piecesOf('staged', segmentsOf('staged', before, after, {})))
  test('how much leaves and comes', () => {
    expect(size('one two three', 'one 2 three')).toBe('Removed 1 word, added 1')
    expect(size('one two three', 'one three')).toBe('Removes only: 1 word')
    expect(size('one three', 'one two and three')).toBe('Adds only: 2 words')
    expect(size('päivä on', 'yö on')).toBe('Removed 1 word, added 1')
    expect(size('one,two', 'one;two')).toBe('Only signs or spaces change')
    expect(size('one two', 'one\ntwo')).toBe('Only where the lines are broken changes')
    expect(size('a', 'a')).not.toContain('Removed')
  })

  test('a run that leaves one place and comes in another has moved, and nothing shorter or in one place', () => {
    const run = 'This sentence stands in another place from now on.'
    const gone: Piece[] = [{ how: 'gone', text: run, held: true, beside: false }]
    const come: Piece[] = [{ how: 'come', text: `\n${run}`, held: false, beside: false }]
    expect([...movedIn([gone, come])]).toEqual([[0, 'from'], [1, 'to']])
    expect(movedIn([[...gone, ...come]]).size).toBe(0)
    expect(movedIn([[...gone, ...come], []]).size).toBe(0)
    expect(movedIn([[{ ...gone[0]!, text: run.slice(0, 39) }], [{ ...come[0]!, text: run.slice(0, 39) }]]).size).toBe(0)
    expect([...movedIn([[{ ...gone[0]!, text: run.slice(0, 40) }], [{ ...come[0]!, text: run.slice(0, 40) }]])]).toEqual([[0, 'from'], [1, 'to']])
    expect(movedIn([[{ ...gone[0]!, text: ' '.repeat(60) }], [{ ...come[0]!, text: ' '.repeat(60) }]]).size).toBe(0)
    /* Far too much to look through is not looked through. */
    const started = performance.now()
    movedIn([[{ ...gone[0]!, text: 'ab '.repeat(90_000) }], come])
    expect(performance.now() - started).toBeLessThan(200)
  })

  test('the next row, when one goes', () => {
    expect(nextRow(['a', 'b', 'c'], ['a', 'c'], 'b')).toBe('c')
    expect(nextRow(['a', 'b', 'c'], ['a', 'b'], 'c')).toBe('b')
    expect(nextRow(['a', 'b', 'c'], ['c'], 'a')).toBe('c')
    expect(nextRow(['a', 'b'], ['x', 'b'], 'a')).toBe('b')
    expect(nextRow(['a'], ['x', 'y'], 'a')).toBe('x')
    expect(nextRow(['a'], [], 'a')).toBeNull()
    expect(nextRow(['a', 'b'], ['a', 'b'], 'b')).toBe('b')
  })
})

describe('what a row draws', () => {
  const source = 'One line here.\nTwo päivä lines 𝒳 here.\nThree lines here.\nFour.\n'
  const at = (text: string, find: string, replace: string, over: Partial<Proposal> = {}) => {
    const from = Buffer.from(text.slice(0, text.indexOf(find))).length
    return change({ from, to: from + Buffer.from(find).length, was_text: find, text: replace, asked: { find, replace }, ...over })
  }

  test('both sides whole, where it stands, with its line and the text round it', () => {
    const row = rowOf(at(source, 'päivä lines', 'yö lines'), textOf(source, '\n'))
    expect([row.here, row.other, row.line]).toEqual(['päivä lines', 'yö lines', 2])
    expect(row.lead).toBe('One line here.\nTwo ')
    expect(row.tail).toBe(' 𝒳 here.\nThree lines here.')
  })

  test('from what was kept with it where the text on the screen is another', () => {
    const p = at(source, 'päivä lines', 'yö lines')
    for (const text of [null, textOf(source.replace('One', 'Once upon a time one'), '\n')]) {
      const row = rowOf(p, text)
      expect([row.here, row.other, row.line, row.lead, row.tail]).toEqual(['päivä lines', 'yö lines', null, '', ''])
    }
  })

  test('out of date: what it quoted and what it would have said, and the line it is nearest', () => {
    for (const held of ['changed', 'ambiguous'] as const) {
      const row = rowOf(at(source, 'Three lines', 'Some lines', { held, was_text: 'Three li' }), textOf(source, '\n'))
      expect([row.here, row.other, row.line]).toEqual(['Three lines', 'Some lines', 3])
    }
    expect(rowOf(at(source, 'Three lines', 'Some lines', { held: 'gone', from: 0, to: 0, was_text: '' }), textOf(source, '\n'))).toMatchObject({ here: 'Three lines', other: 'Some lines', line: null })
    expect(rowOf(change({ asked: undefined, held: 'gone' }), null)).toMatchObject({ here: 'old', other: 'new' })
  })

  test('a change in the file: what was is against what is, and what was deleted is there to read', () => {
    const p = at(source, 'lines here', '', { kind: 'disk', text: 'words there', asked: undefined })
    const row = rowOf({ ...p, was_text: 'lines here' }, textOf(source.replace('Three lines here', 'x'), '\n'))
    expect([row.side, row.other]).toEqual(['disk', 'words there'])
    const pieces = piecesOf('disk', segmentsOf('disk', '', 'a deleted one', {}))
    expect(pieces).toEqual([{ how: 'gone', text: 'a deleted one', held: false, beside: false }])
  })

  test('both sides of every row are whole, byte for byte, whatever is in them', () => {
    const r = random(7)
    const alphabet = ['a', 'päivä ', '\\emph{', '}', '\n', '\r\n', '\n\n', ' & ', '\\\\', '$x$', '%', '<b>', '𝒳', '\ud800', '‮', '"']
    const some = () => Array.from({ length: r(30) }, () => alphabet[r(alphabet.length)]!).join('')
    for (let i = 0; i < 600; i++) {
      const before = some()
      const after = some()
      for (const side of ['staged', 'disk'] as const) {
        const pieces = piecesOf(side, segmentsOf(side, before, after, {}))
        const [old, now] = side === 'staged' ? [before, after] : [after, before]
        const held = pieces.filter((one) => one.held).map((one) => one.text).join('')
        expect(held).toBe(before)
        expect(pieces.filter((one) => one.how !== 'come' && one.how !== 'same').map((one) => one.text).join('').length).toBeLessThanOrEqual(old.length)
        expect(pieces.filter((one) => one.how !== 'gone' && one.how !== 'same').map((one) => one.text).join('').length).toBeLessThanOrEqual(now.length)
      }
    }
  })

  test('of what is the same but for its lines, the side the file holds is the one drawn over it', () => {
    /* Other lengths on either side: a mark after it stands where it says only if the right one is counted. */
    for (const [a, b] of [['one   \n  two three', 'one two 3'], ['one two three', 'one\n\t two 3'], ['x\r\ny z', 'x y q']] as const) {
      for (const side of ['staged', 'disk'] as const) {
        const pieces = piecesOf(side, segmentsOf(side, a, b, {}))
        expect(pieces.filter((one) => one.held).map((one) => one.text).join('')).toBe(a)
        expect(pieces.some((one) => one.how === 'same')).toBe(true)
        expect(pieces.filter((one) => one.how === (side === 'staged' ? 'gone' : 'come')).map((one) => one.text)).toEqual([a.split(/\s+/).at(-1)!])
      }
    }
    const r = random(11)
    const few = ['one', 'two', ' ', '\n', '  \n\t', '\n\n', '%', '\r\n']
    let differed = 0
    for (let i = 0; i < 800; i++) {
      const some = () => Array.from({ length: 2 + r(9) }, () => few[r(few.length)]!).join('')
      const [a, b] = [some(), some()]
      for (const side of ['staged', 'disk'] as const) {
        const segments = segmentsOf(side, a, b, {})
        if (segments.some((one) => one.same && one.old !== one.new)) differed += 1
        expect(piecesOf(side, segments).filter((one) => one.held).map((one) => one.text).join('')).toBe(a)
      }
    }
    expect(differed).toBeGreaterThan(100)
  })

  test('the text round it never runs away, and never cuts a character in half', () => {
    const long = `${'𝒳'.repeat(400)} middle ${'𝒳'.repeat(400)}`
    const row = rowOf(at(long, ' middle ', ' new '), textOf(long, '\n'))
    expect(row.lead.length).toBeLessThan(150)
    expect(row.tail.length).toBeLessThan(150)
    expect(row.lead + row.tail).toBe((row.lead + row.tail).toWellFormed())
    expect(row.lead.startsWith('…')).toBe(true)
    expect(row.tail.endsWith('…')).toBe(true)
  })

  test('lines, found by halving, are the lines', () => {
    const text = textOf(source, '\n')
    for (let i = 0; i <= source.length; i++) expect(lineIn(text.lines, i)).toBe(source.slice(0, i).split('\n').length)
  })

  test('a new file is all of it new; with no text yet there is none to show', () => {
    expect(rowOf(change({ kind: 'new', asked: undefined, text: '', was_text: '' }), textOf('A.\n', '\n'))).toMatchObject({ here: 'A.\n', other: '', side: 'disk' })
    expect(rowOf(change({ kind: 'new', asked: undefined, text: '', was_text: '' }), null).here).toBe('')
  })
})

describe('the way to it', () => {
  const footer = { file: 'main.tex', main: null, saved: 'clean', failure: null, engine: null, compiling: false, ran: null, warnings: 0, pages: null, stale: false, unconfined: null, section: null, page: null, suggest: { stops: 2, position: '1 of 2', noMore: false }, baseline: null, readOnly: false } as FooterState
  const item = (state: FooterState) => footerItems(state).find((one) => one.id === 'changes')

  test('from the footer that counts them, beside the count; also when nothing is walked; and not while it is open', () => {
    expect(item({ ...footer, changes: 3 })).toMatchObject({ kind: 'run', label: 'All changes', actsOn: 'suggestion' })
    expect(item({ ...footer, suggest: { stops: 0, position: null, noMore: false }, changes: 1 })).toMatchObject({ kind: 'run' })
    expect(item({ ...footer, changes: 0 })).toBeUndefined()
    expect(item({ ...footer, changes: null })).toBeUndefined()
  })

  test('from the pane switch, in the order Source, Changes, PDF, with the count where no footer has it', () => {
    const header = { tab: 'source', proposals: 2, changes: 5, tabs: [], file: 'main.tex', listed: ['main.tex'], jumps: [], auto: false, log: null, chapter: null, eachOffered: false, chaptersBusy: false, engine: null, compiling: false, ran: null, pages: null, pdf: false, commit: null } as HeaderState
    const labels = (state: HeaderState) => (headerOf(state).find((one) => one.id === 'pane') as { options: { id: string; label: string }[] }).options.map((one) => one.label)
    expect(labels(header)).toEqual(['Source', 'Changes · 5', 'PDF'])
    expect(labels({ ...header, footed: true })).toEqual(['Source', 'Changes', 'PDF'])
    expect(labels({ ...header, tab: 'changes' })).toEqual(['Source', 'Changes', 'PDF'])
  })
})
