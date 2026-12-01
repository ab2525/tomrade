import { z } from "zod";
import type { WorkcheckConfig } from "./config.js";
import type { Digest } from "./digest.js";

export const SECTION_KINDS = ["done", "needs-you", "failed", "unblocked", "stale", "other"] as const;

export const WorkcheckResult = z.object({
  /** Nothing here is worth a message. */
  silent: z.boolean(),
  sections: z.array(z.object({
    kind: z.enum(SECTION_KINDS),
    lines: z.array(z.object({
      /** Fact ids this line is about. */
      facts: z.array(z.string()).min(1),
      text: z.string().min(1).max(280)
    })).max(6)
  })).max(6),
  proposals: z.array(z.object({ itemId: z.string(), why: z.string().min(1).max(200) })).max(3)
});
export type WorkcheckResult = z.output<typeof WorkcheckResult>;

const MAX_LINES = 8;

/** What the model said, cut down to what the digest backs. */
export function validate(result: WorkcheckResult, digest: Digest, config: WorkcheckConfig): WorkcheckResult {
  const facts = new Set(digest.facts.map((f) => f.id));
  const candidates = new Set(digest.candidates.map((c) => c.itemId));
  let room = MAX_LINES;
  const sections: WorkcheckResult["sections"] = [];
  for (const s of result.sections) {
    const lines = s.lines.filter((l) => l.facts.every((id) => facts.has(id))).slice(0, room);
    room -= lines.length;
    if (lines.length) sections.push({ kind: s.kind, lines });
  }
  const max = config.propose ? config.maxProposals : 0;
  const proposals = result.proposals.filter((p) => candidates.has(p.itemId)).slice(0, max);
  return { silent: result.silent, sections, proposals };
}
