import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { rewrapped } from '../latex/changes.ts'
import type { Proposal } from '../latex/propose.ts'
import { declinedWith, heldBackSaid, movedIn, outOfDateSaid, rowOf, sizeSaid, type Card, type Change, type Row, type Text } from './change-list.ts'
import { DRAWN, diffClass, piecesOf, segmentsOf, unseen, type Piece } from './editor/drawn.ts'
import { DECLINE_REASON_MAX } from './editor/source-editor.tsx'
import type { AnswerHow } from './changes-pane.tsx'


export interface Acts {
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

export function CardView({ card, ...shared }: Shared & { card: Card }) {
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
export const NO_BUILDS: Readonly<Record<string, string>> = {}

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
      <RowActions {...props} />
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

function RowActions(props: RowProps) {
  const { row, acts } = props
  const { p } = row
  const kind = p.kind ?? 'staged'
  const about = aboutOf(p)
  const breaks = p.check?.state === 'breaks'
  const tabIndex = props.tab ? 0 : -1
  return (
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
  )
}
