import { describe, expect, it } from "vitest";
import type { Context } from "cordis";
import { fresh, settle } from "@tomradex/testkit";
import { Tools } from "@tomradex/tools";
import type { ConversationLine, ConversationSummary } from "@tomradex/contracts";
import memory from "@tomradex/memory";

const T = Date.parse("2026-03-04T10:00:00Z");
const conv = (id: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({ id, title: `T-${id}`, surface: "assistant", archived: false, itemId: null, origins: [], createdAt: T, updatedAt: T, lastSeq: 3, ...over });
const lines = (n: number): ConversationLine[] => Array.from({ length: n }, (_, i) => ({ seq: i + 1, role: i % 2 ? "agent" : "user", text: `line ${i + 1}`, at: T }));

async function boot(enabled = true) {
  const list = [conv("free"), conv("ticket", { itemId: "i1" }), conv("routine", { origins: ["Routine"] }), conv("me"), conv("doc", { surface: "doctor" }), conv("long", { lastSeq: 450 })];
  const fake = {
    conversations: (_p: string, o: { surfaces?: string[] } = {}) => list.filter((c) => (o.surfaces ?? ["assistant"]).includes(c.surface)),
    conversationMessages: (_p: string, id: string, o: { afterSeq?: number; limit?: number } = {}) => {
      const c = list.find((x) => x.id === id);
      return c ? lines(c.lastSeq).filter((l) => l.seq > (o.afterSeq ?? 0)).slice(0, o.limit ?? 200) : null;
    }
  };
  const bag = await fresh({
    plugins: [Tools, ...(enabled ? [{ name: "fake-agent", apply: (ctx: Context) => void ctx.provide("agent", fake as never) }, memory as never] : [])]
  });
  await settle();
  const { ctx, project } = bag;
  const run = (name: string, args: Record<string, unknown>, threadId = "me") =>
    ctx.tools.execute(name, args, { by: "ai:test", projectId: project.id, run: { id: "r1", threadId, projectId: project.id } as never }) as Promise<unknown>;
  const marks = () => bag.db.prepare("SELECT thread_id, seq FROM plugin_memory_watermarks ORDER BY thread_id").all() as { thread_id: string; seq: number }[];
  return { ...bag, run, marks };
}

describe("memory plugin", () => {
  it("registers nothing while it is not loaded", async () => {
    const { ctx } = await boot(false);
    expect(ctx.tools.get("list_conversations")).toBeUndefined();
  });

  it("is offered only to run-bound agents", async () => {
    const { ctx } = await boot();
    for (const n of ["list_conversations", "read_conversation", "mark_conversation_distilled"]) expect(ctx.tools.get(n)?.mcp).toBe("run");
  });

  it("lists free conversations without the caller; all adds ticket and routine ones", async () => {
    const { run } = await boot();
    const ids = (s: unknown) => (s as string).split("\n").map((l) => l.split(" · ")[0]);
    expect(ids(await run("list_conversations", {}))).toEqual(["free", "long"]);
    expect(ids(await run("list_conversations", { all: true }))).toEqual(["free", "ticket", "routine", "long"]);
    expect(ids(await run("list_conversations", { surface: "doctor" }))).toEqual(["doc"]);
    expect(await run("list_conversations", { since: "2026-03-04T10:00:00Z" })).toContain("free · T-free · updated 2026-03-04 ·  ·  · lastSeq 3 · distilledThrough 0");
  });

  it("keeps watermarks monotonic, honours undistilled, refuses past lastSeq and reverts", async () => {
    const { ctx, run, marks } = await boot();
    await expect(run("mark_conversation_distilled", { id: "free", throughSeq: 4 })).rejects.toThrow(/past/);
    const first = await run("mark_conversation_distilled", { id: "free", throughSeq: 2 });
    const second = await run("mark_conversation_distilled", { id: "free", throughSeq: 1 });
    expect(marks()).toEqual([{ thread_id: "free", seq: 2 }]);
    expect(await run("list_conversations", { undistilled: true })).toContain("free");
    await run("mark_conversation_distilled", { id: "free", throughSeq: 3 });
    expect((await run("list_conversations", { undistilled: true }) as string).split(" · ")[0]).toBe("long");
    const tool = ctx.tools.get("mark_conversation_distilled")!;
    const inv = { by: "ai:test", projectId: ctx.projects.list()[0]!.id } as never;
    await tool.revert!({ id: "free", throughSeq: 1 } as never, second, inv);
    expect(marks()).toEqual([{ thread_id: "free", seq: 2 }]);
    await tool.revert!({ id: "free", throughSeq: 2 } as never, first, inv);
    expect(marks()).toEqual([]);
  });

  it("pages a long conversation so every line appears once", async () => {
    const { run } = await boot();
    const seen: string[] = [];
    let after = 0;
    for (let i = 0; i < 100; i++) {
      const out = (await run("read_conversation", { id: "long", afterSeq: after, maxChars: 1000 })) as string;
      seen.push(...out.split("\n").filter((l) => /^(User|Assistant): /.test(l)));
      const more = /afterSeq=(\d+)/.exec(out);
      expect(out).toMatch(/lastSeq read: \d+/);
      if (!more) break;
      after = Number(more[1]);
    }
    expect(seen).toHaveLength(450);
    expect(new Set(seen).size).toBe(450);
    await expect(run("read_conversation", { id: "nope" })).rejects.toThrow(/No conversation/);
  });

  it("drops a watermark when its thread is deleted", async () => {
    const { ctx, run, marks, project } = await boot();
    await run("mark_conversation_distilled", { id: "free", throughSeq: 1 });
    ctx.emit("agent/thread-deleted", project.id, "free");
    expect(marks()).toEqual([]);
  });
});
