import { LIMITS, type HeaderItemInput } from 'kehikot-module-protocol'

import type { FileTab } from './focus.ts'
import type { FileJumps } from './lib/sections.ts'

/**
 * What this page declares for the container's header (`kehikot.header`).
 *
 * The host draws these as its View, Go and Run menus, in the row a container
 * already has, so this page spends no row of its own on a toolbar: the tabs,
 * the section list, Compile, "Show in PDF", Commit, the Auto tick, the log
 * and "chapter of" are all here and none of them is drawn in the page.
 *
 * A pure function of what the page knows, so that the list is the same list
 * until something in it changes: the page declares it again only when its
 * JSON differs (`workspace.tsx`), and a keystroke changes nothing here — not
 * the pane, not the sections (those are read from the paper as it is on disk),
 * not the build.
 *
 * ## Ids
 *
 * A press comes back with an option's id, and it is judged against the list
 * as it stands NOW (`pressRefusal`), so an id only has to mean something in
 * the list it is in. Sections are `s<n>`, by their place in the paper's whole
 * section list; files are `f<n>`, by their place in what is listed; the picked
 * parts' chapters are `t<n>`; parts are `p<n>`. A path or a part's id could be
 * longer than an id may be, and these cannot.
 */

export interface HeaderState {
  tab: 'source' | 'changes' | 'pdf'
  /** How many suggestions are waiting: said on the Source option while the PDF is in front. */
  proposals: number
  /** How many changes the list of them has, out of date ones and deleted files too: said on its option while another pane is in front. */
  changes?: number
  /** The picked parts' chapters, when there is more than one to be on. */
  tabs: readonly FileTab[]
  file: string
  /** The files offered, in order. */
  listed: readonly string[]
  jumps: readonly FileJumps[]
  auto: boolean
  /** Go to the next change after answering one. */
  jump?: boolean
  /** Every change read as it would be, with nothing of what leaves. */
  clean?: boolean
  /** What the changes are compared with, in words: shown as a status line in the Suggestions group. */
  baseline?: string | null
  /** Changes found in the files or suggested that are held back as out of date (cancel only). */
  stale?: number
  /** Whole files deleted since the baseline, waiting to be accepted or restored. */
  deleted?: number
  /** Changes accepted lately that can still be cancelled: how many came from Auto accept, the newest one's file. */
  recent?: { count: number; auto: number; last: string | null; options: readonly { n: number; label: string }[] }
  /** The last run's log: whether there is one, whether it is open, and how many warnings it has. */
  log: { open: boolean; warnings: number } | null
  /** Which part the open file is the chapter of, when that can be set. */
  chapter: { parts: readonly ChapterPart[]; of: string | null } | null
  /** Whether "a part for each chapter" is offered. */
  eachOffered: boolean
  chaptersBusy: boolean
  /** Null until the server has said where the build stands. */
  engine: string | null | undefined
  compiling: boolean
  ran: { ok: boolean; ms: number; first: string | null } | null
  pages: number | null
  /** Whether there is a compiled PDF to show a line in. */
  pdf: boolean
  /** Null when the paper is in no repository; `why` is the sentence for why it cannot be committed just now, or null. */
  commit: { why: string | null; waiting?: number } | null
  /**
   * The suggestions as the person walks them. `stops` is how many there are to
   * walk (a group is one), `position` is "2 of 5" for the current one, null
   * when none is current; `editing` while the author's own text is being typed.
   */
  suggest?: {
    stops: number
    position: string | null
    editing: boolean
    busy: boolean
    noMore?: boolean
    heard?: boolean
    /** Suggestions are kept that cannot be shown: the sentence. Then none being listed is not none waiting. */
    unread?: string | null
    /** The paper would not compile with the current one; `anyway` once Accept was pressed on it. */
    breaks?: boolean
    anyway?: boolean
    /** Nor with all of them, or (`one`) one of them is known to stop it. */
    allBreaks?: 'all' | 'one' | null
  }
  /**
   * The host draws this page's footer (`footer.ts`), so what is a readout goes
   * there and not here: the compile time and pages from Compile's result, the
   * words about suggestions and a failed compile on the pane's options, the
   * warnings on the log's label, the comparison line, and Previous and Next
   * suggestion, which walk the "2 of 5" the footer reads out. False or absent
   * from a host that draws no footer: then all of that stays here, as before.
   */
  footed?: boolean
}

/** The heading the suggestion items stand under in the Run menu. */
export const SUGGESTIONS = 'Suggestions'

/**
 * A part the open file can be made the chapter of. `moves` is what choosing it
 * would do to the chapter the part already has (`moveOf` in `chapters.ts`):
 * absent or null when the part has none, or has this file.
 */
export interface ChapterPart {
  id: string
  heading: string
  moves?: { file: string; to: string | null } | null
}

/**
 * The words for a part in "chapter of": its name — and, when it already has
 * another chapter, what choosing it does to that one, BEFORE it is chosen. A
 * switch has no place for a result and a press here is not armed, so the
 * option is where a person learns that another chapter moves: it swaps with
 * this file's part, or — this file having none to give back — is left with no
 * part.
 *
 * In that order — the part, what happens, and the file last — because a host
 * draws a submenu a good deal narrower than a label may be long, and cuts what
 * does not fit off the END: what is lost first is the tail of a file's name,
 * and never the word that says a chapter is about to have no part.
 */
export function chapterOption(part: ChapterPart): string {
  const name = cut(part.heading || part.id)
  if (!part.moves) return name
  const says = part.moves.to === null ? ' · no part for ' : ' · swaps with '
  const room = LIMITS.HEADER_LABEL - says.length
  const kept = cut(name, Math.max(room - 8, 1))
  return `${kept}${says}${cut(part.moves.file.split('/').pop() || part.moves.file, room - kept.length)}`
}

/** A label no longer than a label may be, cut with an ellipsis. Never empty. */
export function cut(text: string, max: number = LIMITS.HEADER_LABEL): string {
  const flat = text.replace(/\s+/g, ' ').trim() || '—'
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

/** Two no-break spaces a level: an ordinary space at the start of a menu row is collapsed. */
const INDENT = '  '

/**
 * The places to jump to: each section, and — when more than one file is
 * offered — each file, as the row its sections stand under. As many as a go
 * item may hold; a paper with more loses its deepest headings first, so the
 * chapters are all still there.
 */
export function placesOf(listed: readonly string[], jumps: readonly FileJumps[]): { id: string; label: string }[] {
  const several = listed.length > 1
  const count = (depth: number) =>
    jumps.reduce((n, group) => n + (several || group.sections.length === 0 ? 1 : 0) + group.sections.filter((one) => one.section.level <= depth).length, 0)
  let depth = jumps.reduce((deepest, group) => Math.max(deepest, ...group.sections.map((one) => one.section.level)), 1)
  while (depth > 1 && count(depth) > LIMITS.HEADER_OPTIONS) depth -= 1
  const out: { id: string; label: string }[] = []
  for (const group of jumps) {
    const at = listed.indexOf(group.file)
    if (several) out.push({ id: `f${at}`, label: cut(group.file) })
    else if (group.sections.length === 0) out.push({ id: `f${at}`, label: cut(`Top of ${group.file}`) })
    for (const { index, section } of group.sections) {
      if (section.level > depth) continue
      const indent = INDENT.repeat(Math.max(0, section.level - 1) + (several ? 1 : 0))
      out.push({ id: `s${index}`, label: `${indent}${cut(section.title, LIMITS.HEADER_LABEL - indent.length)}` })
    }
  }
  return out.slice(0, LIMITS.HEADER_OPTIONS)
}

/** What the last run came to, in the few words a run's result has room for. */
export function resultOf(state: Pick<HeaderState, 'ran' | 'pages'>): string | null {
  const { ran } = state
  if (!ran) return null
  if (!ran.ok) return cut(ran.first ?? 'Failed', LIMITS.HEADER_RESULT)
  return cut(`${(ran.ms / 1000).toFixed(1)} s${state.pages ? ` · ${state.pages} pp.` : ''}`, LIMITS.HEADER_RESULT)
}

export function headerOf(state: HeaderState): HeaderItemInput[] {
  const items: HeaderItemInput[] = []
  const failed = state.ran ? !state.ran.ok : false
  const footed = state.footed === true

  navigation(items, state, failed, footed)
  buildActions(items, state, failed, footed)
  suggestions(items, state, footed)
  paperActions(items, state, footed)
  return items
}

function navigation(items: HeaderItemInput[], state: HeaderState, failed: boolean, footed: boolean) {
  items.push({
    kind: 'switch',
    id: 'pane',
    label: 'Pane',
    value: state.tab,
    options: [
      { id: 'source', label: !footed && state.tab === 'pdf' && state.proposals ? `Source · ${state.proposals} suggested` : 'Source' },
      /* Every change waiting, in one list (2.26.0). */
      { id: 'changes', label: !footed && state.tab !== 'changes' && state.changes ? `Changes · ${state.changes}` : 'Changes' },
      /* Choosing it shows the caret's line there: what "Show in PDF" did. */
      { id: 'pdf', label: !footed && failed ? 'PDF · the last compile failed' : 'PDF' },
    ],
  })

  if (state.tabs.length > 1 && state.tabs.length <= LIMITS.HEADER_OPTIONS) {
    const on = state.tabs.findIndex((one) => one.file === state.file)
    if (on >= 0) {
      items.push({
        kind: 'switch',
        id: 'file',
        label: 'File of the picked parts',
        icon: 'file-text',
        value: `t${on}`,
        options: state.tabs.map((one, i) => ({ id: `t${i}`, label: cut(one.label) })),
      })
    }
  }

  if (state.chapter && state.chapter.parts.length < LIMITS.HEADER_OPTIONS && !state.chaptersBusy) {
    const on = state.chapter.parts.findIndex((part) => part.id === state.chapter!.of)
    items.push({
      kind: 'switch',
      id: 'chapter',
      label: cut(`${state.file.split('/').pop() ?? state.file} is the chapter of`),
      icon: 'book-open',
      value: on >= 0 ? `p${on}` : 'none',
      options: [{ id: 'none', label: 'no part' }, ...state.chapter.parts.map((part, i) => ({ id: `p${i}`, label: chapterOption(part) }))],
    })
  }

  /* Person-only, like the tick it was: it says nothing about agents, so none can set it. */
  items.push({ kind: 'toggle', id: 'auto', label: 'Auto accept changes', checked: state.auto })
  /* Nothing to do while changes are taken in as they arrive: said in the label, and a press is answered with the reason. */
  items.push({
    kind: 'toggle',
    id: 'jump',
    label: state.auto ? 'Jump to next change · idle, Auto accept is on' : 'Jump to next change',
    checked: state.jump !== false,
  })
  /* For reading only: what a change removes is not shown while it is on. */
  if (state.clean !== undefined) items.push({ kind: 'toggle', id: 'clean', label: 'Show changes as suggested', checked: state.clean })
  if (state.log) {
    const n = state.log.warnings
    items.push({ kind: 'toggle', id: 'log', label: n && !footed ? `Compile log · ${n} warning${n === 1 ? '' : 's'}` : 'Compile log', checked: state.log.open })
  }

  const places = placesOf(state.listed, state.jumps)
  if (places.length) items.push({ kind: 'go', id: 'section', label: state.listed.length > 1 ? 'Files and sections' : 'Sections', icon: 'list-tree', options: places })
}

function buildActions(items: HeaderItemInput[], state: HeaderState, failed: boolean, footed: boolean) {
  if (state.engine !== undefined) {
    items.push({
      kind: 'run',
      id: 'compile',
      label: 'Compile',
      icon: 'play',
      agents: true,
      state: state.compiling ? 'busy' : failed ? 'failed' : 'idle',
      result: footed ? null : resultOf(state),
      disabled: state.engine ? null : 'No LaTeX engine is installed on this machine yet; the PDF pane offers one.',
    })
  }
  /* The PDF option of the pane switch does this too, once: a switch already on
     PDF — as it stays, side by side in a wide container — cannot be pressed
     again, and this can. */
  items.push({
    kind: 'run',
    id: 'reveal',
    label: 'Show this line in the PDF',
    icon: 'search',
    disabled: state.pdf ? null : 'There is no compiled PDF yet to show this in.',
  })
  if (state.commit) {
    items.push({
      kind: 'run',
      id: 'commit',
      /* What the host asks before it commits says nothing of what is left out, so the label does. */
      label: state.commit.waiting ? cut(`Commit · ${state.commit.waiting} still to review, not included`) : 'Commit',
      icon: 'git-commit-horizontal',
      confirm: true,
      disabled: state.commit.why === null ? null : cut(state.commit.why, LIMITS.REASON),
    })
  }
}

function suggestions(items: HeaderItemInput[], state: HeaderState, footed: boolean) {
  if (state.suggest) {
    const q = state.suggest
    /* Until the page has heard its server's list, it does not know that none is waiting (#88). */
    const none = q.heard === false ? 'Still asking whether a suggestion is waiting on this paper.' : q.unread ? cut(q.unread, LIMITS.REASON) : 'No suggestion is waiting on this paper.'
    const noCurrent = 'Put the caret in a marked passage, or press Next suggestion, to choose which one.'
    const move = (id: string, label: string, icon: string, shortcut: string): HeaderItemInput =>
      ({
        kind: 'run',
        id,
        label: cut(q.position ? `${label} · ${q.position}` : q.stops ? `${label} · ${q.stops} waiting` : label),
        ...(id === 'sg-next' && q.noMore ? { result: 'No more changes' } : {}),
        icon,
        shortcut,
        group: SUGGESTIONS,
        disabled: q.stops ? null : none,
        pinned: true,
      }) as HeaderItemInput
    const act = (id: string, label: string, icon: string, shortcut: string, extra: Partial<{ disabled: string | null }> = {}) =>
      ({
        kind: 'run',
        id,
        label,
        icon,
        shortcut,
        group: SUGGESTIONS,
        disabled: !q.stops ? none : q.busy ? 'Another suggestion is being answered.' : q.position === null ? noCurrent : null,
        ...extra,
        /* Accept and Reject are on the suggestion's own tag ("Accept change",
           "Cancel change"), so the frame pins only the walk; these stay in the
           Run menu, with their keys. */
        ...(id === 'sg-accept' && q.busy ? { state: 'busy' } : {}),
      }) as HeaderItemInput
    if (!footed) items.push(move('sg-prev', 'Previous suggestion', 'chevron-left', '⌥['), move('sg-next', 'Next suggestion', 'chevron-right', '⌥]'))
    items.push(
      /* Accept says so, and the second press is named for what it does (#90). */
      act('sg-accept', q.anyway ? 'Accept anyway · would not compile' : q.editing ? 'Accept my version' : q.breaks ? 'Accept suggestion · would not compile' : 'Accept suggestion', 'check', '⌥↵'),
      act('sg-reject', 'Reject suggestion', 'x', '⌥⇧↵'),
      act('sg-edit', q.editing ? 'Stop editing suggestion' : 'Edit suggestion', 'pencil', '⌥E'),
    )
    if (q.stops > 1) {
      items.push({
        kind: 'run',
        id: 'sg-all',
        /* Armed by the host before it runs (`confirm`): the second press it asks for is the one that accepts it anyway. */
        label: cut(
          q.allBreaks === 'all'
            ? `Accept all ${q.stops} anyway · would not compile`
            : q.allBreaks === 'one'
              ? `Accept all ${q.stops} anyway · one would not compile`
              : `Accept all ${q.stops} suggestions`,
        ),
        group: SUGGESTIONS,
        confirm: true,
        disabled: q.busy ? 'Another suggestion is being answered.' : null,
      })
    }
  }
}

function paperActions(items: HeaderItemInput[], state: HeaderState, footed: boolean) {
  if (state.baseline && !footed) {
    items.push({
      kind: 'run',
      id: 'sg-baseline',
      label: cut(state.baseline.startsWith('compared') ? `Changes ${state.baseline}` : state.baseline),
      group: SUGGESTIONS,
      disabled: cut(state.baseline, LIMITS.REASON),
    })
  }
  if (state.stale) {
    items.push({
      kind: 'run',
      id: 'sg-stale',
      /* The count is a readout: the footer's `out-of-date` says it where there is one. */
      label: footed ? 'Cancel out-of-date suggestions' : cut(`${state.stale} out of date · cancel ${state.stale === 1 ? 'it' : 'them'}`),
      group: SUGGESTIONS,
      confirm: true,
      disabled: state.suggest?.busy ? 'Another change is being answered.' : null,
    })
  }
  if (state.deleted) {
    items.push(
      {
        kind: 'run',
        id: 'sg-deleted-accept',
        label: cut(`Accept ${state.deleted} deleted file${state.deleted === 1 ? '' : 's'}`),
        group: SUGGESTIONS,
        confirm: true,
        disabled: state.suggest?.busy ? 'Another change is being answered.' : null,
      },
      {
        kind: 'run',
        id: 'sg-deleted-restore',
        label: cut(`Restore ${state.deleted} deleted file${state.deleted === 1 ? '' : 's'}`),
        group: SUGGESTIONS,
        confirm: true,
        disabled: state.suggest?.busy ? 'Another change is being answered.' : null,
      },
    )
  }
  if (state.recent && state.recent.count) {
    items.push({
      kind: 'run',
      id: 'ac-undo',
      label: cut(
        state.recent.auto && !footed
          ? `${state.recent.auto} accepted automatically · cancel the last`
          : `Cancel the last accepted change${state.recent.last ? ` · ${state.recent.last}` : ''}`,
      ),
      icon: 'undo',
      group: SUGGESTIONS,
      confirm: true,
    })
    if (state.recent.options.length && state.recent.options.length <= LIMITS.HEADER_OPTIONS) {
      items.push({
        kind: 'go',
        id: 'accepted',
        /* The count is a readout: the footer's `accepted` says it where there is one. */
        label: footed ? 'Accepted changes' : cut(`Accepted changes · ${state.recent.count}`),
        group: SUGGESTIONS,
        options: state.recent.options.map((one) => ({ id: `a${one.n}`, label: cut(one.label) })),
      })
    }
  }
  if (state.eachOffered) {
    items.push({
      kind: 'run',
      id: 'parts-each',
      label: 'A part for each chapter',
      disabled: state.chaptersBusy ? 'The parts are being added.' : null,
    })
  }
}
