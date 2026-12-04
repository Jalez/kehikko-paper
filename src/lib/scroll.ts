/**
 * How far a view is moved to bring something into it: the least distance, and
 * nothing at all when it is already in sight.
 *
 * The rule (2.26.2): nothing in Paper moves the person's view unless they asked
 * to go somewhere — a jump, Next, a change picked in the list. And a view that
 * is asked to go is moved by the least it takes: a place already in sight is
 * not scrolled to, only marked; one that is not is brought just inside the
 * nearer edge. Never re-centred, never brought to the top first.
 *
 * `top`/`bottom` are where the thing is, in the same pixels as the view's
 * `viewTop`/`viewBottom` (client coordinates, or scroll offsets: either, the
 * same for all four). `margin` is how far inside an edge counts as in sight.
 * The answer is what to scroll by: negative is up, 0 is stay.
 */
export function leastScroll(viewTop: number, viewBottom: number, top: number, bottom: number, margin = 0): number {
  const inner = Math.max(0, Math.min(margin, (viewBottom - viewTop) / 4))
  const from = viewTop + inner
  const to = viewBottom - inner
  if (top >= from && bottom <= to) return 0
  /* Taller than what is in sight, or above it: its top just inside the top. */
  if (top < from || bottom - top > to - from) return top - from
  return bottom - to
}

/** Whether the person asked for less motion: then a move is made at once, never animated. */
export function reducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

/** How a view that is asked to go somewhere moves there: one short glide, or at once under reduced motion. */
export function glide(): ScrollBehavior {
  return reducedMotion() ? 'instant' : 'smooth'
}
