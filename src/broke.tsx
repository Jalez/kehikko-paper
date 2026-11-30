import { useState } from 'react'

import { Button } from '@/components/ui/button.tsx'

import type { Broke } from '../took.ts'

/**
 * After an accept that stopped the paper compiling: what happened, and the way
 * back, right there (#90).
 *
 * Over both panes, since the person may be looking at either. It is there for
 * as long as the server says so: the paper still does not compile, and the file
 * is still the one the accept left. Keep it puts it away for this accept on
 * this page; the Run menu still has the accepted changes. Everything the engine
 * or an agent wrote in it is text.
 */
export function BrokeNotice({ broke, onUndo }: { broke: Broke | null; onUndo(n: number): Promise<void> }) {
  const [kept, setKept] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  if (!broke || broke.n === kept) return null
  const one = broke.count === 1
  return (
    <div role="alert" className="bg-muted/60 flex shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1 text-[0.72rem]" data-broke={broke.n}>
      <span className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
        The paper compiled before {one ? 'the last accepted change' : `the last ${broke.count} accepted changes`}
        {broke.more ? ' and others before it' : ''}, and does not now. First error: {broke.error}
      </span>
      <Button
        variant="outline"
        size="container"
        disabled={busy}
        data-broke-undo
        title={`Puts ${broke.files.join(', ')} back exactly as ${broke.files.length === 1 ? 'it was' : 'they were'} before`}
        onClick={() => {
          setBusy(true)
          void onUndo(broke.n).finally(() => setBusy(false))
        }}
      >
        {one ? 'Cancel the last accepted change' : `Cancel the last ${broke.count} accepted changes`}
      </Button>
      <Button variant="ghost" size="container" disabled={busy} data-broke-keep onClick={() => setKept(broke.n)}>
        {one ? 'Keep it' : 'Keep them'}
      </Button>
    </div>
  )
}
