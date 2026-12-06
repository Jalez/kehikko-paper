import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react'

import { rewrapped } from '../latex/changes.ts'
import type { Proposal } from '../latex/propose.ts'
import {
  countsOf,
  countsSaid,
  declinedWith,
  FILTERS,
  filtered,
  heldBackSaid,
  movedIn,
  nextRow,
  outOfDateSaid,
  rowOf,
  rowsOf,
  sizeSaid,
  type Card,
  type Change,
  type Filter,
  type Row,
  type Text,
} from './change-list.ts'
import { DECLINED, DeclinedHistory } from './declined.tsx'
import { DRAWN, diffClass, piecesOf, segmentsOf, unseen, type Piece } from './editor/drawn.ts'
import { DECLINE_REASON_MAX } from './editor/source-editor.tsx'
import type { Declined } from './use-paper.ts'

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

interface Acts {
  current(id: string): void
  answer(id: string, decision: 'accept' | 'reject', how?: AnswerHow): void
  decline(id: string, kind: NonNullable<Proposal['kind']>): void
  reason(id: string, text: string | null): void
  /** Whether a row's field is there because it was just asked for. Once. */
  entered(id: string): boolean
  edit(id: string): void
  draft(id: string, text: string): void
  show(id: string): void
}

interface Shared {
  all: readonly Proposal[]
  texts: ReadonlyMap<string, Text>
  sectionOf(file: string, byte: number): string | null
  builds: Readonly<Record<string, string>>
  drafts: Map<string, string>
  mine: ReadonlySet<string>
  anyway: string | null
  inTab: string | null
  at: string | null
  editing: string | null
  declining: ReadonlySet<string>
  reasons: Map<string, string>
  deleting: string | null
  canShow(p: Proposal): boolean
  acts: Acts
}

function CardView({ card, ...shared }: Shared & { card: Card }) {
  const versions = card.changes.length
  return (
    <li className="change-card" data-change-card={card.key}>
      {versions > 1 && (
        <p className="px-2 pt-1" data-change-versions={versions}>
          <strong>{versions} versions of the same words.</strong>{' '}
          <span className="text-muted-foreground">Accepting one sets aside those that touch the words it changes. Declining one declines all that share its words.</span>
        </p>
      )}
      {card.changes.map((change, i) => (
        <ChangeView key={change.key} change={change} nth={versions > 1 ? i + 1 : null} versions={versions} {...shared} />
      ))}
    </li>
  )
}

/** What each row is compared by: everything it draws from the change. */
const sigOf = (row: Row, rest: readonly unknown[]): string => {
  const { check, at, why, by, held, kind, revisions, adjusted, file, id, asked } = row.p
  return JSON.stringify([id, file, kind, at, why, by, held, revisions, adjusted, asked === undefined, check, row.here, row.other, row.where, row.line, row.lead, row.tail, rest])
}

function piecesFor(row: Row): { pieces: Piece[]; wraps: 'also' | 'only' | null } {
  const segments = segmentsOf(row.side, row.here, row.other, row.where)
  return { pieces: piecesOf(row.side, segments), wraps: rewrapped(segments) }
}

function ChangeView({ change, nth, versions, ...shared }: Shared & { change: Change; nth: number | null; versions: number }) {
  const { members } = change
  const lead = members[0]!
  const places = members.length
  const rows = members.map((p) => rowOf(p, shared.texts.get(p.file) ?? null))
  const moveKey = places > 1 ? JSON.stringify(rows.map((row) => [row.here, row.other])) : ''
  const moved = useMemo(
    () => (places > 1 ? movedIn(rows.map((row) => piecesFor(row).pieces)) : NOT_MOVED),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [moveKey],
  )
  const with_ = declinedWith(shared.all, lead)
  const others = new Set(with_.filter((p) => !members.includes(p)).map((p) => (p.group ? `g:${p.group}` : `p:${p.id}`))).size
  const accept = acceptSaid(change, versions)
  const decline = declineSaid(change, others)
  const held = heldBackSaid(change)
  const kind = lead.kind ?? 'staged'
  const inTab = members.some((m) => m.id === shared.inTab)
  const mine = members.some((m) => shared.mine.has(m.id))
  const about = aboutOf(lead)
  const breaks = lead.check?.state === 'breaks'
  const anyway = breaks && members.some((m) => m.id === shared.anyway)
  return (
    <div className={nth !== null ? 'change-version' : undefined} data-change={change.key} data-change-kind={change.kind}>
      {nth !== null && places === 1 && <p className="text-muted-foreground px-2 pt-1">Version {nth} of {versions}</p>}
      {places > 1 && (
        <div className="px-2 pt-1" data-change-group={places}>
          <p>
            <strong>
              {nth !== null ? `Version ${nth} of ${versions}: 1` : '1'} change in {places} places
            </strong>
            {lead.why ? <> — <bdi className="change-words">{lead.why}</bdi></> : null}
            {kind === 'staged' ? <> (<bdi>{lead.by}</bdi>)</> : null}. {kind === 'staged' ? 'They are answered together.' : 'Changed in the files together, and answered together.'}
          </p>
          <div className="change-buttons">
            <AcceptButtons id={lead.id} says={accept} mine={mine} breaks={breaks} anyway={anyway} held={held !== null} about={about} tab={inTab} acts={shared.acts} />
            <button type="button" className="change-button change-decline" tabIndex={inTab ? 0 : -1} aria-label={`${decline}: ${about}`} data-change-decline-group onClick={() => shared.acts.decline(lead.id, kind)}>
              <span aria-hidden="true">✕ </span>
              {decline}
            </button>
          </div>
        </div>
      )}
      {rows.map((row, i) => {
        const { p } = row
        const text = shared.texts.get(p.file)
        const section = text && row.line !== null ? shared.sectionOf(p.file, p.from) : null
        const build = shared.builds[p.file] ?? null
        const rest = [nth, versions, places, i, moved.get(i), accept, decline, held, section, shared.canShow(p), lead.why, build]
        return (
          <RowView
            key={p.id}
            sig={sigOf(row, rest)}
            row={row}
            section={section}
            build={build}
            place={places > 1 ? { n: i + 1, of: places } : null}
            whyOnce={places > 1 && p.why === lead.why}
            moved={moved.get(i) ?? null}
            accept={accept}
            decline={decline}
            held={held}
            canShow={shared.canShow(p)}
            mineText={shared.mine.has(p.id) ? (shared.drafts.get(p.id) ?? null) : null}
            mine={mine}
            anyway={anyway}
            tab={shared.inTab === p.id}
            current={shared.at === p.id}
            editing={shared.editing === p.id}
            draft={shared.editing === p.id ? (shared.drafts.get(p.id) ?? null) : null}
            reason={shared.declining.has(p.id) ? (shared.reasons.get(p.id) ?? '') : null}
            deleting={shared.deleting === p.id}
            acts={shared.acts}
          />
        )
      })}
    </div>
  )
}

const NOT_MOVED: ReturnType<typeof movedIn> = new Map()
const NO_BUILDS: Readonly<Record<string, string>> = {}

/** What a row says of a file of another build (#71): which build, and that the PDF on show does not print it. */
export function buildSaid(file: string, root: string): string {
  return file === root
    ? `${file} is another build of this paper; the PDF shown is main.tex's and does not print it.`
    : `Of another build: ${root} uses ${file}, main.tex does not, so it is not in the PDF shown.`
}

/** A few words of what it is about, for the names of its buttons. */
const aboutOf = (p: Proposal) => (p.why.trim().split(/\s+/).slice(0, 6).join(' ') || `change in ${p.file}`).slice(0, 80)

function acceptSaid(change: Change, versions: number): string {
  const kind = change.members[0]!.kind ?? 'staged'
  if (kind === 'deleted') return 'Accept deletion'
  if (kind === 'new') return 'Accept file'
  if (change.members.length > 1) return `Accept all ${change.members.length}`
  return versions > 1 ? 'Accept this version' : 'Accept'
}

function declineSaid(change: Change, others: number): string {
  const kind = change.members[0]!.kind ?? 'staged'
  if (kind === 'deleted') return 'Restore file'
  if (kind === 'new') return 'Delete file'
  const word = kind === 'staged' ? 'Decline' : 'Cancel'
  if (others > 0) return `${word} all ${others + 1} versions`
  if (change.members.length > 1) return `${word} all ${change.members.length}`
  return kind === 'staged' ? 'Decline' : 'Cancel change'
}

function AcceptButtons({ id, says, mine, breaks, anyway, held, about, tab, acts }: { id: string; says: string; mine: boolean; breaks: boolean; anyway: boolean; held: boolean; about: string; tab: boolean; acts: Acts }) {
  const plain = mine ? `${says} as suggested` : says
  const words = anyway ? `${says} anyway` : breaks ? `${plain} (would not compile)` : plain
  return (
    <>
      <button
        type="button"
        className={`change-button ${breaks ? 'change-decline' : 'change-accept'}`}
        tabIndex={tab ? 0 : -1}
        disabled={held}
        aria-label={`${words}: ${about}`}
        data-change-accept={id}
        onClick={() => acts.answer(id, 'accept', mine ? { asFiled: true } : {})}
      >
        <span aria-hidden="true">✓ </span>
        {words}
      </button>
      {mine && !held && (
        <button type="button" className="change-button change-accept" tabIndex={tab ? 0 : -1} aria-label={`Accept my version: ${about}`} data-change-mine={id} onClick={() => acts.answer(id, 'accept')}>
          <span aria-hidden="true">✎ </span>
          Accept my version
        </button>
      )}
    </>
  )
}

interface RowProps {
  /** Everything the row draws from the change, as one string: it is drawn again when that differs. */
  sig: string
  row: Row
  section: string | null
  /** The root of the other build the file is of (`main_tuni.tex`), or null for a file of `main.tex`'s. */
  build: string | null
  place: { n: number; of: number } | null
  /** The reason is the whole change's, and said over it. */
  whyOnce: boolean
  moved: 'from' | 'to' | 'both' | null
  accept: string
  decline: string
  held: string | null
  canShow: boolean
  mineText: string | null
  mine: boolean
  anyway: boolean
  tab: boolean
  current: boolean
  editing: boolean
  draft: string | null
  reason: string | null
  deleting: boolean
  acts: Acts
}

const COMPARED = ['sig', 'mineText', 'mine', 'anyway', 'tab', 'current', 'editing', 'draft', 'reason', 'deleting', 'acts'] as const

const RowView = memo(function RowView(props: RowProps) {
  const { row, place, acts, mineText } = props
  const { p } = row
  const kind = p.kind ?? 'staged'
  const { pieces, wraps } = piecesFor(row)
  const about = aboutOf(p)
  const breaks = p.check?.state === 'breaks'
  const stale = outOfDateSaid(p)
  const size = sizeSaid(pieces)
  const tabIndex = props.tab ? 0 : -1
  const moved = props.moved === null ? null : props.moved === 'from' ? 'text moves from here' : props.moved === 'to' ? 'text moves to here' : 'text moves from and to here'
  const where = [p.file, props.section, row.line === null ? null : `line ${row.line}`].filter(Boolean).join(', ')
  return (
    <div
      className="change-row"
      role="group"
      tabIndex={tabIndex}
      aria-label={`${kind === 'staged' ? (p.held ? 'Out of date suggestion' : 'Suggestion') : 'Change in the files'}${place ? `, place ${place.n} of ${place.of}` : ''}: ${where}`}
      aria-current={props.current ? 'true' : undefined}
      data-change-row={p.id}
      onFocus={() => acts.current(p.id)}
      onPointerDown={() => acts.current(p.id)}
    >
      <p className="change-where">
        <bdi className="font-mono">{p.file}</bdi>
        {props.section ? <span> › <bdi>{props.section}</bdi></span> : null}
        {row.line !== null ? <span> · line {row.line}</span> : null}
        {place ? <span> · place {place.n} of {place.of}</span> : null}
        {kind === 'disk' ? <span> · changed on disk{timeOf(p.at)}</span> : kind === 'new' ? <span> · new file</span> : kind === 'deleted' ? <span> · deleted file</span> : null}
        {moved ? <span data-change-moved={props.moved}> · {moved}</span> : null}
      </p>
      {props.build !== null && (
        <p className="text-muted-foreground" data-change-build={props.build}>
          {buildSaid(p.file, props.build)}
        </p>
      )}
      {stale && (
        <p className="text-(--gone)" data-change-stale>
          {stale}
        </p>
      )}
      {kind === 'deleted' ? (
        <p>The whole file is gone. Accept leaves it out of the paper; Restore file puts it back.</p>
      ) : kind === 'new' && !row.here ? (
        <p>A file the paper did not have.</p>
      ) : (
        <Diff pieces={pieces} lead={row.lead} tail={row.tail} whole={kind === 'new'} />
      )}
      {mineText !== null && !props.editing && (
        <div data-change-own>
          <p className="text-muted-foreground">With your words:</p>
          <Diff pieces={piecesOf('staged', segmentsOf('staged', row.here, mineText.replace(/\r\n/g, '\n'), row.where))} lead="" tail="" />
        </div>
      )}
      {props.editing && <EditBox p={p} text={props.draft ?? row.other} held={props.held !== null} acts={acts} />}
      <p className="text-muted-foreground change-notes">
        {size && <span data-change-size>{size}</span>}
        {wraps === 'also' && <span>its lines are broken elsewhere too</span>}
        {kind === 'staged' && <span><bdi data-change-by>{p.by}</bdi></span>}
        {p.revisions ? <span>{p.revisions > 1 ? `revised ${p.revisions}×` : 'revised'}</span> : null}
        {p.adjusted ? <span>adjusted</span> : null}
        {p.check && (
          <span className={breaks ? 'text-(--gone)' : undefined} data-change-check={p.check.state}>
            {props.anyway ? 'Not accepted yet. ' : ''}
            <bdi>{p.check.says}</bdi>
          </span>
        )}
      </p>
      {p.why && !props.whyOnce && (
        <p className="change-words" data-change-why>
          <bdi>{p.why}</bdi>
        </p>
      )}
      {props.held && <p className="text-muted-foreground" data-change-held>{props.held}</p>}
      <div className="change-buttons">
        <AcceptButtons id={p.id} says={props.accept} mine={props.mine} breaks={breaks} anyway={props.anyway} held={props.held !== null} about={about} tab={props.tab} acts={acts} />
        <button
          type="button"
          className="change-button change-decline"
          tabIndex={tabIndex}
          aria-label={`${props.deleting ? 'Delete this file? Press again' : props.decline}: ${about}`}
          aria-expanded={kind === 'staged' ? props.reason !== null : undefined}
          data-change-decline={p.id}
          onClick={() => acts.decline(p.id, kind)}
        >
          <span aria-hidden="true">✕ </span>
          {props.deleting ? 'Delete this file? Press again' : props.decline}
        </button>
        {kind === 'staged' && p.asked && props.held === null && (
          <button type="button" className="change-button" tabIndex={tabIndex} aria-label={`${props.editing ? 'Close the box' : 'Edit'}: ${about}`} aria-pressed={props.editing} data-change-edit={p.id} onClick={() => acts.edit(p.id)}>
            {props.editing ? 'Close' : 'Edit'}
          </button>
        )}
        {props.canShow && (
          <button type="button" className="change-button" tabIndex={tabIndex} aria-label={`Show in the source: ${about}`} data-change-show={p.id} onClick={() => acts.show(p.id)}>
            Show in the source
          </button>
        )}
      </div>
      {props.reason !== null && <DeclineForm id={p.id} text={props.reason} says={props.decline} acts={acts} />}
    </div>
  )
}, (a, b) => COMPARED.every((key) => a[key] === b[key]))

const timeOf = (at: number): string => {
  const when = new Date(at)
  return Number.isNaN(when.getTime()) ? '' : ` ${when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
}

/** More of the same than this is folded to its ends, which a press unfolds. What leaves and what comes never is. */
const LONG_SAME = 600
const ENDS = 160
/** Of a whole new file, this much is there at once. */
const LONG_FILE = 3000

function cutAt(text: string, at: number): number {
  return /[\udc00-\udfff]/.test(text[at] ?? '') && /[\ud800-\udbff]/.test(text[at - 1] ?? '') ? at - 1 : at
}

function Diff({ pieces, lead, tail, whole }: { pieces: readonly Piece[]; lead: string; tail: string; whole?: boolean }) {
  return (
    <div className="change-diff" data-change-diff>
      {lead && <span className="change-around">{lead}</span>}
      {pieces.map((one, i) => (
        <PieceView key={i} piece={one} whole={whole === true} />
      ))}
      {tail && <span className="change-around">{tail}</span>}
    </div>
  )
}

function PieceView({ piece, whole }: { piece: Piece; whole: boolean }) {
  const [open, setOpen] = useState(false)
  const { how, text } = piece
  const fold = (head: number, foot: number, what: string) => {
    const a = cutAt(text, head)
    const b = cutAt(text, text.length - foot)
    return [
      text.slice(0, a),
      <button key="more" type="button" className="change-button" data-change-unfold onClick={() => setOpen(true)}>
        … {b - a} {what} …
      </button>,
      foot ? text.slice(b) : '',
    ]
  }
  if (how === 'same') return <span>{!open && text.length > LONG_SAME ? fold(ENDS, ENDS, 'unchanged characters') : text}</span>
  const Tag = DRAWN[how].tag
  const sign = unseen(text)
  return (
    <Tag className={diffClass(how, piece.beside)} aria-roledescription={DRAWN[how].says}>
      {sign ? sign + (text.includes('\n') ? '\n' : '') : whole && !open && text.length > LONG_FILE ? fold(LONG_FILE, 0, 'more characters') : text}
    </Tag>
  )
}

function EditBox({ p, text, held, acts }: { p: Proposal; text: string; held: boolean; acts: Acts }) {
  const area = useRef<HTMLTextAreaElement>(null)
  const grow = () => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight + 2, 480)}px`
  }
  useLayoutEffect(() => {
    grow()
    if (acts.entered(p.id)) area.current?.focus()
  }, [])
  return (
    <textarea
      ref={area}
      className="cm-sugg-edit font-mono"
      aria-label="Proposed text, editable"
      data-change-box={p.id}
      value={text}
      rows={Math.min(10, Math.max(1, text.split('\n').length))}
      onChange={(event) => {
        acts.draft(p.id, event.target.value)
        grow()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.repeat) {
          event.preventDefault()
          if (!held) acts.answer(p.id, 'accept')
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          const row = event.currentTarget.closest<HTMLElement>('[data-change-row]')
          acts.edit(p.id)
          row?.focus({ preventScroll: true })
        }
      }}
    />
  )
}

function DeclineForm({ id, text, says, acts }: { id: string; text: string; says: string; acts: Acts }) {
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (acts.entered(id)) field.current?.focus()
  }, [id, acts])
  const back = () => {
    const row = field.current?.closest<HTMLElement>('[data-change-row]')
    acts.reason(id, null)
    row?.focus({ preventScroll: true })
  }
  return (
    <span className="cm-sugg-decline" data-change-declining={id}>
      <input
        ref={field}
        type="text"
        className="cm-sugg-why cm-sugg-decline-why"
        placeholder="Why? (optional) — Enter declines"
        aria-label="Why decline this change? (optional; Enter declines)"
        maxLength={DECLINE_REASON_MAX}
        value={text}
        data-change-reason={id}
        onChange={(event) => acts.reason(id, event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.repeat && !event.nativeEvent.isComposing) {
            event.preventDefault()
            acts.decline(id, 'staged')
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            back()
          }
        }}
      />
      <button type="button" className="change-button change-decline" aria-label={text.trim() ? `${says} with reason` : says} data-change-decline-submit onClick={() => acts.decline(id, 'staged')}>
        {text.trim() ? 'Decline with reason' : 'Decline'}
      </button>
      <button type="button" className="change-button" title="Close this and decline nothing — Escape" data-change-decline-back onClick={back}>
        Back
      </button>
    </span>
  )
}
