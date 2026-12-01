import { describe, expect, it } from "vitest";
import type { Context } from "cordis";
import { fresh, settle } from "@tomradex/testkit";
import { Tools } from "@tomradex/tools";
import { BatchPending } from "@tomradex/llm";
import type { ConversationSummary } from "@tomradex/contracts";
import memory from "@tomradex/memory";

const T = Date.parse("2026-03-04T10:00:00Z");
const conv = (id: string): ConversationSummary => ({ id, title: `T-${id}`, surface: "assistant", archived: false, itemId: null, origins: [], createdAt: T, updatedAt: T, lastSeq: 3 });
const ANSWER = {
  notes: [{ path: "memory/facts/deploy.md", markdown: "# Deploy\nUse CI.\n#fact\nSource: \"T-a\", 2026-03-04" }, { path: "../evil.md", markdown: "x" }],
  brief: ["Deploys go through CI"],
  conflicts: [],
  personal: []
};

async function boot(opts: { batch?: boolean; setting?: boolean } = {}) {
  const asked: { key?: string; user: string; delivery?: string }[] = [];
  const state = { held: true, failing: new Set<string>() };
  const files = new Map<string, string>([["memory/README.md", "# Memory\n"], ["memory/review.md", "# Distill memory\n\n## Brief candidates\n\n## Conflicts\n"]]);
  const searches: unknown[] = [];
  const list = [conv("a"), conv("b")];
  const bag = await fresh({
    plugins: [
      Tools,
      {
        name: "fake-agent",
        apply: (ctx: Context) => void ctx.provide("agent", {
          conversations: () => list,
          conversationMessages: (_p: string, _id: string, o: { afterSeq?: number }) =>
            [1, 2, 3].filter((n) => n > (o.afterSeq ?? 0)).map((seq) => ({ seq, role: seq % 2 ? "user" : "agent", text: `we deploy the staging server by CI ${seq}`, at: T }))
        } as never)
      },
      { name: "fake-settings", apply: (ctx: Context) => void ctx.provide("settings", { register: () => {}, get: () => ({ memory: { distillBatch: opts.setting ?? true } }) } as never) },
      { name: "fake-notes", apply: (ctx: Context) => void ctx.provide("notes", { search: async (_p: string, i: unknown) => (searches.push(i), { hits: [{ path: "memory/facts/ci.md", title: "CI", snippet: "CI deploys", marks: [], tags: [], line: 1, modifiedAt: 0 }] }) } as never) },
      {
        name: "fake-files",
        apply: (ctx: Context) => void ctx.provide("files", {
          read: async (_p: string, path: string) => (files.has(path) ? { body: files.get(path)!, hash: path + files.get(path)!.length } : null),
          save: async (_p: string, path: string, body: string) => (files.set(path, body), { ok: true })
        } as never)
      },
      {
        name: "fake-llm",
        apply: (ctx: Context) => void ctx.provide("llm", {
          workerBatches: async () => opts.batch ?? true,
          completeJson: async (_s: unknown, r: { key: string; user: string; delivery: string }) => {
            asked.push(r);
            if (state.failing.has(r.user.split("\n")[0]!)) throw new Error("model fell over");
            if (state.held) throw new BatchPending(r.key);
            return ANSWER;
          }
        } as never)
      },
      memory as never
    ]
  });
  await settle();
  const run = (name: string) => bag.ctx.tools.execute(name, {}, { by: "ai:test", projectId: bag.project.id, run: { id: "r1", threadId: "me", projectId: bag.project.id } as never }) as Promise<any>;
  const marks = () => bag.db.prepare("SELECT thread_id, seq FROM plugin_memory_watermarks ORDER BY thread_id").all() as { thread_id: string; seq: number }[];
  const jobs = () => bag.db.prepare("SELECT thread_id, state FROM plugin_memory_jobs ORDER BY thread_id").all() as { thread_id: string; state: string }[];
  return { ...bag, run, marks, jobs, files, asked, state, searches };
}

describe("distill_memory_batch", () => {
  it("steps aside when the setting or the worker's batching is off", async () => {
    for (const o of [{ setting: false }, { batch: false }]) {
      const t = await boot(o);
      expect((await t.run("distill_memory_batch")).batched).toBe(false);
      expect(t.asked).toEqual([]);
    }
  });

  it("sends one batched request per conversation, and writes notes and moves the watermark only when each lands", async () => {
    const t = await boot();
    const out = await t.run("distill_memory_batch");
    expect(out.conversations.map((c: { outcome: string }) => c.outcome)).toEqual(["queued", "queued"]);
    expect(t.asked.map((r) => r.delivery)).toEqual(["batch", "batch"]);
    expect(t.asked[0]!.user).toContain("- memory/facts/ci.md — CI: CI deploys");
    expect(t.searches[0]).toMatchObject({ match: "any", folder: "memory", limit: 600 });
    expect(t.marks()).toEqual([]);
    expect(t.jobs().map((j) => j.state)).toEqual(["queued", "queued"]);

    t.state.held = false;
    t.ctx.emit("llm/batchLanded", { key: t.asked[0]!.key!, outcome: "succeeded" });
    await settle();
    await new Promise((r) => setTimeout(r, 20));
    expect(t.marks()).toEqual([{ thread_id: "a", seq: 3 }]);
    expect(t.files.get("memory/facts/deploy.md")).toContain("Use CI.");
    expect([...t.files.keys()].some((p) => p.includes("evil"))).toBe(false);
    const review = t.files.get("memory/review.md")!;
    expect(review).toContain("- Deploys go through CI");
    expect(review).toContain('"T-a" distilled through the Batch API');
    expect(t.jobs()).toEqual([{ thread_id: "a", state: "done" }, { thread_id: "b", state: "queued" }]);
  });

  it("lets one failure pass without stopping the others, leaving its watermark where it was", async () => {
    const t = await boot();
    t.state.held = false;
    t.state.failing.add('CONVERSATION "T-a" (2026-03-04 to 2026-03-04)');
    const out = await t.run("distill_memory_batch");
    expect(out.conversations.map((c: { outcome: string }) => c.outcome)).toEqual(["failed", "done"]);
    expect(t.marks()).toEqual([{ thread_id: "b", seq: 3 }]);
    expect(t.jobs()).toEqual([{ thread_id: "a", state: "failed" }, { thread_id: "b", state: "done" }]);
  });
});
