import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Proposal } from '../latex/propose.ts'
import { paperState } from '../machine.ts'
import { restartProposals } from '../proposals.ts'

export { forgetAllProposals, outcomesFor, restartProposals } from '../proposals.ts'

/** What is kept on the machine, changed as a version of Paper before this one could have left it, and read again as after a restart. */
export function filedAt(project: string, epic: string, as: (all: Proposal[]) => Proposal[]): void {
  const path = join(paperState(project, epic), 'suggestions.json')
  const kept = JSON.parse(readFileSync(path, 'utf8')) as { pending: Proposal[] }
  writeFileSync(path, JSON.stringify({ ...kept, pending: as(kept.pending) }))
  restartProposals()
}
