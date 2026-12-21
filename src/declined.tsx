import { useState, type KeyboardEvent } from 'react'

import { Button } from '@/components/ui/button.tsx'

import { DECLINE_REASON_MAX } from './editor/source-editor.tsx'
import type { Declined } from './use-paper.ts'

/** The Changes pane's filter that shows the history of what went without being accepted (2.26.1). */
export const DECLINED = 'declined' as const

/**
 * How long Undo is offered after Decline, in ms. Under the server's `DECLINE_UNDO_MS`
 * (`proposals.ts`), which counts from the decision and not from when the page heard of it, so an
 * Undo the page offers is one the server still takes. When it is over the agent is told.
 */
export const UNDO_SHOWN_MS = 4_500

/** Who or what ended a suggestion, in words: three different things, never all called "declined" (#72). */
export function endedBy(one: Pick<Declined, 'how'>): string {
  if (one.how === 'superseded') return 'Set aside: it overlapped a change you accepted'
  if (one.how === 'withdrawn') return 'Withdrawn by the agent'
  return 'Declined by you'
}

/** A passage on one line, cut to `room` characters. */
function short(words: string, room: number): string {
  const one = words.replace(/\s+/g, ' ').trim()
  return one.length > room ? `${one.slice(0, room - 1)}…` : one || '(nothing)'
}

/** What a decline was, in the few words the Undo line has: `main.tex: “tpyo” → “typo”`. */
export function declinedWhat(file: string, old: string, proposed: string, count: number): string {
  return `${file}: “${short(old, 40)}” → “${short(proposed, 40)}”${count > 1 ? ` and ${count - 1} more` : ''}`
}

/**
 * The one line after Decline (2.26.1): what was declined and Undo, for a few seconds, at the foot
 * of the page, covering nothing. The suggestion has already left the view; the agent that filed it
 * is told, with the reason, once this line is gone. Nothing stays: the history is under the Changes
 * pane's Declined. Text only.
 */
export function DeclineUndo({ undo, onUndo, onDone }: { undo: { ids: string[]; what: string; tells: boolean } | null; onUndo(ids: string[]): void; onDone(): void }) {
  if (!undo) return null
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 overflow-hidden border-t px-2 py-0.5 text-[0.72rem] leading-snug whitespace-nowrap"
      data-decline-undo={undo.ids.join(' ')}
    >
      <span className="min-w-0 flex-1 truncate" data-decline-undo-said>
        Declined {undo.what}.{undo.tells ? ' The agent that proposed it is told in a moment.' : ''}
      </span>
      <Button variant="outline" size="container" className="shrink-0" data-decline-undo-press onClick={() => onUndo(undo.ids)}>
        Undo
      </Button>
      <Button variant="ghost" size="container" className="shrink-0" aria-label="Close" data-decline-undo-close onClick={onDone}>
        ✕
      </Button>
    </div>
  )
}

/**
 * The history of what went without being accepted, newest first (2.26.1): declined by the person,
 * set aside because the person accepted a change to the same words, or withdrawn by the agent —
 * each said as what it was (#72). Shown only under the Changes pane's Declined, never over the
 * source, and each one folded to a line: who ended it, the file, the section and when. Open, it
 * says the passage as quoted and as proposed, the reason, and Show goes back to the passage.
 *
 * A reason can be given or changed afterwards on one the person declined; the agent that suggested
 * it is told it once and reads it in `list_proposals`.
 *
 * Everything an agent wrote and everything the person wrote is drawn as text: no markup, no link.
 */
export function DeclinedHistory({
  list,
  onReason,
  sectionOf,
  onShow,
  now = Date.now(),
}: {
  list: readonly Declined[]
  /** Save (or clear, with '') the reason on a declined suggestion; true when it was kept. */
  onReason(id: string, reason: string): Promise<boolean>
  /** The title of the section a place in a file is in, or null. */
  sectionOf?(file: string, from: number): string | null
  /** Go back to the passage it was about. */
  onShow?(file: string, from: number): void
  now?: number
}) {
  const { open, setOpen, text, setText, saving, edit, save, keys } = useReasonEditor(onReason)
  if (!list.length) return <p className="text-muted-foreground p-3" data-declined-none>Nothing declined is kept for this paper.</p>

  return (
    <ul aria-label="Not accepted" className="m-0 flex list-none flex-col p-0" data-declined>
      {list.map((one) => {
        const section = typeof one.from === 'number' ? (sectionOf?.(one.file, one.from) ?? null) : null
        const declined = (one.how ?? 'declined') === 'declined'
        return (
          <li key={one.id} className="border-b px-2 py-0.5" data-declined-item={one.id} data-declined-how={one.how ?? 'declined'}>
            <details>
              <DeclinedSummary one={one} section={section} now={now} />
              <div className="flex flex-wrap items-baseline gap-x-1.5 pt-0.5 pb-1">
                <span className="text-muted-foreground w-full min-w-0 [overflow-wrap:anywhere]" data-declined-change>
                  <del className="decoration-muted-foreground/60">{short(one.old, 400)}</del>
                  {' → '}
                  <span>{short(one.new, 400)}</span>
                </span>
                {open === one.id ? (
                  <span className="flex min-w-[12rem] flex-1 items-baseline gap-1">
                    <input
                      type="text"
                      autoFocus
                      className="cm-sugg-decline-why min-w-0 flex-1"
                      placeholder="Why? (optional)"
                      aria-label="Why it was declined (optional)"
                      maxLength={DECLINE_REASON_MAX}
                      value={text}
                      data-declined-why={one.id}
                      onChange={(event) => setText(event.target.value)}
                      onKeyDown={(event) => keys(event, one.id)}
                    />
                    <Button variant="outline" size="container" disabled={saving} onClick={() => void save(one.id)} data-declined-save>
                      Save
                    </Button>
                    <Button variant="ghost" size="container" onClick={() => setOpen(null)} data-declined-cancel>
                      Cancel
                    </Button>
                  </span>
                ) : (
                  <>
                    {!declined ? null : one.reason ? (
                      <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]" data-declined-reason>
                        “{one.reason}”
                      </span>
                    ) : (
                      <span className="text-muted-foreground italic">no reason given</span>
                    )}
                    {declined ? (
                      <Button variant="ghost" size="container" onClick={() => edit(one)} data-declined-edit>
                        {one.reason ? 'Edit reason' : 'Add reason'}
                      </Button>
                    ) : null}
                    {typeof one.from === 'number' && onShow ? (
                      <Button variant="ghost" size="container" onClick={() => onShow(one.file, one.from!)} data-declined-show>
                        Show
                      </Button>
                    ) : null}
                  </>
                )}
              </div>
            </details>
          </li>
        )
      })}
    </ul>
  )
}

/** How long ago, in the words a folded line has room for. */
function ago(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} h ago`
  return `${Math.floor(h / 24)} d ago`
}

function DeclinedSummary({ one, section, now }: { one: Declined; section: string | null; now: number }) {
  return (
    <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-1.5">
      <span className="shrink-0 font-medium" data-declined-by>
        {endedBy(one)}
      </span>
      <code className="shrink-0 font-mono">{one.file}</code>
      {section ? (
        <span className="text-muted-foreground shrink-0" data-declined-section>
          § {section}
        </span>
      ) : null}
      {one.count > 1 ? <span className="text-muted-foreground shrink-0">· {one.count} changes</span> : null}
      <span className="text-muted-foreground ml-auto shrink-0" data-declined-when>
        {ago(now - one.at)}
      </span>
    </summary>
  )
}

function useReasonEditor(onReason: (id: string, reason: string) => Promise<boolean>) {
  const [open, setOpen] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)

  const edit = (one: Declined) => {
    setOpen(one.id)
    setText(one.reason)
  }
  const save = async (id: string) => {
    if (saving) return
    setSaving(true)
    try {
      if (await onReason(id, text.trim().slice(0, DECLINE_REASON_MAX))) setOpen(null)
    } finally {
      setSaving(false)
    }
  }
  const keys = (event: KeyboardEvent<HTMLInputElement>, id: string) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void save(id)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setOpen(null)
    }
  }
  return { open, setOpen, text, setText, saving, edit, save, keys }
}
