/**
 * Shared "needs attention" vocabulary used by every adapter.
 *
 * A session reports at most one level plus the reasons behind it; the page
 * sorts by RANK so the worst problem is always on top.
 */
export const RANK = { failed: 5, interrupted: 4, waiting: 3, blocked: 3, stale: 2, unfinished: 1 }

/** Build the attention value, or null when nothing is wrong. */
export function attentionOf(level, reasons) {
  const clean = (reasons ?? []).filter((reason) => typeof reason === 'string' && reason !== '')
  if (level === null || level === undefined || clean.length === 0) return null
  return { level, reasons: clean, rank: RANK[level] ?? 0 }
}
