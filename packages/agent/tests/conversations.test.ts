import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { fresh, settle } from "@tomradex/testkit";
import { Agent } from "@tomradex/agent";
import { Tools } from "@tomradex/tools";
import { Settings } from "@tomradex/settings";

const setup = async () => {
  const { ctx, project } = await fresh({ plugins: [Tools, [Settings, { path: path.join(mkdtempSync(path.join(os.tmpdir(), "tomrade-conv-")), "settings.json") }], Agent] });
  await settle();
  return { ctx, project, store: ctx.agent.store };
};

it("lists assistant conversations by default, never probes, with archived, since, lastSeq and origins", async () => {
  const { ctx, project, store } = await setup();
  try {
    const a = ctx.agent.newThread(project.id, "test");
    const b = ctx.agent.newThread(project.id, "test");
    const code = ctx.agent.newThread(project.id, "test");
    const probe = ctx.agent.newThread(project.id, "test");
    store.touchThread(project.id, code.id, { surface: "code" });
    store.touchThread(project.id, probe.id, { surface: "probe" });
    store.appendMessage(project.id, a.id, "user", { type: "text", text: "hi" }, null);
    store.appendMessage(project.id, a.id, "agent", { type: "text", text: "hello" }, null);
    store.setArchived(project.id, b.id, true);
    ctx.agent.threadOrigins((_p, threads) => threads.map((t) => [t.id, "Routine X"] as [string, string]));

    const all = ctx.agent.conversations(project.id);
    expect(all.map((c) => c.id).sort()).toEqual([a.id, b.id].sort());
    const ca = all.find((c) => c.id === a.id)!;
    expect(ca).toMatchObject({ surface: "assistant", archived: false, lastSeq: 2, origins: ["Routine X"] });
    expect(all.find((c) => c.id === b.id)).toMatchObject({ archived: true, lastSeq: 0 });

    expect(ctx.agent.conversations(project.id, { archived: false }).map((c) => c.id)).toEqual([a.id]);
    expect(ctx.agent.conversations(project.id, { archived: true }).map((c) => c.id)).toEqual([b.id]);
    expect(ctx.agent.conversations(project.id, { surfaces: ["code"] }).map((c) => c.id)).toEqual([code.id]);
    expect(ctx.agent.conversations(project.id, { since: ca.updatedAt + 1 }).map((c) => c.id)).not.toContain(a.id);
    expect(ctx.agent.conversations(project.id, { since: ca.updatedAt }).map((c) => c.id)).toContain(a.id);
    expect(ctx.agent.conversations(project.id, { limit: 1 })).toHaveLength(1);
  } finally { await ctx.fiber.dispose(); }
});

it("returns text and question lines only, pages on afterSeq, and null for an unknown thread", async () => {
  const { ctx, project, store } = await setup();
  try {
    const t = ctx.agent.newThread(project.id, "test");
    const add = (role: "user" | "agent" | "system", block: Parameters<typeof store.appendMessage>[3]) => store.appendMessage(project.id, t.id, role, block, null);
    add("user", { type: "text", text: "  one " }); // 1
    add("agent", { type: "trace", tool: "x", args: {}, ok: true, summary: "s", ms: 1 }); // 2
    add("agent", { type: "text", text: "   " }); // 3
    add("system", { type: "text", text: "secret" }); // 4
    add("agent", { type: "question", id: "q", text: "which?" }); // 5
    add("agent", { type: "note", text: "n" }); // 6
    add("agent", { type: "error", text: "e" }); // 7
    add("agent", { type: "text", text: "last" }); // 8

    const lines = ctx.agent.conversationMessages(project.id, t.id)!;
    expect(lines.map((l) => [l.seq, l.role, l.text])).toEqual([[1, "user", "one"], [5, "agent", "which?"], [8, "agent", "last"]]);
    expect(ctx.agent.conversationMessages(project.id, t.id, { afterSeq: 1 })!.map((l) => l.seq)).toEqual([5, 8]);
    expect(ctx.agent.conversationMessages(project.id, t.id, { afterSeq: 8 })).toEqual([]);
    expect(ctx.agent.conversationMessages(project.id, t.id, { limit: 2 })!.map((l) => l.seq)).toEqual([1, 5]);
    expect(ctx.agent.conversationMessages(project.id, "nope")).toBeNull();
    // A row stamped with another project's id is not this project's.
    ctx.db.for(project.id).prepare("UPDATE plugin_agent_threads SET project_id = 'other' WHERE id = ?").run(t.id);
    expect(ctx.agent.conversationMessages(project.id, t.id)).toBeNull();
  } finally { await ctx.fiber.dispose(); }
});
