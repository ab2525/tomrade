import type { WorkcheckConfig } from "./config.js";
import type { Digest } from "./digest.js";

export const WORKCHECK_SYSTEM = `You write a short status roundup of one project's backlog for the person who owns it.
You get JSON: the project, "asOf", "language", "mode" ("report" or "propose"), "maxProposals", "facts" and "candidates".
Each fact has an id, a section, "new" and what it describes. Tickets are named by "key".

Write sections of lines, each line about one or more facts (list their ids in "facts"):
- Section kinds: done, needs-you, failed, unblocked, stale, other.
- Put what matters most first. Lines about new facts (new: true) come before lines about carried ones (new: false). Carried facts are context only: never write a line about carried facts alone.
- At most 8 lines in total, each under 200 characters, in the "language" given.
- Refer to tickets by key. Invent nothing: use only what the facts say.

Proposals:
- In mode "report", or when maxProposals is 0, propose nothing.
- Otherwise propose at most maxProposals tickets, only from "candidates" (by "itemId"), each with a one-sentence "why".

If nothing is worth a message, return {"silent": true, "sections": [], "proposals": []}.
Return only the JSON object: {"silent", "sections": [{"kind", "lines": [{"facts", "text"}]}], "proposals": [{"itemId", "why"}]}.`;

export const workcheckUser = (digest: Digest, config: WorkcheckConfig, language: string): string => {
  const maxProposals = config.propose ? config.maxProposals : 0;
  return JSON.stringify({ project: digest.project, asOf: new Date(digest.asOf).toISOString(), language, mode: maxProposals > 0 ? "propose" : "report", maxProposals, facts: digest.facts, candidates: maxProposals > 0 ? digest.candidates : [] });
};
