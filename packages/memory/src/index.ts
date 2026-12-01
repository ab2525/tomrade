import type {} from "cordis";
import type { Context } from "cordis";
import { z } from "zod";
import { contract, type ConversationSummary } from "@tomradex/contracts";
import type {} from "@tomradex/db";
import { applyRecall } from "./recall.js";
import { MEMORY_SECTION } from "./settings.js";
import { DISTILL_PLAYBOOK } from "./distill.js";
import { registerSetup } from "./setup.js";
import { JOBS_MIGRATION, JOBS_TABLE, registerBatchDistill } from "./batch.js";
import { defineTool, requireProjectId, type ToolInvocation } from "@tomradex/tools";

export { MEMORY_WORDS } from "./words.js";

declare module "cordis" {
  interface Events {
    // declared by @tomradex/agent; repeated so this package never imports it
    "agent/thread-deleted"(projectId: string, threadId: string): void;
  }
}

const MIGRATIONS = [
  {
    version: 1,
    up: "CREATE TABLE IF NOT EXISTS plugin_memory_watermarks (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL)"
  },
  JOBS_MIGRATION
];
const TABLES = { plugin_memory_watermarks: { project: "project_id", export: { order: "thread_id", private: true } }, ...JOBS_TABLE } as const;

const PAGE = 200;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export default {
  name: "memory",
  inject: ["agent", "tools", "db"],
  apply(ctx: Context) {
    ctx.db.migrate("memory", MIGRATIONS, { tables: TABLES });
    const db = (projectId: string) => ctx.db.for(projectId);
    const reader = () => {
      const agent = contract(ctx, "agent");
      if (!agent) throw new Error("the assistant is not available");
      return agent;
    };
    const watermark = (projectId: string, id: string) =>
      (db(projectId).prepare("SELECT seq FROM plugin_memory_watermarks WHERE thread_id = ?").get(id) as { seq: number } | undefined)?.seq;
    // ponytail: the contract lists at most 200 conversations, so older ones read as unknown; add a lookup by id when that bites
    const find = (projectId: string, id: string): ConversationSummary => {
      const hit = reader().conversations(projectId, { surfaces: ["assistant", "code", "doctor"], archived: "any", limit: 200 }).find((c) => c.id === id);
      if (!hit) throw new Error(`No conversation "${id}" in this project. Call list_conversations for the ids.`);
      return hit;
    };

    ctx.effect(() => ctx.on("agent/thread-deleted", (projectId, threadId) => {
      db(projectId).prepare("DELETE FROM plugin_memory_watermarks WHERE thread_id = ?").run(threadId);
    }), "memory watermark cleanup");

    ctx.inject(["settings"], (c) => void c.settings.register(MEMORY_SECTION));
    ctx.inject(["notes", "settings"], (c) => applyRecall(c));

    ctx.tools.kit("memory", "past assistant conversations and project memory");

    ctx.tools.register(defineTool({
      name: "list_conversations",
      kit: "memory",
      title: "List past conversations",
      mcp: "run",
      readOnly: true,
      description:
        "Past Assistant conversations, newest first, one per line: id · title · updated date · archived? · origins · lastSeq · distilledThrough. " +
        "By default only free conversations (not tied to a ticket or a routine) and never this one; `all: true` adds those. `undistilled: true` keeps conversations with messages past their distilled watermark. `since` is an ISO date.",
      input: z.object({
        since: z.string().optional(),
        undistilled: z.boolean().optional(),
        all: z.boolean().optional(),
        surface: z.enum(["assistant", "doctor"]).optional(),
        limit: z.number().int().min(1).max(200).optional()
      }),
      execute: (args, inv) => {
        const projectId = requireProjectId("list_conversations", undefined, inv);
        const since = args.since ? Date.parse(args.since) : undefined;
        if (since !== undefined && Number.isNaN(since)) throw new Error(`"${args.since}" is not an ISO date`);
        const rows = reader()
          .conversations(projectId, { surfaces: [args.surface ?? "assistant"], archived: "any", limit: 200, ...(since !== undefined && { since }) })
          .filter((c) => c.id !== inv.run?.threadId && (args.all || (!c.itemId && !c.origins.length)))
          .map((c) => ({ c, mark: watermark(projectId, c.id) ?? 0 }))
          .filter(({ c, mark }) => !args.undistilled || c.lastSeq > mark)
          .slice(0, args.limit ?? 50);
        if (!rows.length) return "No conversations match.";
        return rows.map(({ c, mark }) => [c.id, c.title, `updated ${day(c.updatedAt)}`, c.archived ? "archived" : "", c.origins.join(", "), `lastSeq ${c.lastSeq}`, `distilledThrough ${mark}`].join(" · ")).join("\n");
      }
    }));

    ctx.tools.register(defineTool({
      name: "read_conversation",
      kit: "memory",
      title: "Read a past conversation",
      mcp: "run",
      readOnly: true,
      description:
        "What was said in one past conversation: its title and dates, then `User:` and `Assistant:` lines, oldest first, after `afterSeq`. Long ones stop at `maxChars` (16000 by default, 48000 at most) with the afterSeq to continue from. The result ends with `lastSeq read`, the number to hand to mark_conversation_distilled.",
      input: z.object({ id: z.string().min(1), afterSeq: z.number().int().min(0).optional(), maxChars: z.number().int().min(1).max(48000).optional() }),
      execute: (args, inv) => {
        const projectId = requireProjectId("read_conversation", undefined, inv);
        const agent = reader();
        const max = args.maxChars ?? 16000;
        let last = args.afterSeq ?? 0;
        const out: string[] = [];
        let size = 0;
        let more = false;
        for (;;) {
          const lines = agent.conversationMessages(projectId, args.id, { afterSeq: last, limit: PAGE });
          if (lines === null) throw new Error(`No conversation "${args.id}" in this project. Call list_conversations for the ids.`);
          if (!lines.length) break;
          for (const l of lines) {
            const text = `${l.role === "user" ? "User" : "Assistant"}: ${l.text}`;
            if (out.length && size + text.length + 1 > max) { more = true; break; }
            out.push(text);
            size += text.length + 1;
            last = l.seq;
          }
          if (more) break;
        }
        let header: string[] = [];
        try {
          const c = find(projectId, args.id);
          header = [`${c.title} (created ${day(c.createdAt)}, updated ${day(c.updatedAt)})`];
        } catch { /* older than the contract lists: read without a header */ }
        return [...header, ...out, ...(more ? [`More: call read_conversation again with afterSeq=${last}`] : []), `lastSeq read: ${last}`].join("\n");
      }
    }));

    ctx.tools.register(defineTool({
      name: "mark_conversation_distilled",
      kit: "memory",
      title: "Mark a conversation distilled",
      mcp: "run",
      description: "Record that a conversation has been distilled into notes through message `throughSeq` (the `lastSeq read` of read_conversation). Never moves backwards; refuses a number past the conversation's last message.",
      input: z.object({ id: z.string().min(1), throughSeq: z.number().int().min(0) }),
      execute: (args, inv) => {
        const projectId = requireProjectId("mark_conversation_distilled", undefined, inv);
        const c = find(projectId, args.id);
        if (args.throughSeq > c.lastSeq) throw new Error(`throughSeq ${args.throughSeq} is past this conversation's last message (${c.lastSeq}).`);
        const previous = watermark(projectId, args.id) ?? null;
        const seq = Math.max(previous ?? 0, args.throughSeq);
        db(projectId).prepare(
          "INSERT INTO plugin_memory_watermarks (thread_id, project_id, seq, at) VALUES (?, ?, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET seq = excluded.seq, at = excluded.at"
        ).run(args.id, projectId, seq, Date.now());
        return { id: args.id, distilledThrough: seq, previous };
      },
      revert: (args, result, inv: ToolInvocation) => {
        const projectId = requireProjectId("mark_conversation_distilled", undefined, inv);
        const { previous } = result as { previous: number | null };
        if (previous === null) db(projectId).prepare("DELETE FROM plugin_memory_watermarks WHERE thread_id = ?").run(args.id);
        else db(projectId).prepare("UPDATE plugin_memory_watermarks SET seq = ? WHERE thread_id = ?").run(previous, args.id);
      }
    }));

    const batch = registerBatchDistill(ctx, { reader, db, find, watermark });
    ctx.tools.register(defineTool({
      name: "distill_memory_batch",
      kit: "memory",
      title: "Distill memory through the Batch API",
      mcp: "run",
      description:
        "Sends every undistilled free conversation through the Batch API, one request each at half price; Tomrade writes the notes when each answer lands, so nothing more is needed here. " +
        "Answers `batched: false` when the Memory setting is off or the worker cannot batch: then distill by hand, as the playbook says.",
      input: z.object({}),
      execute: async (_args, inv) => {
        const projectId = requireProjectId("distill_memory_batch", undefined, inv);
        if (!(await batch.batching())) return { batched: false, note: "Batching is off for memory or for the worker profile. Distill the conversations yourself, following the playbook." };
        const conversations = await batch.distillAll(projectId, inv.run?.threadId);
        return { batched: true, conversations, note: "Notes are written when each batch lands. End the session now." };
      }
    }));

    registerSetup(ctx);
    // the Agent service (not its reader contract) takes playbooks; absent in a bare test bed
    (ctx.get("agent") as unknown as { playbook?: (p: typeof DISTILL_PLAYBOOK) => void }).playbook?.(DISTILL_PLAYBOOK);
  }
};
