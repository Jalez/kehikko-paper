import { journey } from '../behaviour/journey.ts'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'

import { standIn, streams } from '../src/api.ts'
import { PROJECT_PAPER } from '../src/lib/tree-paper.ts'
import { useChanges } from '../src/use-changes.ts'
import { MESSAGE, PROTOCOL } from 'kehikot-module-protocol'
import { coverFor } from 'kehikot-module-protocol/client/react'
import { hiddenBy, usePaper } from '../src/use-paper.ts'
import { useShown } from '../src/use-shown.ts'

/**
 * 2.8.0: the page asks its server about a paper only while it is shown, in one request, when the
 * server says something moved. 2.9.0: never on a clock — no poll while the stream is down, no
 * once-a-minute ask while it is up; the stream reopening says what moved meanwhile.
 */

/** A stand-in for the browser's EventSource: the test says what the server sends. */
class Stream {
  static made: Stream[] = []
  readonly url: string
  closed = false
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: (() => void) | null = null
  readonly #on = new Map<string, ((event: MessageEvent) => void)[]>()
  constructor(url: string) {
    this.url = url
    Stream.made.push(this)
  }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    this.#on.set(name, [...(this.#on.get(name) ?? []), listener])
  }
  close() {
    this.closed = true
    this.readyState = 2
  }
  send(name: string, data: unknown) {
    for (const listener of this.#on.get(name) ?? []) listener(new MessageEvent(name, { data: JSON.stringify(data) }))
  }
}

let asked: URL[] = []
let tag = 't1'
let timeouts: number[] = []
const realFetch = globalThis.fetch
const realTimeout = globalThis.setTimeout

beforeEach(() => {
  asked = []
  tag = 't1'
  timeouts = []
  Stream.made = []
  standIn('/work/project')
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input), 'http://127.0.0.1:7870')
    asked.push(url)
    const since = url.searchParams.get('since')
    const body = since === tag ? { ok: true, same: true, tag } : { ok: true, proposals: [], standing: { at: 'nogit' }, hashes: {}, tag }
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  /* Every wait the hook schedules, read off; none of them is waited for here. */
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    timeouts.push(ms ?? 0)
    return realTimeout(() => {}, 0)
  }) as typeof setTimeout
})
afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
  globalThis.setTimeout = realTimeout
  streams.EventSource = undefined
  ;(window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport({ width: 1024, height: 768 })
  standIn(null)
})

const settle = () => act(async () => void (await new Promise((done) => realTimeout(done, 30))))
const changesAsked = () => asked.filter((url) => url.pathname === '/api/changes')

describe('what the host says hides the page', () => {
  test('its container folded, or the canvas on All epics', () => {
    expect(hiddenBy({ containers: [{ module: 'kehikot.paper', folded: true }] })).toBe(true)
    expect(hiddenBy({ containers: [{ module: 'kehikot.paper', folded: false }, { module: 'kehikot.notes', folded: true }] })).toBe(false)
    expect(hiddenBy({ scope: 'project' })).toBe(true)
    expect(hiddenBy({ scope: 'project', storage: 'flat' })).toBe(true)
    expect(hiddenBy({ scope: 'project', storage: 'tree', containers: [{ module: 'kehikot.paper', folded: true }] })).toBe(true)
    expect(hiddenBy({ scope: 'epic', containers: [] })).toBe(false)
    /* A host that does not say is not folding anything. */
    expect(hiddenBy({})).toBe(false)
  })
})

describe('useShown', () => {
  test('a page drawn at no size is not shown, and is again when it has one', async () => {
    const happy = (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM
    const { result } = renderHook(() => useShown(false))
    expect(result.current).toBe(true)
    await act(async () => {
      happy.setViewport({ width: 0, height: 0 })
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current).toBe(false)
    await act(async () => {
      happy.setViewport({ width: 800, height: 600 })
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current).toBe(true)
  })

  test('what the host hides is hidden, whatever the size', () => {
    expect(renderHook(() => useShown(true)).result.current).toBe(false)
  })
})

describe('useChanges', () => {
  test('not shown: asked once, so the page knows what is waiting, and nothing is listened to (#88)', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    const heard: unknown[] = []
    renderHook(() => useChanges('a-paper', false, 0, (body) => heard.push(body)))
    await settle()
    expect(changesAsked().length).toBe(1)
    expect(heard.length).toBe(1)
    expect(Stream.made).toEqual([])
  })

  test('a page that starts believing it is not shown and then is: the suggestions it heard stay, and it listens (#88)', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    const heard: Record<string, unknown>[] = []
    const { rerender } = renderHook(({ shown }) => useChanges('a-paper', shown, 0, (body) => heard.push(body)), { initialProps: { shown: false } })
    await settle()
    expect(heard[0]).toMatchObject({ ok: true })
    rerender({ shown: true })
    await settle()
    expect(Stream.made.length).toBe(1)
    expect(changesAsked().length).toBe(2)
  })

  test('shown: one ask and one stream, and nothing scheduled on a clock', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    const heard: unknown[] = []
    const intervals: unknown[] = []
    const realInterval = globalThis.setInterval
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => (intervals.push(args[1]), realInterval(...args))) as typeof setInterval
    try {
      renderHook(() => useChanges('a-paper', true, 0, (body) => heard.push(body)))
    } finally {
      globalThis.setInterval = realInterval
    }
    /* Counted before anything of the test's own waits. */
    expect(intervals).toEqual([])
    expect(timeouts).toEqual([])
    await settle()
    expect(changesAsked().length).toBe(1)
    expect(heard.length).toBe(1)
    expect(Stream.made.length).toBe(1)
    expect(new URL(Stream.made[0]!.url, 'http://x').searchParams.get('project')).toBe('/work/project')
    await act(async () => Stream.made[0]!.send('ready', { tag: 't1' }))
    await settle()
    /* Ready with the tag already held: nothing more to ask, and nothing waiting to ask later. */
    expect(changesAsked().length).toBe(1)
    expect(timeouts).toEqual([])
  })

  journey('UC-PAPER-22',
    ["Given the project paper is visible at Root", async () => {
      streams.EventSource = Stream as unknown as typeof EventSource
      const fetchChanges = globalThis.fetch
      globalThis.fetch = (async (input, init) => {
        if (String(input).includes('/api/paper')) return Response.json({ ok: true, paper: { epic: PROJECT_PAPER } })
        return fetchChanges(input, init)
      }) as typeof fetch
      const { result } = renderHook(() => usePaper(true))
      const source = { postMessage: () => {} }
      const post = (data: unknown) => {
        const event = new MessageEvent('message', { data, origin: 'http://localhost:7777' })
        Object.defineProperty(event, 'source', { value: source })
        act(() => { window.dispatchEvent(event) })
      }
      const root = { project: 'project', projectPath: '/work/project', storage: 'tree', scope: 'project', epic: null, theme: 'light', selection: [] }
      post({ type: MESSAGE.HELLO, protocol: PROTOCOL, session: 's', context: root, state: null })
      await settle()
      expect(result.current.sight.at).toBe('reading')
      expect(coverFor(result.current, { epic: true })).toBeNull()
      expect(Stream.made).toHaveLength(1)
      return { post, root, result }
    }],
    ["When I visit Login and return to Root", async ({ post, root, result }) => {
      const space = { id: 'login', path: [{ id: 'auth', name: 'Auth' }, { id: 'login', name: 'Login' }] }
      post({ type: MESSAGE.CONTEXT, protocol: PROTOCOL, ...root, scope: 'epic', epic: 'auth', space })
      expect(result.current.space).toEqual(['auth', 'login'])
      post({ type: MESSAGE.CONTEXT, protocol: PROTOCOL, ...root })
      await settle()
      return result
    }],
    ["Then the paper stays uncovered and receives changes through the original stream", async (result) => {
      expect(result.current.space).toEqual([])
      expect(coverFor(result.current, { epic: true })).toBeNull()
      expect(Stream.made).toHaveLength(1)
      expect(Stream.made[0]!.closed).toBe(false)
      tag = 't2'
      await act(async () => Stream.made[0]!.send('changed', { tag }))
      await settle()
      expect(changesAsked()).toHaveLength(2)
      expect(changesAsked()[1]!.searchParams.get('since')).toBe('t1')
    }],
  )

  test('an hour of a quiet stream is still one ask', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    renderHook(() => useChanges('a-paper', true, 0, () => {}))
    await settle()
    await act(async () => Stream.made[0]!.send('ready', { tag: 't1' }))
    await settle()
    /* Every wait anything scheduled, run now, as if an hour went by. */
    expect(timeouts).toEqual([])
    expect(changesAsked().length).toBe(1)
    expect(asked.filter((url) => url.pathname !== '/api/changes')).toEqual([])
  })

  test('changed with a new tag asks once; with the tag held, not at all', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    const heard: Record<string, unknown>[] = []
    renderHook(() => useChanges('a-paper', true, 0, (body) => heard.push(body)))
    await settle()
    await act(async () => Stream.made[0]!.send('ready', { tag: 't1' }))
    await act(async () => Stream.made[0]!.send('changed', { tag: 't1' }))
    await settle()
    expect(changesAsked().length).toBe(1)
    tag = 't2'
    await act(async () => Stream.made[0]!.send('changed', { tag: 't2' }))
    await settle()
    expect(changesAsked().length).toBe(2)
    expect(changesAsked()[1]!.searchParams.get('since')).toBe('t1')
    expect(heard.at(-1)!.tag).toBe('t2')
  })

  test('hidden again: the stream is closed and it asks once; shown again: asked once and listened to, naming what it holds', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    const { rerender } = renderHook(({ shown }) => useChanges('a-paper', shown, 0, () => {}), { initialProps: { shown: true } })
    await settle()
    rerender({ shown: false })
    await settle()
    expect(Stream.made[0]!.closed).toBe(true)
    /* Hidden: asked once more, naming what it holds (a few bytes), and not listened to. */
    expect(changesAsked().length).toBe(2)
    expect(changesAsked()[1]!.searchParams.get('since')).toBe('t1')
    expect(Stream.made.length).toBe(1)
    rerender({ shown: true })
    await settle()
    expect(changesAsked().length).toBe(3)
    expect(changesAsked()[2]!.searchParams.get('since')).toBe('t1')
    expect(Stream.made.length).toBe(2)
  })

  test('a stream that drops does not start a poll: it is reopened, and its ready asks only if the tag moved', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    renderHook(() => useChanges('a-paper', true, 0, () => {}))
    await settle()
    await act(async () => Stream.made[0]!.send('ready', { tag: 't1' }))
    /* The server went away: the browser gave up on this one. */
    Stream.made[0]!.readyState = 2
    await act(async () => Stream.made[0]!.onerror?.())
    await settle()
    /* One reconnect, waiting a moment; no ask of /api/changes on a clock. */
    expect(timeouts.length).toBe(1)
    expect(changesAsked().length).toBe(1)
    /* What a reopened stream would say, with a change made meanwhile. */
    tag = 't2'
    await act(async () => Stream.made[0]!.send('ready', { tag: 't2' }))
    await settle()
    expect(changesAsked().length).toBe(2)
  })

  test('a tab put behind closes the stream; brought back, it opens again and its ready catches up', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    let state: DocumentVisibilityState = 'visible'
    const was = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState') ?? Object.getOwnPropertyDescriptor(document, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    try {
      renderHook(() => useChanges('a-paper', true, 0, () => {}))
      await settle()
      state = 'hidden'
      await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
      expect(Stream.made[0]!.closed).toBe(true)
      tag = 't2'
      state = 'visible'
      await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
      expect(Stream.made.length).toBe(2)
      await act(async () => Stream.made[1]!.send('ready', { tag: 't2' }))
      await settle()
      expect(changesAsked().length).toBe(2)
    } finally {
      if (was) Object.defineProperty(document, 'visibilityState', was)
      else delete (document as { visibilityState?: unknown }).visibilityState
    }
  })

  test('a nudge asks at once', async () => {
    const { rerender } = renderHook(({ nudge }) => useChanges('a-paper', true, nudge, () => {}), { initialProps: { nudge: 0 } })
    await settle()
    rerender({ nudge: 1 })
    await settle()
    expect(changesAsked().length).toBe(2)
  })

  /* #56: the page clears what it holds when no paper is on screen (a project or epic switch goes
     through that), so a tag kept from before says "nothing new" about a list that is empty. */
  const waiting = [{ id: 'p1' }, { id: 'p2' }]
  const withProposals = () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://127.0.0.1:7870')
      asked.push(url)
      const body = url.searchParams.get('since') === tag ? { ok: true, same: true, tag } : { ok: true, proposals: waiting, standing: { at: 'nogit' }, hashes: {}, tag }
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
  }

  test('project A, then B, then A again: the pending suggestions are read again on return', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    withProposals()
    const heard: Record<string, unknown>[] = []
    const { rerender } = renderHook(({ epic }) => useChanges(epic, true, 0, (body) => heard.push(body)), { initialProps: { epic: 'thesis' as string | null } })
    await settle()
    expect(heard.length).toBe(1)
    /* The page leaves A: no paper on screen while B's is asked for. */
    standIn('/work/other')
    rerender({ epic: null })
    await settle()
    rerender({ epic: 'thesis' })
    await settle()
    expect(heard.length).toBe(2)
    /* And back to A, whose server still says the very same tag. */
    standIn('/work/project')
    rerender({ epic: null })
    await settle()
    rerender({ epic: 'thesis' })
    await settle()
    expect(heard.length).toBe(3)
    expect(heard.at(-1)!.proposals).toEqual(waiting)
    expect(changesAsked().at(-1)!.searchParams.get('since')).toBe('')
    expect(changesAsked().at(-1)!.searchParams.get('project')).toBe('/work/project')
  })

  test('epic X, then Y, then X again within one project: X is read again on return', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    withProposals()
    const heard: Record<string, unknown>[] = []
    const { rerender } = renderHook(({ epic }) => useChanges(epic, true, 0, (body) => heard.push(body)), { initialProps: { epic: 'x' as string | null } })
    await settle()
    for (const epic of ['y', 'x']) {
      rerender({ epic: null })
      await settle()
      rerender({ epic })
      await settle()
    }
    expect(heard.length).toBe(3)
    expect(changesAsked().map((url) => url.searchParams.get('epic'))).toEqual(['x', 'y', 'x'])
    expect(changesAsked().at(-1)!.searchParams.get('since')).toBe('')
  })

  /* #70: no project switch. The page took a list from somewhere other than `/api/changes` (a
     decision's answer, a save's, a re-read) while the server's tag stayed the one the page held;
     a nudge that named that tag was answered `same`, and the list the server holds never arrived. */
  test('a nudge after the page took a list from elsewhere asks in full, and the list the server holds arrives', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    withProposals()
    const heard: Record<string, unknown>[] = []
    const { rerender } = renderHook(({ nudge }) => useChanges('thesis', true, nudge, (body) => heard.push(body)), { initialProps: { nudge: 0 } })
    await settle()
    expect(heard.length).toBe(1)
    /* An answer from elsewhere replaced the page's list; the server is still at t1. */
    rerender({ nudge: 1 })
    await settle()
    expect(changesAsked().at(-1)!.searchParams.get('since')).toBe('')
    expect(heard.length).toBe(2)
    expect(heard.at(-1)!.proposals).toEqual(waiting)
  })

  test('an answer the page did not take leaves no tag: the next news is asked in full', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    withProposals()
    let take = false
    const heard: Record<string, unknown>[] = []
    renderHook(() => useChanges('thesis', true, 0, (body) => (heard.push(body), take)))
    await settle()
    await act(async () => Stream.made[0]!.send('ready', { tag: 't1' }))
    await settle()
    /* Not taken, so the ready naming t1 was not "what the page holds": it asked again. */
    expect(changesAsked().length).toBe(2)
    expect(changesAsked()[1]!.searchParams.get('since')).toBe('')
    take = true
    await act(async () => Stream.made[0]!.send('changed', { tag: 't1' }))
    await settle()
    expect(changesAsked().length).toBe(3)
    await act(async () => Stream.made[0]!.send('changed', { tag: 't1' }))
    await settle()
    /* Taken now: the tag is held and the same news asks nothing. */
    expect(changesAsked().length).toBe(3)
    expect(heard.at(-1)!.proposals).toEqual(waiting)
  })

  test('a stream reopened after the switch says ready with a tag already seen: the list still arrives once', async () => {
    streams.EventSource = Stream as unknown as typeof EventSource
    withProposals()
    const heard: Record<string, unknown>[] = []
    const { rerender } = renderHook(({ epic }) => useChanges(epic, true, 0, (body) => heard.push(body)), { initialProps: { epic: 'thesis' as string | null } })
    await settle()
    await act(async () => Stream.made[0]!.send('ready', { tag: 't1' }))
    rerender({ epic: null })
    await settle()
    rerender({ epic: 'thesis' })
    await act(async () => Stream.made.at(-1)!.send('ready', { tag: 't1' }))
    await settle()
    expect(Stream.made.length).toBe(2)
    expect(heard.length).toBe(2)
    expect(changesAsked().length).toBe(2)
  })
})
