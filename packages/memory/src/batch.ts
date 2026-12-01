import type { Context } from "cordis";
import { z } from "zod";
import type {} from "@tomradex/notes";
import { errorMessage, localeOf, type ConversationSummary } from "@tomradex/contracts";
import type {} from "@tomradex/db";
import { MEMORY_WORDS } from "./words.js";
import { recallQuery } from "./recall.js";
import { memorySettings } from "./settings.js";

// What the batched distill needs from Files and the model, so this package depends on neither.
interface FilesLike {
  read(projectId: string, path: string): Promise<{ body: string; hash?: string } | null>;
  save(projectId: string, path: string, body: string, opts: { expect?: string | null; message?: string }): Promise<{ ok: boolean }>;
}
interface LlmLike {
  workerBatches(): Promise<boolean>;
  completeJson<T>(schema: z.ZodType<T>, request: Record<string, unknown>): Promise<T>;
}
interface Reader {
  conversations(projectId: string, o: Record<string, unknown>): ConversationSummary[];
  conversationMessages(projectId: string, id: string, o: { afterSeq?: number; limit?: number }): { seq: number; role: string; text: string }[] | null;
}
export interface BatchDeps {
  reader(): Reader;
  db(projectId: string): ReturnType<Context["db"]["for"]>;
  find(projectId: string, id: string): ConversationSummary;
  watermark(projectId: string, id: string): number | undefined;
}

export const JOBS_MIGRATION = {
  version: 2,
  up: "CREATE TABLE IF NOT EXISTS plugin_memory_jobs (key TEXT PRIMARY KEY, thread_id TEXT NOT NULL, project_id TEXT NOT NULL, through_seq INTEGER NOT NULL, title TEXT NOT NULL, prompt TEXT NOT NULL, state TEXT NOT NULL, error TEXT, at INTEGER NOT NULL)"
};
export const JOBS_TABLE = { plugin_memory_jobs: { project: "project_id", export: { order: "key", private: true } } } as const;

declare module "cordis" {
  interface Events {
    // declared by @tomradex/llm and @tomradex/agent; repeated so this package imports neither
    "llm/batchLanded"(landed: { key: string; outcome: string }): void;
    "agent/run-ended"(run: unknown, thread: { id: string; projectId: string; surface: string; itemId: string | null; origins?: string[] }): void;
  }
}

const KEY = "memory-distill:";
const CONVERSATION_MAX = 48_000;
const CANDIDATES_MAX = 200;
const CANDIDATE_CHARS = 60_000;
const QUERY_WORDS = 40;
const PAGE = 200;
const NOTE_PATH = /^memory\/(lessons|facts)\/[a-z0-9][a-z0-9-]*\.md$/;

const SYSTEM =
  "You turn one assistant conversation into project memory notes. Extract corrections and failures first (lessons, tag #lesson, path memory/lessons/<slug>.md), then stable project facts (tag #fact, path memory/facts/<slug>.md). " +
  "A note is a heading, 2-6 lines, the tag, and a last line: Source: \"<conversation title>\", <date>. " +
  "You are given existing notes (path, title, snippet). When a candidate is already covered, do not repeat it: return it with append: true and only the new lines, under the existing note's path. You cannot see a note's full text, so never rewrite one. " +
  "A candidate that contradicts an existing note goes to conflicts, never into notes. Facts worth the project brief go to brief. Lessons about the person rather than the project go to personal. " +
  "Never include transcripts, long quotes, secrets, credentials or personal contact details. Nothing to record is a valid answer: return empty lists. " +
  'Return JSON only: {"notes": [{"path": "memory/facts/<slug>.md", "markdown": "<note>", "append": false}], "brief": ["<fact>"], "conflicts": [{"path": "<existing note>", "existing": "<what it says>", "candidate": "<what the conversation says>"}], "personal": ["<lesson>"]}';
const answer = z.object({
  notes: z.array(z.object({ path: z.string(), markdown: z.string().min(1), append: z.boolean().optional() })).default([]),
  brief: z.array(z.string()).default([]),
  conflicts: z.array(z.object({ path: z.string(), existing: z.string(), candidate: z.string() })).default([]),
  personal: z.array(z.string()).default([])
});

interface Job {
  key: string;
  thread_id: string;
  project_id: string;
  through_seq: number;
  title: string;
  prompt: string;
  state: "queued" | "done" | "failed";
}
export type DistillOutcome = "queued" | "done" | "nothing";

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function registerBatchDistill(ctx: Context, h: BatchDeps) {
  const words = () => MEMORY_WORDS(localeOf(ctx));
  const files = () => {
    const f = ctx.get("files") as FilesLike | undefined;
    if (!f) throw new Error("Files is not available");
    return f;
  };
  const settings = () => memorySettings(ctx.get("settings")?.get() ?? {});
  const llm = () => {
    const l = ctx.get("llm") as LlmLike | undefined;
    if (!l) throw new Error("the worker model is not available");
    return l;
  };

  // review.md is edited read-modify-write: one writer at a time
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };
  const edit = (projectId: string, path: string, change: (body: string | null) => string) =>
    exclusive(async () => {
      const f = files();
      const was = await f.read(projectId, path);
      const saved = await f.save(projectId, path, change(was?.body ?? null), { expect: was ? (was.hash ?? null) : null, message: "Distill memory" });
      if (!saved.ok) throw new Error(`${path} changed while it was being updated`);
    });
  /** Appends lines to the end of a `## heading` section, adding the section when it is missing. */
  const under = (body: string, heading: string, lines: string[]): string => {
    if (!lines.length) return body;
    const text = lines.join("\n");
    const start = body.split("\n").findIndex((l) => l.trim() === `## ${heading}`);
    if (start < 0) return `${body.replace(/\n*$/, "\n")}\n## ${heading}\n\n${text}\n`;
    const rows = body.split("\n");
    let end = rows.findIndex((l, i) => i > start && l.startsWith("## "));
    if (end < 0) end = rows.length;
    while (end > start + 1 && !rows[end - 1]!.trim()) end--;
    rows.splice(end, 0, text);
    return rows.join("\n").replace(/\n*$/, "\n");
  };

  const undistilled = (projectId: string, skipThread?: string) =>
    h.reader()
      .conversations(projectId, { surfaces: ["assistant"], archived: "any", limit: 200 })
      .filter((c) => c.id !== skipThread && !c.itemId && !c.origins.length && c.lastSeq > (h.watermark(projectId, c.id) ?? 0));

  async function gather(projectId: string, c: ConversationSummary, from: number) {
    const reader = h.reader();
    const lines: string[] = [];
    let size = 0;
    let through = from;
    for (let full = false; !full; ) {
      const page = reader.conversationMessages(projectId, c.id, { afterSeq: through, limit: PAGE });
      if (!page?.length) break;
      for (const l of page) {
        const text = `${l.role === "user" ? "User" : "Assistant"}: ${l.text}`;
        if (lines.length && size + text.length + 1 > CONVERSATION_MAX) { full = true; break; }
        lines.push(text);
        size += text.length + 1;
        through = l.seq;
      }
    }
    const transcript = lines.join("\n");
    // existing notes the first pass can see: no model call, full text, any word
    const query = recallQuery(transcript, QUERY_WORDS);
    const hits = query ? (await ctx.get("notes")!.search(projectId, { query, match: "any", folder: "memory", limit: CANDIDATES_MAX * 3 })).hits : [];
    const seen = new Set<string>();
    const candidates: string[] = [];
    let chars = 0;
    for (const hit of hits) {
      if (seen.has(hit.path) || hit.path === "memory/review.md" || hit.path === "memory/README.md") continue;
      const line = `- ${hit.path} — ${hit.title ?? hit.path}: ${hit.snippet.replace(/\s+/g, " ").trim()}`;
      if (candidates.length >= CANDIDATES_MAX || chars + line.length > CANDIDATE_CHARS) break;
      seen.add(hit.path);
      candidates.push(line);
      chars += line.length + 1;
    }
    const prompt = `CONVERSATION "${c.title}" (${day(c.createdAt)} to ${day(c.updatedAt)})\n${transcript}\n\nEXISTING NOTES (${candidates.length})\n${candidates.join("\n") || "(none)"}`;
    return { through, prompt };
  }

  async function apply(job: Job, result: z.infer<typeof answer>, batched: boolean) {
    const { project_id: projectId } = job;
    const w = words();
    let written = 0;
    for (const note of result.notes) {
      if (!NOTE_PATH.test(note.path)) continue;
      await edit(projectId, note.path, (body) => (body === null ? note.markdown.trimEnd() + "\n" : `${body.replace(/\n*$/, "\n")}\n${note.markdown.trimEnd()}\n`));
      written++;
    }
    await edit(projectId, "memory/review.md", (body) => {
      let out = body ?? "";
      out = under(out, w("headingBrief"), result.brief.map((b) => `- ${b} (from "${job.title}")`));
      out = under(out, w("headingConflicts"), result.conflicts.map((c) => `- ${c.path}\n  - Existing: ${c.existing}\n  - New: ${c.candidate} (from "${job.title}")`));
      out = under(out, w("headingPersonal"), result.personal.map((p) => `- ${p} (from "${job.title}")`));
      return under(out, w("headingLog"), [w(batched ? "logBatch" : "logStandard", { date: day(Date.now()), title: job.title, notes: String(written) })]);
    });
    // the watermark moves only now, and never backwards
    h.db(projectId).prepare(
      "INSERT INTO plugin_memory_watermarks (thread_id, project_id, seq, at) VALUES (?, ?, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET seq = MAX(seq, excluded.seq), at = excluded.at"
    ).run(job.thread_id, projectId, job.through_seq, Date.now());
  }

  const setState = (job: Job, state: Job["state"], error: string | null = null) =>
    h.db(job.project_id).prepare("UPDATE plugin_memory_jobs SET state = ?, error = ?, at = ? WHERE key = ?").run(state, error, Date.now(), job.key);

  /** Asks (or collects) the job's answer and files it. `outcome` is how the batch ended when this is a landing; a failed or expired one was answered by a standard call. */
  async function run(job: Job, outcome?: string): Promise<DistillOutcome> {
    try {
      const result = await llm().completeJson(answer, {
        system: SYSTEM,
        user: job.prompt,
        maxTokens: 8000,
        purpose: "plugin:memory:distill",
        delivery: "batch",
        key: job.key,
        timeoutMs: 0
      });
      await apply(job, result, outcome === undefined || outcome === "succeeded");
      setState(job, "done");
      return "done";
    } catch (err) {
      // ponytail: the landing is what a batch failure falls back from; a standard call that fails stays failed until the next pass
      if ((err as Error)?.name === "BatchPending") return "queued";
      setState(job, "failed", errorMessage(err));
      throw err;
    }
  }

  /** Reads one conversation from its watermark and sends it through the Batch API; the callers check that the worker batches. */
  async function distill(projectId: string, threadId: string): Promise<DistillOutcome> {
    if (!(await files().read(projectId, "memory/README.md"))) throw new Error("memory is not set up in this project");
    const c = h.find(projectId, threadId);
    const from = h.watermark(projectId, threadId) ?? 0;
    if (c.lastSeq <= from) return "nothing";
    const { through, prompt } = await gather(projectId, c, from);
    if (through <= from) return "nothing";
    const key = `${KEY}${projectId}:${threadId}:${from}-${through}`;
    const db = h.db(projectId);
    let job = db.prepare("SELECT * FROM plugin_memory_jobs WHERE key = ?").get(key) as Job | undefined;
    // a pending job keeps the prompt it was sent with: asking again with another prompt would send a new request
    if (job?.state === "queued") return run(job);
    db.prepare("INSERT OR REPLACE INTO plugin_memory_jobs (key, thread_id, project_id, through_seq, title, prompt, state, at) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)").run(key, threadId, projectId, through, c.title, prompt, Date.now());
    job = db.prepare("SELECT * FROM plugin_memory_jobs WHERE key = ?").get(key) as Job;
    return run(job);
  }

  const batching = async () => settings().distillBatch && (await llm().workerBatches());

  ctx.effect(() => ctx.on("llm/batchLanded", ({ key, outcome }) => {
    if (!key.startsWith(KEY)) return;
    const projectId = key.slice(KEY.length).split(":")[0]!;
    const job = h.db(projectId).prepare("SELECT * FROM plugin_memory_jobs WHERE key = ?").get(key) as Job | undefined;
    if (job?.state === "queued") void run(job, outcome).catch((err) => ctx.logger("memory").warn(`distill ${key}: ${errorMessage(err)}`));
  }), "memory batch landing");

  // Distill a conversation once it has been idle for a while; only with batching on, where a call costs half.
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  ctx.effect(() => () => timers.forEach(clearTimeout), "memory idle timers");
  ctx.effect(() => ctx.on("agent/run-ended", (_run, thread) => {
    const { distillBatch, distillIdleMinutes } = settings();
    if (!distillBatch || thread.surface !== "assistant" || thread.itemId || thread.origins?.length) return;
    const id = `${thread.projectId}:${thread.id}`;
    clearTimeout(timers.get(id));
    const timer = setTimeout(() => {
      timers.delete(id);
      void batching()
        .then((on) => (on ? distill(thread.projectId, thread.id) : undefined))
        .catch((err) => ctx.logger("memory").warn(`distill on idle ${thread.id}: ${errorMessage(err)}`));
    }, distillIdleMinutes * 60_000);
    timer.unref?.();
    timers.set(id, timer);
  }), "memory distill on idle");

  return {
    batching,
    /** Every undistilled free conversation, one by one; a failure stops no other. */
    async distillAll(projectId: string, skipThread?: string) {
      const out: { id: string; title: string; outcome: DistillOutcome | "failed"; error?: string }[] = [];
      for (const c of undistilled(projectId, skipThread)) {
        try {
          out.push({ id: c.id, title: c.title, outcome: await distill(projectId, c.id) });
        } catch (err) {
          out.push({ id: c.id, title: c.title, outcome: "failed", error: errorMessage(err) });
        }
      }
      return out;
    }
  };
}
