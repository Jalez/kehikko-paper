import { wordsOf } from '../latex/seen.ts'
import { pendingFor } from '../proposals.ts'
import { ctxOf, reviewOf } from '../review.ts'

/**
 * What a page that has just drawn everything would say it saw, for a test that
 * is about something else than what was seen (`seen.test.ts` is about that).
 * Not through `/api/proposals`: a read there measures the suggestions again,
 * and some tests are about an answer given before that.
 */
export function seenNow(project: string, epic: string): Record<string, string> {
  const ctx = ctxOf(project, epic)
  return Object.fromEntries([...pendingFor(project, epic), ...(ctx ? reviewOf(ctx).changes : [])].map((p) => [p.id, wordsOf(p)]))
}
