import type { Digest } from "./digest.js";
import type { WorkcheckResult } from "./result.js";
import { WORKCHECK_WORDS } from "./words.js";

const MAX_BODY = 3500;
const HEADINGS = { done: "sectionDone", "needs-you": "sectionNeedsYou", failed: "sectionFailed", unblocked: "sectionUnblocked", stale: "sectionStale", other: "sectionOther" } as const;
const pad = (n: number) => String(n).padStart(2, "0");

export const countOf = (result: WorkcheckResult): number => result.sections.reduce((n, s) => n + s.lines.length, 0) + result.proposals.length;

export function render(result: WorkcheckResult, digest: Digest, locale: string): { title: string; body: string } {
  const w = WORKCHECK_WORDS(locale);
  const count = countOf(result);
  const at = new Date(digest.asOf);
  const title = w("title", { project: digest.project, time: `${pad(at.getHours())}:${pad(at.getMinutes())}`, count: count === 1 ? w("countOne") : w("countMany", { n: count }) });
  const blocks: string[] = [];
  for (const kind of Object.keys(HEADINGS) as (keyof typeof HEADINGS)[]) {
    const lines = result.sections.filter((s) => s.kind === kind).flatMap((s) => s.lines);
    if (lines.length) blocks.push([`**${w(HEADINGS[kind])}**`, ...lines.map((l) => `- ${l.text}`)].join("\n"));
  }
  const candidates = new Map(digest.candidates.map((c) => [c.itemId, c]));
  if (result.proposals.length) blocks.push([`**${w("sectionPropose")}**`, ...result.proposals.map((p) => `- ${candidates.get(p.itemId)!.key} ${candidates.get(p.itemId)!.title}: ${p.why}`)].join("\n"));
  return { title, body: blocks.join("\n\n").slice(0, MAX_BODY) };
}
