import { journey } from '../behaviour/journey.ts'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TICKET, answerAt as answer } from '../doors.ts'
import { paperState } from '../machine.ts'
import { DECLINE_UNDO_MS, forgetAllProposals, restartProposals, undoDecline } from '../proposals.ts'
import { DIGEST_QUIET_MS } from 'kehikot-module-protocol/proposals'
import { resetDigester, setTeller } from '../tell.ts'
import { DeclinedHistory, DeclineUndo, UNDO_SHOWN_MS } from '../src/declined.tsx'
import { TagWidget, type InlineSuggestion } from '../src/editor/source-editor.tsx'
import type { Declined } from '../src/use-paper.ts'
import { seenNow } from './seen-now.ts'

/**
 * Declining a suggestion with a reason: kept with the decision, readable by
 * the agent that suggested it, said to its session as soon as the seconds for
 * Undo are over (where its call carried a place token), a reason given later
 * following once, and drawn in the page as text, in the history only.
 */

const SOURCE = [
  '\\begin{document}',
  'The claim has a tpyo in it and it runs on for long enough that the',
  'author wrapped the line, and a second sentence that also has a mistkae.',
  '\\end{document}',
  '',
].join('\n')

let root = ''
let project = ''
let main = ''
let told: { project: string; token: string; body: string }[] = []

/** Timers the test moves by hand: the digest's quiet while without waiting 30 s. */
function fakeClock() {
  let now = 0
  let timers: { run: () => void; at: number }[] = []
  return {
    setTimer: (run: () => void, ms: number) => {
      const timer = { run, at: now + ms }
      timers.push(timer)
      return timer
    },
    clearTimer: (timer: unknown) => {
      timers = timers.filter((one) => one !== timer)
    },
    advance(ms: number) {
      now += ms
      for (const timer of timers.filter((one) => one.at <= now)) {
        timers = timers.filter((one) => one !== timer)
        timer.run()
      }
    },
    waiting: () => timers.length,
  }
}
let clock = fakeClock()
const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123'

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-decline-')))
  project = join(root, 'work')
  const paper = join(project, '.kehikot', 'paper', 'a-paper')
  mkdirSync(paper, { recursive: true })
  main = join(paper, 'main.tex')
  writeFileSync(main, SOURCE)
  forgetAllProposals()
  told = []
  setTeller((p, token, body) => told.push({ project: p, token, body }))
  clock = fakeClock()
  resetDigester(clock)
})

afterEach(() => {
  cleanup()
  setTeller(null)
  resetDigester()
  rmSync(root, { recursive: true, force: true })
  forgetAllProposals()
})

function tool(name: string, args: Record<string, unknown>, place?: string): string {
  const reply = answer('POST', '/mcp', new URLSearchParams(place ? { 'kehikot-place': place } : {}), {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })
  return (reply?.body as { result?: { content?: { text?: string }[] } })?.result?.content?.[0]?.text ?? ''
}
const idOf = (said: string): string => said.replace(/^Filed as (\S+)\..*$/s, '$1')
const tokenOf = (said: string): string => /Revision token: (\S+)/.exec(said)?.[1] ?? ''
const suggest = (find: string, replace: string, extra: Record<string, unknown> = {}, place?: string) =>
  tool('propose_edit', { project, epic: 'a-paper', file: 'main.tex', find, replace, why: 'Spelling.', ...extra }, place)
const q = () => new URLSearchParams({ epic: 'a-paper', project })
const decline = (id: string, reason?: unknown) =>
  answer('POST', '/api/proposal', q(), { id, decision: 'reject', seen: seenNow(project, 'a-paper'), ...(reason === undefined ? {} : { reason }) }, TICKET)
const giveReason = (id: string, reason: unknown) =>
  answer('POST', '/api/review', q(), { action: 'decline-reason', id, reason }, TICKET)
const declinedNow = () =>
  ((answer('GET', '/api/proposals', q(), null)?.body as { declined?: Declined[] }).declined ?? [])
const listed = () => tool('list_proposals', { project, epic: 'a-paper' })

describe('declining, kept with the decision', () => {
  test('without a reason: one press, declined, and said to have no reason', () => {
    const id = idOf(suggest('tpyo', 'typo'))
    const reply = decline(id)
    expect(reply?.status).toBe(200)
    expect(readFileSync(main, 'utf8')).toBe(SOURCE)
    const [one] = declinedNow()
    expect(one).toMatchObject({ id, file: 'main.tex', reason: '', count: 1 })
    expect(listed()).toContain(`${id}\tmain.tex`)
    expect(listed()).toMatch(/state: declined by the author at \S+\tno reason given/)
  })

  journey('UC-PAPER-17',
    ["Given a suggestion changes a quoted misspelling", async () => {
      const id = idOf(suggest('tpyo', 'typo'))
      return id
    }],
    ["When I decline with a reason and restart", async (id) => {
      decline(id, '  The misspelling is a quote from the source; keep it.  ')
      restartProposals()
      return id
    }],
    ["Then the agent can read my reason and the decision keeps its author and date", async (id) => {
      expect(declinedNow()[0]!.reason).toBe('The misspelling is a quote from the source; keep it.')
      expect(listed()).toContain('reason: "The misspelling is a quote from the source; keep it."')
      const kept = JSON.parse(
        readFileSync(join(paperState(project, 'a-paper'), 'suggestions.json'), 'utf8'),
      ) as { outcomes: { id: string; declinedReason?: string; declinedBy?: string; declinedAt?: number }[] }
      const outcome = kept.outcomes.find((o) => o.id === id)!
      expect(outcome.declinedReason).toBe('The misspelling is a quote from the source; keep it.')
      expect(outcome.declinedBy).toBe('author')
      expect(typeof outcome.declinedAt).toBe('number')
    }],
  )

  test('the reason can be added afterwards, changed, and cleared, while it is listed', () => {
    const id = idOf(suggest('tpyo', 'typo'))
    decline(id)
    expect(giveReason(id, 'Too informal.')?.status).toBe(200)
    expect(declinedNow()[0]!.reason).toBe('Too informal.')
    expect(listed()).toContain('reason: "Too informal."')
    giveReason(id, 'Changes the quoted wording.')
    expect(declinedNow()[0]!.reason).toBe('Changes the quoted wording.')
    giveReason(id, '')
    expect(declinedNow()[0]!.reason).toBe('')
    expect(listed()).toContain('no reason given')
  })

  test('only a declined suggestion takes a reason for declining', () => {
    const id = idOf(suggest('tpyo', 'typo'))
    expect(giveReason(id, 'Nope.')?.status).toBe(404)
    answer('POST', '/api/proposal', q(), { id, decision: 'accept', seen: seenNow(project, 'a-paper') }, TICKET)
    expect(giveReason(id, 'Nope.')?.status).toBe(404)
  })

  test('the cap: 1000 characters is kept, 1001 is refused on both paths and nothing is declined', () => {
    const a = idOf(suggest('tpyo', 'typo'))
    expect(decline(a, 'x'.repeat(1001))?.status).toBe(400)
    expect(declinedNow()).toEqual([])
    expect(decline(a, 'x'.repeat(1000))?.status).toBe(200)
    expect(declinedNow()[0]!.reason).toHaveLength(1000)
    expect(giveReason(a, 'y'.repeat(1001))?.status).toBe(400)
    expect(declinedNow()[0]!.reason).toBe('x'.repeat(1000))
  })

  test('plain text: markup is kept as written, control characters go, line breaks stay', () => {
    const id = idOf(suggest('tpyo', 'typo'))
    decline(id, '<b>no</b>\u0007 \\emph{really}\r\nsecond line')
    expect(declinedNow()[0]!.reason).toBe('<b>no</b> \\emph{really}\nsecond line')
  })

  test('a group is one decision: every member keeps the reason, and it is listed once', () => {
    const a = idOf(suggest('tpyo', 'typo', { group: 'g1' }))
    suggest('mistkae', 'mistake', { group: 'g1' })
    decline(a, 'Both are deliberate.')
    const list = declinedNow()
    expect(list).toHaveLength(1)
    expect(list[0]!.count).toBe(2)
    expect(listed().match(/reason: "Both are deliberate."/g)).toHaveLength(2)
  })

  test('revising a declined suggestion is refused with the reason in the words', () => {
    const said = suggest('tpyo', 'typo')
    decline(idOf(said), 'Keep the quote.')
    const why = tool('revise_edit', { project, epic: 'a-paper', id: idOf(said), token: tokenOf(said), replace: 'typos' })
    expect(why).toContain('already declined by the author, who said: "Keep the quote."')
  })
})

describe('the agent that suggested it is told of a decline at once, with what and why', () => {
  const accept = (id: string) => answer('POST', '/api/proposal', q(), { id, decision: 'accept', seen: seenNow(project, 'a-paper') }, TICKET)
  const undo = (ids: string[]) => answer('POST', '/api/review', q(), { action: 'undecline', ids }, TICKET)
  const pending = () => ((answer('GET', '/api/proposals', q(), null)?.body as { proposals?: { id: string }[] }).proposals ?? []).map((p) => p.id)

  test('declined: said once the seconds for Undo are over, to the token that came with propose_edit, with the passage and the reason', () => {
    const id = idOf(suggest('tpyo', 'typo', {}, TOKEN))
    const reply = decline(id, 'It is a quotation.')
    expect((reply?.body as { undoes?: string[]; tells?: boolean }).undoes).toEqual([id])
    expect((reply?.body as { tells?: boolean }).tells).toBe(true)
    expect(told).toEqual([])
    clock.advance(DECLINE_UNDO_MS - 1)
    expect(told).toEqual([])
    clock.advance(1)
    expect(told).toEqual([
      {
        project,
        token: TOKEN,
        body: `The person declined your proposed change (${id}) to main.tex: "tpyo" → "typo". Reason: "It is a quotation.". Do not propose it again as it was.`,
      },
    ])
    /* And never again, in the digest or otherwise. */
    clock.advance(DIGEST_QUIET_MS * 10)
    expect(told).toHaveLength(1)
  })

  test('without a reason: it says so', () => {
    const id = idOf(suggest('tpyo', 'typo', {}, TOKEN))
    decline(id)
    clock.advance(DECLINE_UNDO_MS)
    expect(told.map((one) => one.body)).toEqual([`The person declined your proposed change (${id}) to main.tex: "tpyo" → "typo". No reason was given. Do not propose it again as it was.`])
  })

  test('not held until the others are answered: one of two declined is said while the other is open', () => {
    const a = idOf(suggest('tpyo', 'typo', {}, TOKEN))
    const b = idOf(suggest('mistkae', 'mistake', {}, TOKEN))
    decline(a, 'No.')
    clock.advance(DECLINE_UNDO_MS)
    expect(told.map((one) => one.body)).toEqual([`The person declined your proposed change (${a}) to main.tex: "tpyo" → "typo". Reason: "No.". Do not propose it again as it was.`])
    expect(pending()).toEqual([b])
  })

  test('what was accepted is still the digest, which no longer repeats the decline', () => {
    const a = idOf(suggest('tpyo', 'typo', {}, TOKEN))
    const b = idOf(suggest('mistkae', 'mistake', {}, TOKEN))
    accept(a)
    decline(b, 'It is a quotation.')
    clock.advance(DECLINE_UNDO_MS)
    expect(told).toHaveLength(1)
    expect(told[0]!.body).toContain(`(${b}) to main.tex: "mistkae" → "mistake". Reason: "It is a quotation."`)
    clock.advance(DIGEST_QUIET_MS)
    expect(told.map((one) => one.body)).toEqual([told[0]!.body, 'Your proposed change to main.tex was answered: 1 accepted.'])
  })

  test('declines in one burst are one message, each with its reason', () => {
    const a = idOf(suggest('tpyo', 'typo', {}, TOKEN))
    const b = idOf(suggest('mistkae', 'mistake', {}, TOKEN))
    decline(a, 'First.')
    clock.advance(DECLINE_UNDO_MS - 1000)
    decline(b)
    clock.advance(DECLINE_UNDO_MS - 1)
    expect(told).toEqual([])
    clock.advance(1)
    expect(told.map((one) => one.body)).toEqual([
      [
        'The person declined 2 of your proposed changes:',
        `- (${a}) main.tex: "tpyo" → "typo". Reason: "First.".`,
        `- (${b}) main.tex: "mistkae" → "mistake". No reason was given.`,
        'Do not propose them again as they were. list_proposals keeps each with its reason.',
      ].join('\n'),
    ])
  })

  test('a group is one decision: said once, with how many, and its reason once', () => {
    const a = idOf(suggest('tpyo', 'typo', { group: 'g1' }, TOKEN))
    suggest('mistkae', 'mistake', { group: 'g1' }, TOKEN)
    decline(a, 'Both are deliberate.')
    clock.advance(DECLINE_UNDO_MS)
    expect(told.map((one) => one.body)).toEqual([
      `The person declined your proposed change (${a}) to main.tex: "tpyo" → "typo" (and 1 more in the same group). Reason: "Both are deliberate.". Do not propose it again as it was.`,
    ])
  })

  test('a reason given in the seconds before it is said is in what is said, and follows no more', () => {
    const id = idOf(suggest('tpyo', 'typo', {}, TOKEN))
    decline(id)
    giveReason(id, 'On reflection: a quote.')
    clock.advance(DECLINE_UNDO_MS)
    expect(told.map((one) => one.body)).toEqual([`The person declined your proposed change (${id}) to main.tex: "tpyo" → "typo". Reason: "On reflection: a quote.". Do not propose it again as it was.`])
    clock.advance(DIGEST_QUIET_MS)
    expect(told).toHaveLength(1)
  })

  test('a reason given after it was said follows once; the same words again say nothing, other words follow', () => {
    const id = idOf(suggest('tpyo', 'typo', {}, TOKEN))
    decline(id)
    clock.advance(DECLINE_UNDO_MS)
    expect(told).toHaveLength(1)
    giveReason(id, 'It is a quotation.')
    expect(told.slice(1)).toEqual([{ project, token: TOKEN, body: `The person gave a reason for declining your proposed change (${id}) to main.tex: "tpyo" → "typo": "It is a quotation.".` }])
    giveReason(id, 'It is a quotation.')
    clock.advance(DIGEST_QUIET_MS)
    expect(told).toHaveLength(2)
    giveReason(id, '')
    expect(told).toHaveLength(2)
  })

  test('a reason given later to a declined group follows once, not once per member', () => {
    const a = idOf(suggest('tpyo', 'typo', { group: 'g1' }, TOKEN))
    suggest('mistkae', 'mistake', { group: 'g1' }, TOKEN)
    decline(a)
    clock.advance(DECLINE_UNDO_MS)
    giveReason(a, 'Deliberate.')
    expect(told.map((one) => one.body).slice(1)).toEqual([
      `The person gave a reason for declining your proposed change (${a}) to main.tex: "tpyo" → "typo" (and 1 more in the same group): "Deliberate.".`,
    ])
  })

  test('a call with no place token is told nothing, and the page is told nobody is', () => {
    const b = idOf(suggest('tpyo', 'typos'))
    const reply = decline(b, 'No.')
    expect((reply?.body as { tells?: boolean }).tells).toBe(false)
    clock.advance(DECLINE_UNDO_MS + DIGEST_QUIET_MS)
    giveReason(b, 'Still no.')
    expect(told).toEqual([])
  })

  test('Undo in those seconds: it waits again as it was, the decision is gone, and nobody is told', () => {
    const a = idOf(suggest('tpyo', 'typo', { group: 'g1' }, TOKEN))
    const b = idOf(suggest('mistkae', 'mistake', { group: 'g1' }, TOKEN))
    const ids = (decline(a, 'No.')?.body as { undoes: string[] }).undoes
    expect(ids.sort()).toEqual([a, b].sort())
    expect(pending()).toEqual([])
    const back = undo(ids)
    expect(back?.status).toBe(200)
    expect((back?.body as { said: string }).said).toBe('Not declined: the 2 suggestions are waiting again.')
    expect(pending().sort()).toEqual([a, b].sort())
    expect(declinedNow()).toEqual([])
    expect(listed()).not.toContain('declined by the author')
    clock.advance(DECLINE_UNDO_MS + DIGEST_QUIET_MS)
    expect(told).toEqual([])
    /* Declined again later: said as any decline is. */
    decline(a, 'No, really.')
    clock.advance(DECLINE_UNDO_MS)
    expect(told.map((one) => one.body)).toEqual([expect.stringContaining('Reason: "No, really."')])
  })

  test('Undo is refused once the seconds are over, and after a restart; the decision stands', () => {
    const a = idOf(suggest('tpyo', 'typo', {}, TOKEN))
    decline(a, 'No.')
    expect(undoDecline(project, 'a-paper', a, Date.now() + DECLINE_UNDO_MS + 1)).toEqual({ ok: false, why: expect.stringContaining('can no longer be undone') })
    restartProposals()
    expect(undo([a])?.status).toBe(409)
    expect(declinedNow().map((one) => one.id)).toEqual([a])
    expect(pending()).toEqual([])
  })

  test('the page offers Undo for less time than the server takes it', () => {
    expect(UNDO_SHOWN_MS).toBeLessThan(DECLINE_UNDO_MS)
    expect(UNDO_SHOWN_MS).toBeGreaterThanOrEqual(3000)
  })

  test('the tool descriptions say a declined suggestion may carry the reason', () => {
    const reply = answer('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const tools = (reply?.body as { result: { tools: { name: string; description: string }[] } }).result.tools
    const of = (name: string) => tools.find((t) => t.name === name)!.description
    expect(of('propose_edit')).toContain('declined may carry their reason')
    expect(of('list_proposals')).toContain('reason')
  })
})

describe('in the page: declining from the tag', () => {
  const one = (over: Partial<InlineSuggestion> = {}): InlineSuggestion => ({
    id: 'p1', key: 'k1', from: 0, to: 4, replacement: 'x', after: false, current: true, armed: false,
    why: 'Because.', revisions: 0, count: 1, tag: true, editing: false, proposed: 'x', kind: 'staged', found: 0, adjusted: false, ...over,
  })
  const draw = (s: InlineSuggestion) => {
    const answers: unknown[][] = []
    const declining = new Map<string, string>()
    const on = {
      list: [s], drafts: new Map<string, string>(), declining, close() {}, draft() {}, why() {}, version() {}, stopEditing() {}, pick() {},
      answer: (...args: unknown[]) => answers.push(args),
    }
    const tag = new TagWidget(s, on).toDOM()
    return { tag, answers, declining }
  }
  const press = (el: Element | null) => (el as HTMLElement).click()
  const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))

  /* #72: the reason is asked where Decline was pressed, not afterwards in a list. */
  test('Decline opens a field on this tag, beside the diff, and declines nothing yet', () => {
    const { tag, answers, declining } = draw(one())
    const form = tag.querySelector<HTMLElement>('[data-sugg-decline]')!
    expect(form.hidden).toBe(true)
    const button = tag.querySelector<HTMLElement>('[data-sugg-answer="reject"]')!
    expect(button.textContent).toContain('Decline')
    expect(tag.querySelector('[data-sugg-decline-reason]')).toBeNull()
    press(button)
    expect(form.hidden).toBe(false)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(answers).toEqual([])
    expect(declining.has('p1')).toBe(true)
    const field = tag.querySelector<HTMLInputElement>('[data-sugg-decline-why]')!
    expect(field.placeholder).toStartWith('Why? (optional)')
    expect(field.maxLength).toBe(1000)
  })

  test('the fast path: Decline pressed again declines without a reason', () => {
    const { tag, answers } = draw(one())
    press(tag.querySelector('[data-sugg-answer="reject"]'))
    press(tag.querySelector('[data-sugg-answer="reject"]'))
    expect(answers).toEqual([['k1', 'reject', undefined, undefined]])
  })

  test('Enter on the empty field declines without a reason', () => {
    const { tag, answers } = draw(one())
    press(tag.querySelector('[data-sugg-answer="reject"]'))
    key(tag.querySelector('[data-sugg-decline-why]')!, 'Enter')
    expect(answers).toEqual([['k1', 'reject', undefined, undefined]])
  })

  test('words in the field go with the decision: Enter, or Decline with reason', () => {
    const { tag, answers } = draw(one())
    press(tag.querySelector('[data-sugg-answer="reject"]'))
    const field = tag.querySelector<HTMLInputElement>('[data-sugg-decline-why]')!
    const submit = tag.querySelector<HTMLElement>('[data-sugg-decline-submit]')!
    expect(submit.textContent).toBe('Decline')
    field.value = '  Keep the original.  '
    field.dispatchEvent(new Event('input', { bubbles: true }))
    expect(submit.textContent).toBe('Decline with reason')
    key(field, 'Enter')
    press(submit)
    expect(answers).toEqual([
      ['k1', 'reject', undefined, 'Keep the original.'],
      ['k1', 'reject', undefined, 'Keep the original.'],
    ])
  })

  test('Escape and Back close the field and decline nothing', () => {
    const { tag, answers, declining } = draw(one())
    press(tag.querySelector('[data-sugg-answer="reject"]'))
    key(tag.querySelector('[data-sugg-decline-why]')!, 'Escape')
    expect(tag.querySelector<HTMLElement>('[data-sugg-decline]')!.hidden).toBe(true)
    press(tag.querySelector('[data-sugg-answer="reject"]'))
    press(tag.querySelector('[data-sugg-decline-cancel]'))
    expect(tag.querySelector<HTMLElement>('[data-sugg-decline]')!.hidden).toBe(true)
    expect(answers).toEqual([])
    expect(declining.size).toBe(0)
  })

  test('a change found in the file has no reason to give an agent: Cancel change is one press, no field', () => {
    const { tag, answers } = draw(one({ kind: 'disk' }))
    expect(tag.querySelector('[data-sugg-decline]')).toBeNull()
    const button = tag.querySelector<HTMLElement>('[data-sugg-answer="reject"]')!
    expect(button.textContent).toContain('Cancel change')
    press(button)
    expect(answers).toEqual([['k1', 'reject']])
  })
})

describe('in the page: the history of what was declined', () => {
  const item = (over: Partial<Declined> = {}): Declined => ({
    id: 'd1', file: 'main.tex', old: 'tpyo', new: 'typo', why: 'Spelling.', at: 0, reason: '', count: 1, ...over,
  })

  test('a reason is drawn as text, never markup', () => {
    const { container } = render(<DeclinedHistory list={[item({ reason: '<b>bold</b> <a href="x">link</a>' })]} onReason={async () => true} />)
    expect(container.querySelector('b')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
    expect(container.querySelector('[data-declined-reason]')!.textContent).toBe('“<b>bold</b> <a href="x">link</a>”')
  })

  test('Add reason opens a field; Enter saves it, Escape cancels', async () => {
    const saved: [string, string][] = []
    render(<DeclinedHistory list={[item()]} onReason={async (id, reason) => (saved.push([id, reason]), true)} />)
    expect(screen.getByText('no reason given')).toBeTruthy()
    fireEvent.click(screen.getByText('Add reason'))
    let field = screen.getByLabelText('Why it was declined (optional)') as HTMLInputElement
    expect(field.maxLength).toBe(1000)
    fireEvent.change(field, { target: { value: 'Not this one' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(saved).toEqual([])
    expect(screen.queryByLabelText('Why it was declined (optional)')).toBeNull()
    fireEvent.click(screen.getByText('Add reason'))
    field = screen.getByLabelText('Why it was declined (optional)') as HTMLInputElement
    fireEvent.change(field, { target: { value: ' A quotation. ' } })
    await act(async () => {
      fireEvent.keyDown(field, { key: 'Enter' })
    })
    expect(saved).toEqual([['d1', 'A quotation.']])
  })

  test('a declined change with a reason offers to edit it, starting from what was said', () => {
    render(<DeclinedHistory list={[item({ reason: 'Old reason' })]} onReason={async () => true} />)
    fireEvent.click(screen.getByText('Edit reason'))
    expect((screen.getByLabelText('Why it was declined (optional)') as HTMLInputElement).value).toBe('Old reason')
  })

  /* #72: who or what ended it, where it was, what it was, and the way back to it. */
  test('declined by you, set aside by an accepted change and withdrawn by the agent read differently', () => {
    const { container } = render(
      <DeclinedHistory
        list={[item({ id: 'a' }), item({ id: 'b', how: 'superseded' }), item({ id: 'c', how: 'withdrawn' })]}
        onReason={async () => true}
      />,
    )
    const by = [...container.querySelectorAll('[data-declined-by]')].map((el) => el.textContent)
    expect(by).toEqual(['Declined by you', 'Set aside: it overlapped a change you accepted', 'Withdrawn by the agent'])
    /* Only the person's own decision carries a reason to give. */
    expect(container.querySelectorAll('[data-declined-edit]')).toHaveLength(1)
    expect(screen.getAllByText('no reason given')).toHaveLength(1)
  })

  test('it says the file and section, the passage as quoted and proposed, and Show goes back to it', () => {
    const shown: [string, number][] = []
    const long = 'harjoitustehtävän keskusteluna sen sijaan, että se olisi staattinen tehtävänanto, jonka opiskelija lukee'
    const { container } = render(
      <DeclinedHistory
        list={[item({ file: 'chapters/2.tex', from: 120, old: long, new: 'Suuret kielimallit tekevät mahdolliseksi' })]}
        onReason={async () => true}
        sectionOf={(file, from) => (file === 'chapters/2.tex' && from === 120 ? 'Background' : null)}
        onShow={(file, from) => shown.push([file, from])}
      />,
    )
    expect(container.querySelector('[data-declined-section]')!.textContent).toBe('§ Background')
    expect(container.querySelector('[data-declined-change] del')!.textContent).toBe(long)
    fireEvent.click(screen.getByText('Show'))
    expect(shown).toEqual([['chapters/2.tex', 120]])
  })

  test('nothing kept says so, in one line', () => {
    const { container } = render(<DeclinedHistory list={[]} onReason={async () => true} />)
    expect(container.textContent).toBe('Nothing declined is kept for this paper.')
  })

  test('each is folded to one line, newest first as given: who, the file, the section and when', () => {
    const now = 10 * 60 * 60 * 1000
    const { container } = render(
      <DeclinedHistory
        list={[item({ id: 'new', at: now - 2 * 60_000, from: 5 }), item({ id: 'old', at: now - 3 * 60 * 60_000 })]}
        onReason={async () => true}
        sectionOf={() => 'Background'}
        now={now}
      />,
    )
    const items = [...container.querySelectorAll('[data-declined-item]')]
    expect(items.map((el) => el.getAttribute('data-declined-item'))).toEqual(['new', 'old'])
    expect(items.every((el) => el.querySelector('details')!.open === false)).toBe(true)
    expect(items[0]!.querySelector('summary')!.textContent).toBe('Declined by youmain.tex§ Background2 min ago')
    expect(items[1]!.querySelector('[data-declined-when]')!.textContent).toBe('3 h ago')
    /* Folded: the passage and the reason are inside, not on the line. */
    expect(items[0]!.querySelector('summary [data-declined-change]')).toBeNull()
  })
})

describe('in the page: the one line after Decline', () => {
  test('what was declined and Undo; the agent is said to be told only when one is', () => {
    const undone: string[][] = []
    const { container, rerender } = render(<DeclineUndo undo={{ ids: ['a', 'b'], what: 'main.tex: “tpyo” → “typo” and 1 more', tells: true }} onUndo={(ids) => undone.push(ids)} onDone={() => {}} />)
    expect(container.querySelector('[data-decline-undo-said]')!.textContent).toBe('Declined main.tex: “tpyo” → “typo” and 1 more. The agent that proposed it is told in a moment.')
    fireEvent.click(screen.getByText('Undo'))
    expect(undone).toEqual([['a', 'b']])
    rerender(<DeclineUndo undo={{ ids: ['a'], what: 'main.tex: “x” → “y”', tells: false }} onUndo={() => {}} onDone={() => {}} />)
    expect(container.querySelector('[data-decline-undo-said]')!.textContent).toBe('Declined main.tex: “x” → “y”.')
    rerender(<DeclineUndo undo={null} onUndo={() => {}} onDone={() => {}} />)
    expect(container.innerHTML).toBe('')
  })
})
