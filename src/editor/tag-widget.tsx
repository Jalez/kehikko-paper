import { WidgetType } from '@codemirror/view'
import { type InlineSuggestion, type Suggesting, DECLINE_REASON_MAX, decliningNow, hasMine, paintMine, paintCheck } from './suggestion-widgets.tsx'


/** The tag whose Accept had the focus when it was about to be drawn anew. */
let refocus: string | null = null

export class TagWidget extends WidgetType {
  constructor(
    readonly one: InlineSuggestion,
    readonly on: Suggesting,
    /** The one at the start of a passage too long for its end to be in sight: the buttons and nothing else. */
    readonly start = false,
  ) {
    super()
  }
  eq(other: TagWidget): boolean {
    const a = this.one
    const b = other.one
    return (
      this.start === other.start && a.place === b.place && a.mine === b.mine && a.key === b.key &&
      a.check?.state === b.check?.state && a.check?.says === b.check?.says && a.anyway === b.anyway &&
      a.id === b.id && a.after === b.after && a.current === b.current && a.armed === b.armed && a.why === b.why &&
      a.revisions === b.revisions && a.count === b.count && a.editing === b.editing && a.held === b.held &&
      a.adjusted === b.adjusted && a.kind === b.kind && a.found === b.found && a.versions === b.versions && a.version === b.version &&
      a.noEdit === b.noEdit && a.wraps === b.wraps
    )
  }
  /* A tag whose reason changed is patched, not rebuilt: a field the person is
     typing in must not be replaced under their hands by their own save. */
  updateDOM(dom: HTMLElement): boolean {
    const kept = this.patched(dom)
    /* Drawn anew under a key press on Accept (which asks for a second one): the new button has the focus. */
    const at = document.activeElement
    refocus = !kept && at instanceof HTMLElement && at.matches('[data-sugg-answer="accept"]') && dom.contains(at) ? `${this.one.id}|${this.start}` : null
    return kept
  }
  private patched(dom: HTMLElement): boolean {
    /* Only whether it compiles is news: said on the tag as it stands, whatever is open in it. */
    if (dom.getAttribute('data-sugg-rest') === this.rest()) {
      paintCheck(dom, this.one)
      paintMine(dom, hasMine(this.on, this.one))
      return true
    }
    const field = dom.querySelector<HTMLInputElement>('input.cm-sugg-why-edit')
    const here = this.one
    if (!field || dom.getAttribute('data-sugg-tag') !== here.id) return false
    if (dom.classList.contains('cm-sugg-armed') !== here.armed || dom.classList.contains('cm-sugg-current') !== here.current) return false
    const anew = dom.getAttribute('data-sugg-state') !== this.state()
    if (anew) return false
    if (document.activeElement !== field && field.value !== here.why) field.value = here.why
    paintCheck(dom, here)
    paintMine(dom, hasMine(this.on, here))
    return true
  }
  /** Everything a tag is drawn from but whether it compiles. */
  private rest(): string {
    const { check: _check, anyway: _anyway, from: _from, to: _to, ...rest } = this.one
    return JSON.stringify([this.start, rest])
  }
  private state(): string {
    const { one } = this
    return `${one.after}|${one.held ?? ''}|${one.adjusted}|${one.count}|${one.place ?? ''}|${one.revisions}|${one.kind}|${one.editing}|${one.mine ?? ''}|${one.key}|${this.start}`
  }
  toDOM(): HTMLElement {
    const { one, on, start } = this
    const again = refocus === `${one.id}|${start}`
    refocus = null
    const openKey = start ? `${one.id}\0start` : one.id
    const tag = document.createElement('span')
    tag.className = `cm-sugg-tag${one.current ? ' cm-sugg-current' : ''}${one.armed ? ' cm-sugg-armed' : ''}`
    tag.setAttribute('data-sugg-tag', one.id)
    tag.setAttribute('data-sugg-key', one.key)
    tag.setAttribute('data-sugg-kind', one.kind)
    tag.setAttribute('data-sugg-state', this.state())
    tag.setAttribute('data-sugg-rest', this.rest())
    const controls = document.createElement('span')
    controls.className = 'cm-sugg-controls'
    /* The author's own words for it, in a box in its place. A change already in the file is edited where it stands. */
    if (one.kind === 'staged' && !one.held && !one.noEdit) {
      const edit = document.createElement('button')
      edit.type = 'button'
      edit.className = 'cm-sugg-toggle'
      edit.setAttribute('data-sugg-open', one.id)
      edit.textContent = one.after ? 'Close' : 'Edit'
      edit.title = one.after ? 'Close the box: what was typed is kept' : 'Edit the new text before you accept it'
      edit.setAttribute('aria-label', `${one.after ? 'Close the box' : 'Edit'}: ${(one.why.trim().split(/\s+/).slice(0, 6).join(' ') || 'change').slice(0, 60)}`)
      edit.setAttribute('aria-pressed', String(one.after))
      edit.addEventListener('mousedown', (event) => event.preventDefault())
      edit.addEventListener('click', () => (one.after ? on.close(one.id) : on.edit?.(one.id)))
      controls.append(edit)
    }
    if ((one.versions ?? 0) > 1) {
      const other = document.createElement('button')
      other.type = 'button'
      other.className = 'cm-sugg-toggle cm-sugg-version'
      other.setAttribute('data-sugg-version', '')
      other.textContent = `Other version \u00b7 ${one.version ?? 1} of ${one.versions}`
      other.title = 'Several versions are about these words: Accept takes the one shown and the others go with it; Cancel cancels them all'
      other.addEventListener('mousedown', (event) => event.preventDefault())
      other.addEventListener('click', () => on.version(one.key))
      controls.append(other)
    }
    tag.append(controls)
    /* Answering THIS change (its group as one): the same function the
       header's Accept and Reject run, so there is one code path. The words
       carry the meaning; the colour only agrees with them. */
    const about = (one.why.trim().split(/\s+/).slice(0, 6).join(' ') || 'change').slice(0, 60)
    const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
    const mineNow = hasMine(on, one)
    const answers = new AnswerControls(one, on, controls, about, mac, openKey)
    const declineForm = answers.render()
    this.notes(tag)
    if (start) {
      paintMine(tag, mineNow)
      if (declineForm) tag.append(declineForm)
      return tag
    }
    this.reason(tag)
    /* Under everything else on the tag: a line of its own. */
    if (declineForm) tag.append(declineForm)
    paintMine(tag, mineNow)
    if (again) queueMicrotask(() => tag.isConnected && tag.querySelector<HTMLElement>('[data-sugg-answer="accept"]')?.focus())
    return tag
  }

  private notes(tag: HTMLElement) {
    const { one, on, start } = this
    const compiles = document.createElement('span')
    compiles.className = 'cm-sugg-note cm-sugg-compiles'
    compiles.setAttribute('data-sugg-compiles', '')
    tag.append(compiles)
    paintCheck(tag, one)
    const note = (cls: string, text: string, hidden = false) => {
      const el = document.createElement('span')
      el.className = `cm-sugg-note ${cls}`
      el.textContent = text
      el.hidden = hidden
      tag.append(el)
    }
    if (one.kind === 'disk') {
      const when = new Date(one.found)
      const time = Number.isNaN(when.getTime()) ? '' : ` \u00b7 ${when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
      note('cm-sugg-disk', `changed on disk${time}`)
    } else if (one.kind === 'new') note('cm-sugg-disk', 'new file')
    if (one.wraps) note('cm-sugg-wraps', one.wraps === 'only' ? 'only where the lines are broken changes' : 'its lines are broken elsewhere too')
    if (one.held) {
      note('cm-sugg-held', one.held === 'ambiguous' ? 'the text now appears more than once' : 'the text changed since this was suggested')
    }
    /* A group is answered as one and read in several places: which one this is, and the way to the others. */
    if (one.count > 1) {
      const places = document.createElement('span')
      places.className = 'cm-sugg-places'
      const says = document.createElement('span')
      says.className = 'cm-sugg-note cm-sugg-group'
      says.textContent = `${one.count} changes \u00b7 place ${one.place ?? 1} of ${one.count}`
      places.append(says)
      tag.append(places)
      for (const [by, word, glyph] of [[-1, 'prev', '\u2039'], [1, 'next', '\u203a']] as const) {
        const to = document.createElement('button')
        to.type = 'button'
        to.className = 'cm-sugg-toggle cm-sugg-place'
        to.setAttribute('data-sugg-place', word)
        to.textContent = glyph
        to.title = by === 1 ? 'Next place of this change' : 'Previous place of this change'
        to.setAttribute('aria-label', to.title)
        to.addEventListener('mousedown', (event) => event.preventDefault())
        to.addEventListener('click', () => on.place?.(one.id, by))
        places.append(to)
      }
    }
    if (start) return
    if ((one.versions ?? 0) > 1) note('cm-sugg-group', `${one.versions} versions of these words`)
    if (one.revisions) note('cm-sugg-revised', one.revisions > 1 ? `revised ${one.revisions}\u00d7` : 'revised')
    const drafted = on.drafts.get(one.id)
    note('cm-sugg-adj', 'adjusted', !(one.adjusted || (drafted !== undefined && drafted !== one.proposed)))
  }

  private reason(tag: HTMLElement) {
    const { one, on } = this
    /* The reason. Where the person is (the tag that is current, armed, or
       showing the new reading) it is a field they can write in; elsewhere it
       is just the words, so a long paper is not a column of input boxes. */
    if (one.current || one.armed || one.after) {
      const field = document.createElement('input')
      field.type = 'text'
      field.className = 'cm-sugg-why cm-sugg-why-edit'
      field.placeholder = 'Why?'
      field.value = one.why
      field.setAttribute('aria-label', 'Why this change')
      field.setAttribute('data-sugg-why', one.id)
      field.maxLength = 240
      const size = () => {
        field.style.width = `${Math.min(36, Math.max(6, field.value.length + 2))}ch`
      }
      size()
      let timer: ReturnType<typeof setTimeout> | null = null
      field.addEventListener('input', () => {
        size()
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => on.why(one.id, field.value), 500)
      })
      field.addEventListener('blur', () => {
        if (timer) {
          clearTimeout(timer)
          timer = null
          on.why(one.id, field.value)
        }
      })
      field.addEventListener('keydown', (event) => {
        event.stopPropagation()
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.preventDefault()
          field.blur()
        }
      })
      field.addEventListener('mousedown', (event) => event.stopPropagation())
      tag.append(field)
    } else if (one.why) {
      const why = document.createElement('span')
      why.className = 'cm-sugg-why'
      why.textContent = one.why
      tag.append(why)
    }
  }
  ignoreEvent(): boolean {
    return true
  }
}

/** Each rendered tag owns its confirmation and focus state, including the second tag of a long passage. */
class AnswerControls {
  private readonly field = document.createElement('input')
  private readonly open: Map<string, string>
  private readonly asksWhy: boolean
  private declineForm: HTMLElement | null = null
  private declineButton: HTMLButtonElement | null = null
  private deleting = false

  constructor(
    private readonly one: InlineSuggestion,
    private readonly on: Suggesting,
    private readonly controls: HTMLElement,
    private readonly about: string,
    private readonly mac: boolean,
    private readonly openKey: string,
  ) {
    this.asksWhy = one.kind === 'staged'
    this.open = on.declining ?? decliningNow
  }

  render() {
    const { one, asksWhy, field } = this
    this.answer('accept', 'cm-sugg-accept', '\u2713', 'Accept change')
    /* Beside Accept and never in its place (#90): what the author typed, taken only by the button that says so. */
    if (asksWhy && !one.held) this.acceptOwn()
    if (asksWhy) this.makeForm()
    this.answer('reject', 'cm-sugg-cancel', '\u2715', asksWhy ? 'Decline' : 'Cancel change')
    const { declineForm } = this
    if (declineForm && !declineForm.hidden) queueMicrotask(() => field.isConnected && document.activeElement !== field && field.focus())
    return declineForm
  }

  private hint(decision: 'accept' | 'reject') {
    const { one, mac } = this
    if (one.editing || one.mine) {
      if (decision !== 'accept') return null
      return mac ? { label: '\u2318\u23CE', name: 'Cmd+Enter', aria: 'Meta+Enter' } : { label: 'Ctrl+\u23CE', name: 'Ctrl+Enter', aria: 'Control+Enter' }
    }
    if (!one.armed) return null
    return decision === 'accept' ? { label: '\u23CE', name: 'Enter', aria: 'Enter' } : { label: 'Esc', name: 'Escape', aria: 'Escape' }
  }

  /*
   * Declining an agent's suggestion asks why, right here (#72): the first press on Decline opens a
   * field under this tag, beside the diff it is about, with the caret in it. Nothing has to be
   * written: Enter on the empty field, or Decline pressed again, declines without a reason; with
   * words, they are kept with the decision for the agent to read. Escape (or Back) closes the field
   * and declines nothing. A change found in the file is not an agent's, so its Cancel change stays
   * one press with no field. Text only.
   */
  private decline = () => {
    const { field, open, openKey, on, one } = this
    const reason = field.value.trim().slice(0, DECLINE_REASON_MAX)
    open.delete(openKey)
    on.answer(one.key, 'reject', undefined, reason || undefined)
  }

  private showWhy(yes: boolean) {
    const { declineForm, declineButton, field, open, openKey } = this
    if (!declineForm) return
    declineForm.hidden = !yes
    declineButton?.setAttribute('aria-expanded', String(yes))
    if (yes) {
      if (!open.has(openKey)) open.set(openKey, field.value)
      queueMicrotask(() => field.isConnected && field.focus())
    } else open.delete(openKey)
  }

  private answer(decision: 'accept' | 'reject', cls: string, icon: string, word: string) {
    const { one, on, about, controls, asksWhy, open, openKey } = this
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `cm-sugg-toggle cm-sugg-answer ${cls}`
    button.setAttribute('data-sugg-answer', decision)
    button.setAttribute('aria-label', `${word}: ${about}`)
    button.setAttribute('data-sugg-about', about)
    const glyph = document.createElement('span')
    glyph.setAttribute('aria-hidden', 'true')
    glyph.className = 'cm-sugg-glyph'
    glyph.textContent = icon
    const label = document.createElement('span')
    label.setAttribute('data-sugg-word', '')
    label.textContent = word
    button.append(glyph, label)
    if (decision === 'accept' && one.held) {
      button.disabled = true
      button.title = 'Held back: the text this was about changed since it was suggested'
    }
    /* The key, only where it would work: armed (Enter / Escape), or editing
       (Cmd/Ctrl+Enter accepts the edit; Escape there is not Cancel change). */
    const cap = button.disabled || (decision === 'accept' && one.mine) ? null : this.hint(decision)
    if (cap) {
      const kbd = document.createElement('kbd')
      kbd.className = 'cm-sugg-key'
      kbd.setAttribute('aria-hidden', 'true')
      kbd.textContent = cap.label
      button.append(kbd)
      button.title = `${word} \u2014 ${cap.name}`
      button.setAttribute('aria-keyshortcuts', cap.aria)
    } else if (decision === 'reject' && asksWhy) {
      button.title = 'Decline this change: say why if you like, the agent that suggested it can read it'
    }
    if (decision === 'reject' && asksWhy) {
      this.declineButton = button
      button.setAttribute('aria-expanded', String(open.has(openKey)))
    }
    if (one.count > 1) button.title = `${button.title || word} \u2014 all ${one.count} places together`
    button.setAttribute('data-sugg-title', button.title)
    button.addEventListener('mousedown', (event) => event.preventDefault())
    button.addEventListener('click', () => {
      /* A new file is deleted by Cancel, and only on a second, explicit press. */
      if (decision === 'reject' && one.kind === 'new') {
        if (!this.deleting) {
          this.deleting = true
          label.textContent = 'Delete this file? Press again'
          button.setAttribute('data-sugg-confirm', '')
          return
        }
        on.answer(one.key, decision, true)
        return
      }
      /* The first press asks why; the second declines, with whatever was written. */
      if (decision === 'reject' && asksWhy && this.declineForm?.hidden) {
        this.showWhy(true)
        return
      }
      if (decision === 'reject' && asksWhy) {
        this.decline()
        return
      }
      /* With words of the author's own beside it, this one says whose it takes: the agent's. */
      if (decision === 'accept' && asksWhy && hasMine(on, one)) on.answer(one.key, decision, undefined, undefined, true)
      else on.answer(one.key, decision)
    })
    controls.append(button)
  }

  private acceptOwn() {
    const { one, on, controls, about } = this
    const own = document.createElement('button')
    own.type = 'button'
    own.className = 'cm-sugg-toggle cm-sugg-answer cm-sugg-accept'
    own.setAttribute('data-sugg-mine', '')
    own.setAttribute('aria-label', `Accept my version: ${about}`)
    own.title = 'Accept the text as you edited it'
    const glyph = document.createElement('span')
    glyph.setAttribute('aria-hidden', 'true')
    glyph.className = 'cm-sugg-glyph'
    glyph.textContent = '\u270E'
    own.append(glyph, 'Accept my version')
    const cap = this.hint('accept')
    if (cap) {
      const kbd = document.createElement('kbd')
      kbd.className = 'cm-sugg-key'
      kbd.setAttribute('aria-hidden', 'true')
      kbd.textContent = cap.label
      own.append(kbd)
      own.title = `Accept my version \u2014 ${cap.name}`
      own.setAttribute('aria-keyshortcuts', cap.aria)
    }
    own.addEventListener('mousedown', (event) => event.preventDefault())
    own.addEventListener('click', () => on.answer(one.key, 'accept'))
    controls.append(own)
  }

  private makeForm() {
    const { one, open, openKey, field, decline } = this
    const form = document.createElement('span')
    form.className = 'cm-sugg-decline'
    form.setAttribute('data-sugg-decline', one.id)
    form.hidden = !open.has(openKey)
    field.type = 'text'
    field.className = 'cm-sugg-why cm-sugg-decline-why'
    field.placeholder = 'Why? (optional) \u2014 Enter declines'
    field.maxLength = DECLINE_REASON_MAX
    field.value = open.get(openKey) ?? ''
    field.setAttribute('aria-label', 'Why decline this change? (optional; Enter declines)')
    field.setAttribute('data-sugg-decline-why', one.id)
    const submit = document.createElement('button')
    submit.type = 'button'
    submit.className = 'cm-sugg-toggle cm-sugg-answer cm-sugg-cancel'
    submit.setAttribute('data-sugg-decline-submit', '')
    const said = () => (submit.textContent = field.value.trim() ? 'Decline with reason' : 'Decline')
    said()
    const back = document.createElement('button')
    back.type = 'button'
    back.className = 'cm-sugg-toggle'
    back.setAttribute('data-sugg-decline-cancel', '')
    back.textContent = 'Back'
    back.title = 'Close this and decline nothing \u2014 Escape'
    submit.addEventListener('mousedown', (event) => event.preventDefault())
    submit.addEventListener('click', decline)
    back.addEventListener('mousedown', (event) => event.preventDefault())
    back.addEventListener('click', () => {
      this.showWhy(false)
      this.declineButton?.focus()
    })
    field.addEventListener('input', () => {
      open.set(openKey, field.value)
      said()
    })
    field.addEventListener('mousedown', (event) => event.stopPropagation())
    field.addEventListener('keydown', (event) => {
      event.stopPropagation()
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        decline()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        this.showWhy(false)
        this.declineButton?.focus()
      }
    })
    form.append(field, submit, back)
    this.declineForm = form
  }
}
