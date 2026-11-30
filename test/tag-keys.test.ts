import { describe, expect, test } from 'bun:test'
import { TagWidget, type InlineSuggestion } from '../src/editor/source-editor.tsx'

const one = (over: Partial<InlineSuggestion> = {}): InlineSuggestion => ({
  id: 'p1', key: 'p1', from: 0, to: 4, replacement: 'x', after: false, current: true, armed: false,
  why: 'Because.', revisions: 0, count: 1, tag: true, editing: false, proposed: 'x', kind: 'staged', found: 0, adjusted: false, ...over,
})
const draw = (s: InlineSuggestion) => {
  const on = { list: [s], drafts: new Map<string, string>(), toggle() {}, answer() {}, draft() {}, why() {}, version() {}, stopEditing() {}, pick() {} }
  return new TagWidget(s, on).toDOM()
}
const caps = (el: HTMLElement) => [...el.querySelectorAll('button[data-sugg-answer]')].map((b) => b.querySelector('kbd')?.textContent ?? null)

describe('keycaps on a suggestion’s tag', () => {
  test('none when not armed: no claim on a key that would not work', () => {
    const tag = draw(one())
    expect(caps(tag)).toEqual([null, null])
    expect(tag.querySelector('[aria-keyshortcuts]')).toBeNull()
    expect(tag.classList.contains('cm-sugg-armed')).toBe(false)
  })
  test('armed: Enter on Accept change, Esc on Decline, in titles and aria too', () => {
    const tag = draw(one({ armed: true }))
    expect(caps(tag)).toEqual(['⏎', 'Esc'])
    const [accept, cancel] = [...tag.querySelectorAll('button[data-sugg-answer]')] as HTMLElement[]
    expect(accept!.title).toBe('Accept change — Enter')
    expect(accept!.getAttribute('aria-keyshortcuts')).toBe('Enter')
    expect(cancel!.title).toBe('Decline — Escape')
    expect(cancel!.getAttribute('aria-keyshortcuts')).toBe('Escape')
    expect(tag.classList.contains('cm-sugg-armed')).toBe(true)
  })
  test('editing: the modified Enter on Accept my version, which is what it does; nothing on the others', () => {
    const tag = draw(one({ armed: true, editing: true, mine: true }))
    expect(caps(tag)).toEqual([null, null])
    const own = tag.querySelector<HTMLElement>('[data-sugg-mine]')!
    expect(own.hidden).toBe(false)
    expect(own.querySelector('kbd')!.textContent).toMatch(/⏎/)
    expect(own.querySelector('kbd')!.textContent).not.toBe('⏎')
  })
  test('not editing, nothing typed: one way to accept', () => {
    const tag = draw(one())
    expect(tag.querySelector<HTMLElement>('[data-sugg-mine]')!.hidden).toBe(true)
    expect(tag.querySelector('[data-sugg-word]')!.textContent).toBe('Accept change')
  })
})
