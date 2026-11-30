import type { Context } from "cordis";
import type {} from "@tomradex/notes";
import type { NoteHit } from "@tomradex/notes";
import { errorMessage } from "@tomradex/contracts";
import { MEMORY_SECTION, type MemorySettings } from "./settings.js";

/** The part of the agent's turn recall reads and sets; the agent package is not imported. */
interface RecallTurn {
  projectId: string;
  purpose: string;
  input: { kind: string; text?: string };
  messages: { role: string; block: { type: string } }[];
  recall?: string;
}

declare module "cordis" {
  interface Events {
    "agent/prepare-turn"(input: RecallTurn): Promise<void> | void;
  }
}

const HEAD = "Memory notes that may bear on this conversation (read one with read_file before relying on it):";
const CAP = 1200;
const WORDS = 12;
const STOP = new Set("the and for are but not you all can had her was one our out has have this that with from they will what when your about would there their which could been into than then them these those just like also how why who its let get got does did any some more most very can't don't".split(" "));

/** Distinctive words of a message: Latin words of 3+ letters minus stopwords, and CJK runs. */
export function recallQuery(text: string): string {
  const seen = new Set<string>();
  for (const w of text.toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|[\p{L}\p{N}][\p{L}\p{N}_'-]*/gu) ?? []) {
    if (/^[\p{L}\p{N}_'-]+$/u.test(w) && /^[\x00-\x7f]+$/.test(w) && (w.length < 3 || STOP.has(w))) continue;
    seen.add(w);
    if (seen.size === WORDS) break;
  }
  return [...seen].join(" ");
}

export function recallText(hits: NoteHit[]): string {
  let out = HEAD;
  for (const h of hits) {
    const line = `\n- ${h.path} — ${h.title ?? h.path}: ${h.snippet.replace(/\s+/g, " ").trim()}`;
    if (out.length + line.length > CAP) {
      if (out === HEAD) out += line.slice(0, CAP - out.length);
      break;
    }
    out += line;
  }
  return out;
}

export function applyRecall(ctx: Context) {
  ctx.effect(() => ctx.on("agent/prepare-turn", async (input) => {
    try {
      if (input.purpose !== "backlog" || input.input.kind !== "text" || !input.input.text) return;
      // messages holds the history with the current message already in it: more than one user text means a later turn
      if (input.messages.filter((m) => m.role === "user" && m.block.type === "text").length > 1) return;
      const settings = (ctx.settings.get()["memory"] as MemorySettings | undefined) ?? MEMORY_SECTION.defaults;
      if (!settings.recall) return;
      const query = recallQuery(input.input.text);
      if (!query) return;
      const { hits } = await ctx.notes.search(input.projectId, { query, match: "any", folder: "memory", limit: settings.recallHits });
      if (hits.length) input.recall = recallText(hits);
    } catch (error) {
      ctx.logger("memory").warn(`recall: ${errorMessage(error)}`);
    }
  }), "memory recall");
}
