import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react'
import type { Proposal } from '../latex/propose.ts'
import { countsOf, countsSaid, FILTERS, filtered, nextRow, rowsOf, type Card, type Change, type Filter, type Text } from './change-list.ts'
import { DECLINED, DeclinedHistory } from './declined.tsx'
import { DECLINE_REASON_MAX } from './editor/source-editor.tsx'
import type { Declined } from './use-paper.ts'
import { type Acts, CardView, NO_BUILDS } from './change-card.tsx'
export { buildSaid } from './change-card.tsx'


/**
 * Every change waiting on the paper, in one list (2.26.0, #90): what agents
 * suggested and what was changed in the files, what is out of date with why, and
 * of several versions of one passage all of them, of which the source draws one.
 *
 * A view and nothing else. What is in it is the server's list (`change-list.ts`);
 * a change is drawn by what draws it in the source (`editor/drawn.ts`); an answer
 * is the page's one answer (`onAnswer`), the same function the tags, the header
 * and the keys run, with every check that has. What is typed here is the same
 * draft as in the source's box. Nothing here moves the source but Show.
 *
 * Everything an agent, a file or an engine wrote is text: no markup, no link.
 *
 * ## Where the focus is
 *
 * A row is one place of a change. One row is the current one and is in the tab
 * order with its buttons; the arrows go to the others. A row that is answered
 * (here, by another window, by the agent taking it back) hands the focus to the
 * next ROW, never to its button: a second press must not answer what nobody has
 * read. Rows that come or go above what is being read move nothing on the screen.
 */

/** What the list keeps while another tab is in front: the page holds it. */
export interface PaneMemory {
  /** The current row. */
  at: string | null
  scroll: number
  /** How many rows were drawn: enough to be scrolled to there. */
  room: number
  /** Reasons for declining being written, by row. */
  reasons: Map<string, string>
}
export const newMemory = (): PaneMemory => ({ at: null, scroll: 0, room: 0, reasons: new Map() })

/** What the page asks of the list: the header's items and the keys act on its current row while it is in front. */
export interface PaneControl {
  step(by: 1 | -1): void
  edit(id: string): void
}

export interface AnswerHow {
  confirm?: boolean
  reason?: string
  /** The agent's words, where there are the author's own beside them. */
  asFiled?: boolean
}

export interface ChangesPaneProps {
  cards: readonly Card[]
  proposals: readonly Proposal[]
  /** How many there are in files that are not shown, the picked parts leaving them out. Said only where that leaves the list empty, as on the PDF. */
  outside: number
  /** Which changes are listed; `DECLINED` lists instead the history of what went without being accepted. */
  filter: Filter | typeof DECLINED | null
  onFilter(filter: Filter | typeof DECLINED | null): void
  /** What went without being accepted, newest first: shown only under Declined (2.26.1). */
  declined?: readonly Declined[]
  /** Save (or clear) the reason on one the person declined; true when it was kept. */
  onReason?(id: string, reason: string): Promise<boolean>
  /** Go back to the passage one of the history was about. */
  onShowDeclined?(file: string, from: number): void
  heard: boolean
  unread: string | null
  readOnly: string | null
  auto: boolean
  busy: boolean
  texts: ReadonlyMap<string, Text>
  sectionOf(file: string, byte: number): string | null
  /**
   * The files of another build of the paper (#71) and the root each is of: `abstract_en.tex` →
   * `main_tuni.tex`. A change to one is listed like any other, and its row says that the file is not
   * in the PDF on show, which is `main.tex`'s.
   */
  builds?: Readonly<Record<string, string>>
  drafts: Map<string, string>
  /** Another number for each word typed into one of them. */
  drafted: number
  /** Which have words of the author's own, other than the suggested ones. */
  mine: ReadonlySet<string>
  /** The row whose Accept was pressed once, of a change the paper would not compile with. */
  anyway: string | null
  /** The suggestion whose box is open in the source: not open here as well. */
  editingInSource: string | null
  memory: PaneMemory
  control?: MutableRefObject<PaneControl | null>
  onCurrent(id: string | null): void
  onAnswer(id: string, decision: 'accept' | 'reject', how?: AnswerHow): void
  canShow(p: Proposal): boolean
  onShow(id: string): void
  onEdit(id: string): void
  onEdited(id: string): void
  onDraft(id: string, text: string): void
  /** The page's own menu, where no host draws one. */
  children?: ReactNode
}

/** How many rows are drawn at once; the rest follow a moment apart. */
const CHUNK = 40
/** A press this soon after the rows moved up was aimed at what stood there before: a double click on Accept is one. */
const MOVED_MS = 500

const KINDS: Record<Filter, string> = { staged: 'Suggested', disk: 'In the files', stale: 'Out of date' }
const NO_DECLINED: readonly Declined[] = []

export function ChangesPane(props: ChangesPaneProps) {
  const { cards: all, filter, memory, control } = props
  const counts = useMemo(() => countsOf(all), [all])
  const history = filter === DECLINED
  const cards = useMemo(() => (filter === DECLINED ? [] : filtered(all, filter)), [all, filter])
  const declined = props.declined ?? NO_DECLINED
  const order = useMemo(() => rowsOf(cards).map((p) => p.id), [cards])

  const [current, setCurrent] = useState<string | null>(memory.at)
  const at = current !== null && order.includes(current) ? current : null
  /* What takes the tab key when no row has been gone to. */
  const inTab = at ?? order[0] ?? null
  const [editing, setEditing] = useState<string | null>(null)
  const [declining, setDeclining] = useState<ReadonlySet<string>>(() => new Set(memory.reasons.keys()))
  /** The row whose reason or box was just asked for: that field takes the focus, and one that is only drawn again does not. */
  const asked = useRef<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [reasoned, redraw] = useState(0)

  const box = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const now = useRef(props)
  now.current = props
  const orderNow = useRef(order)
  orderNow.current = order

  /* ---- Drawn a few at a time -------------------------------------------- */

  const [room, setRoom] = useState(() => Math.max(CHUNK, memory.room, (memory.at === null ? 0 : order.indexOf(memory.at)) + CHUNK / 2))
  memory.room = room
  const drawn: Card[] = []
  let rows = 0
  for (const card of cards) {
    if (rows >= room) break
    drawn.push(card)
    rows += card.changes.reduce((n, one) => n + one.members.length, 0)
  }
  /* A card is the same card while anything in it is, and first of all what the person is in: a version that arrives,
     or one that ties two cards into one, draws nothing anew that somebody is writing in. */
  const named = useRef(new Map<string, string>())
  const names: string[] = []
  for (const card of drawn) {
    const here = (one: Change) => Number(one.members.some((m) => m.id === editing || m.id === at))
    const had = [...card.changes].sort((a, b) => here(b) - here(a)).map((one) => named.current.get(one.key)).find((name) => name !== undefined && !names.includes(name))
    const name = had ?? (names.includes(card.key) ? `${card.key}\0${names.length}` : card.key)
    names.push(name)
    for (const one of card.changes) named.current.set(one.key, name)
  }
  const more = drawn.length < cards.length
  useEffect(() => {
    if (!more) return
    const timer = setTimeout(() => setRoom((n) => n + CHUNK), 16)
    return () => clearTimeout(timer)
  }, [more, room])

  /* ---- The focus, and what is on the screen, when the list changes ------- */

  const rowEl = (id: string) => scroller.current?.querySelector<HTMLElement>(`[data-change-row="${CSS.escape(id)}"]`) ?? null
  const wanted = useRef<string | null>(null)
  const goTo = (id: string) => {
    setCurrent(id)
    memory.at = id
    now.current.onCurrent(id)
    const el = rowEl(id)
    if (el) {
      wanted.current = null
      el.focus({ preventScroll: true })
      /* One native scroll, only as far as it takes: none when the row is in sight. */
      el.scrollIntoView?.({ block: 'nearest' })
      return
    }
    /* Not drawn yet: it is gone to when it is. */
    wanted.current = id
    setRoom((n) => Math.max(n, orderNow.current.indexOf(id) + CHUNK))
  }
  useEffect(() => {
    if (wanted.current !== null && rowEl(wanted.current)) goTo(wanted.current)
  })

  /** The row the focus is in, or was in when that row went. */
  const within = useRef<string | null>(null)
  const was = useRef(order)
  const movedUp = useRef(0)
  /** The row at the top of what is in sight, and where it stands: put back there when rows come or go above it. */
  const anchor = useRef<{ id: string; top: number } | null>(null)
  const measure = () => {
    const el = scroller.current
    if (!el) return
    memory.scroll = el.scrollTop
    const top = el.getBoundingClientRect().top
    anchor.current = null
    for (const row of el.querySelectorAll<HTMLElement>('[data-change-row]')) {
      const rect = row.getBoundingClientRect()
      if (rect.bottom > top + 1) {
        anchor.current = { id: row.getAttribute('data-change-row')!, top: rect.top - top }
        break
      }
    }
  }
  /* Back on this tab: where it was. Before the effect below, which says where it is. */
  useLayoutEffect(() => {
    if (scroller.current && memory.scroll > 0) scroller.current.scrollTop = memory.scroll
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useLayoutEffect(() => {
    const before = was.current
    was.current = order
    const el = scroller.current
    if (before !== order && before.join('\n') !== order.join('\n')) {
      const left = new Set(order)
      /* Rows that went because they were answered, and not because another kind is being looked at. */
      const known = new Set(rowsOf(all).map((p) => p.id))
      if (before.some((id) => !known.has(id))) movedUp.current = Date.now()
      const keep = anchor.current === null ? null : nextRow(before, order, anchor.current.id)
      const row = keep === null ? null : rowEl(keep)
      if (el && row && anchor.current) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.current.top
      const gone = within.current
      if (gone !== null && !left.has(gone)) {
        const active = document.activeElement
        within.current = null
        if (active === null || active === document.body || box.current?.contains(active)) {
          const next = nextRow(before, order, gone)
          if (next !== null) goTo(next)
          else {
            setCurrent(null)
            memory.at = null
            now.current.onCurrent(null)
            box.current?.querySelector<HTMLElement>('[data-changes-empty]')?.focus()
          }
        }
      }
    }
    measure()
  })
  useEffect(() => {
    const away = (event: Event) => {
      if (event.target instanceof Node && !box.current?.contains(event.target)) within.current = null
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [])

  /* ---- What a row asks ---------------------------------------------------- */

  const closeEdit = (id: string) => {
    setEditing((open) => (open === id ? null : open))
    now.current.onEdited(id)
  }
  const acts: Acts = {
    current: (id) => {
      within.current = id
      if (memory.at === id && current === id) return
      setCurrent(id)
      memory.at = id
      now.current.onCurrent(id)
    },
    answer: (id, decision, how) => {
      acts.current(id)
      if (now.current.busy || Date.now() - movedUp.current < MOVED_MS) return
      setDeleting(null)
      now.current.onAnswer(id, decision, how)
    },
    decline: (id, kind) => {
      acts.current(id)
      if (kind === 'new') {
        if (deletingNow.current !== id) return setDeleting(id)
        return acts.answer(id, 'reject', { confirm: true })
      }
      if (kind !== 'staged') return acts.answer(id, 'reject')
      if (!memory.reasons.has(id)) {
        memory.reasons.set(id, '')
        asked.current = id
        return setDeclining(new Set(memory.reasons.keys()))
      }
      const reason = memory.reasons.get(id)!.trim().slice(0, DECLINE_REASON_MAX)
      acts.answer(id, 'reject', reason ? { reason } : {})
    },
    reason: (id, text) => {
      if (text === null) memory.reasons.delete(id)
      else memory.reasons.set(id, text)
      setDeclining(new Set(memory.reasons.keys()))
      redraw((n) => n + 1)
    },
    entered: (id) => {
      if (asked.current !== id) return false
      asked.current = null
      return true
    },
    edit: (id) => {
      acts.current(id)
      if (editingNow.current === id) return closeEdit(id)
      if (editingNow.current !== null) closeEdit(editingNow.current)
      now.current.onEdit(id)
      asked.current = id
      setEditing(id)
    },
    draft: (id, text) => now.current.onDraft(id, text),
    show: (id) => {
      acts.current(id)
      now.current.onShow(id)
    },
  }
  const actsNow = useRef(acts)
  actsNow.current = acts
  const editingNow = useRef(editing)
  editingNow.current = editing
  const deletingNow = useRef(deleting)
  deletingNow.current = deleting
  /* One object for as long as the list is there, so that a row is drawn again only for what it shows. */
  const [stable] = useState<Acts>(() => ({
    current: (id) => actsNow.current.current(id),
    answer: (id, decision, how) => actsNow.current.answer(id, decision, how),
    decline: (id, kind) => actsNow.current.decline(id, kind),
    reason: (id, text) => actsNow.current.reason(id, text),
    entered: (id) => actsNow.current.entered(id),
    edit: (id) => actsNow.current.edit(id),
    draft: (id, text) => actsNow.current.draft(id, text),
    show: (id) => actsNow.current.show(id),
  }))
  /* Opened in the source, or gone: the box here is put away, with what was typed in it kept. */
  useEffect(() => {
    if (editing !== null && (props.editingInSource === editing || !order.includes(editing))) setEditing(null)
  }, [editing, props.editingInSource, order])
  useEffect(
    () => () => {
      if (editingNow.current !== null) now.current.onEdited(editingNow.current)
    },
    [],
  )
  /* A reason for what is not there any more. */
  useEffect(() => {
    const known = new Set(props.proposals.map((p) => p.id))
    for (const id of [...memory.reasons.keys()]) if (!known.has(id)) memory.reasons.delete(id)
  }, [props.proposals, memory])

  const step = (by: 1 | -1 | 'first' | 'last') => {
    const list = orderNow.current
    if (!list.length) return
    const from = at === null ? -1 : list.indexOf(at)
    const to = by === 'first' ? 0 : by === 'last' ? list.length - 1 : from === -1 ? (by === 1 ? 0 : list.length - 1) : from + by
    if (to >= 0 && to < list.length) goTo(list[to]!)
  }
  useEffect(() => {
    if (!control) return
    control.current = { step, edit: (id) => stable.edit(id) }
    return () => {
      control.current = null
    }
  })

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    /* ⌥↵, ⌥⇧↵, ⌥E and ⌥[ ] come through the page, which sends them here: a held key is one press. */
    if (event.altKey && event.repeat) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (event.altKey || event.ctrlKey || event.metaKey || !target.hasAttribute('data-change-row')) return
    const by = ({ ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' } as const)[event.key as 'ArrowDown']
    if (by === undefined) return
    event.preventDefault()
    step(by)
  }

  /* A key typed in the source beside it draws nothing here that did not change. */
  const list = useMemo(
    () =>
      drawn.map((card, i) => (
        <CardView
          key={names[i]}
          card={card}
          all={props.proposals}
          texts={props.texts}
          sectionOf={props.sectionOf}
          builds={props.builds ?? NO_BUILDS}
          drafts={props.drafts}
          mine={props.mine}
          anyway={props.anyway}
          inTab={inTab}
          at={at}
          editing={editing}
          declining={declining}
          reasons={memory.reasons}
          deleting={deleting}
          canShow={props.canShow}
          acts={stable}
        />
      )),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cards, room, props.proposals, props.texts, props.sectionOf, props.builds, props.drafts, props.drafted, props.mine, props.anyway, inTab, at, editing, declining, reasoned, deleting, props.canShow],
  )

  const shown = FILTERS.filter((one) => counts.by[one] > 0)
  const says = !props.heard
    ? 'Still asking whether a change is waiting on this paper.'
    : all.length === 0
      ? props.unread
        ? 'Nothing can be listed just now.'
        : props.outside
          ? 'No change is waiting in the files shown.'
          : 'No change is waiting on this paper.'
      : cards.length === 0 && !history
        ? 'None of these is left.'
        : null

  return (
    <div ref={box} className="flex min-h-0 min-w-0 flex-1 flex-col text-[0.75rem]" role="region" aria-label="Changes" aria-busy={props.busy} data-changes data-kehikot-find-skip="" onKeyDown={onKeyDown}>
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-b px-2 py-0.5 leading-snug">
        <span role="status" className={says !== null ? 'sr-only' : 'min-w-0 font-medium'} data-changes-count>
          {says ?? countsSaid(counts)}
        </span>
        {(shown.length > 1 || filter !== null || declined.length > 0) && (
          <span role="group" aria-label="Which changes are listed" className="flex min-w-0 flex-wrap gap-1">
            <FilterButton on={filter === null} says={`All ${counts.changes}`} name="all" onPress={() => props.onFilter(null)} />
            {FILTERS.filter((one) => counts.by[one] > 0 || filter === one).map((one) => (
              <FilterButton key={one} on={filter === one} says={`${KINDS[one]} ${counts.by[one]}`} name={one} onPress={() => props.onFilter(filter === one ? null : one)} />
            ))}
            {/* The history, out of the way: listed only when asked, never over the source (2.26.1). */}
            {(declined.length > 0 || history) && (
              <FilterButton on={history} says={`Declined ${declined.length}`} name={DECLINED} onPress={() => props.onFilter(history ? null : DECLINED)} />
            )}
          </span>
        )}
        {props.children}
      </div>
      {props.unread && (
        <p role="alert" className="shrink-0 border-b px-2 py-1 text-(--gone)" data-changes-unread>
          {props.unread}
        </p>
      )}
      {props.readOnly && (
        <p role="alert" className="shrink-0 border-b px-2 py-1 text-(--gone)" data-changes-readonly>
          {props.readOnly}
        </p>
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto [overflow-anchor:none]" onScroll={measure} data-changes-scroller>
        {says !== null && !history && (
          <p tabIndex={-1} className="text-muted-foreground p-3 outline-none" data-changes-empty>
            {says}
            {props.heard && all.length === 0 && !props.unread && props.auto ? ' Auto accept is on: changes are taken in as they arrive.' : ''}
          </p>
        )}
        {history ? (
          <DeclinedHistory list={declined} onReason={props.onReason ?? (async () => false)} sectionOf={props.sectionOf} {...(props.onShowDeclined ? { onShow: props.onShowDeclined } : {})} />
        ) : (
          <ol className="m-0 list-none p-0" data-changes-drawn={drawn.length} data-changes-of={cards.length}>
            {list}
          </ol>
        )}
      </div>
    </div>
  )
}

function FilterButton({ on, says, name, onPress }: { on: boolean; says: string; name: string; onPress(): void }) {
  return (
    <button type="button" aria-pressed={on} className="change-button" data-changes-filter={name} onClick={onPress}>
      {says}
    </button>
  )
}
