const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** Local wall-clock window; from > to wraps past midnight, from = to is never quiet. */
export function inQuiet(quiet: { from: string; to: string } | null, now: number): boolean {
  if (!quiet) return false;
  const d = new Date(now);
  const at = d.getHours() * 60 + d.getMinutes();
  const from = minutes(quiet.from);
  const to = minutes(quiet.to);
  if (from === to) return false;
  return from < to ? at >= from && at < to : at >= from || at < to;
}
