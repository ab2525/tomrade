import { describe, expect, it } from "vitest";
import type { Context } from "cordis";
import { fresh, settle } from "@tomradex/testkit";
import { Tools } from "@tomradex/tools";
import memory from "@tomradex/memory";

type Hit = { path: string; title: string | null; snippet: string };
const user = (text: string) => ({ role: "user", block: { type: "text", text } });
const reply = { role: "agent", block: { type: "text", text: "ok" } };

async function boot(opts: { hits?: Hit[]; recall?: boolean; recallHits?: number; fail?: boolean } = {}) {
  const calls: unknown[] = [];
  const bag = await fresh({
    plugins: [
      Tools,
      { name: "fake-agent", apply: (ctx: Context) => void ctx.provide("agent", {} as never) },
      { name: "fake-settings", apply: (ctx: Context) => void ctx.provide("settings", { register: () => {}, get: () => ({ memory: { recall: opts.recall ?? true, recallHits: opts.recallHits ?? 3 } }) } as never) },
      {
        name: "fake-notes",
        apply: (ctx: Context) => void ctx.provide("notes", {
          search: async (_p: string, input: unknown) => {
            calls.push(input);
            if (opts.fail) throw new Error("index down");
            return { hits: opts.hits ?? [], total: 0, terms: [], tags: [] };
          }
        } as never)
      },
      memory as never
    ]
  });
  await settle();
  const turn = async (over: Record<string, unknown> = {}) => {
    const input = { projectId: bag.project.id, purpose: "backlog", input: { kind: "text", text: "How do we deploy the staging server?" }, messages: [user("How do we deploy the staging server?")], ...over } as { recall?: string };
    await bag.ctx.parallel("agent/prepare-turn", input as never);
    return input;
  };
  return { ...bag, turn, calls };
}

const hit = (n: number, snippet = "snippet"): Hit => ({ path: `memory/n${n}.md`, title: `Note ${n}`, snippet });

describe("memory recall", () => {
  it("lists the hits on the first message, searching memory/ for any of the distinctive words", async () => {
    const { turn, calls } = await boot({ hits: [hit(1, "deploy via CI"), hit(2)] });
    const input = await turn();
    expect(input.recall).toBe("Memory notes that may bear on this conversation (read one with read_file before relying on it):\n- memory/n1.md — Note 1: deploy via CI\n- memory/n2.md — Note 2: snippet");
    expect(calls).toEqual([{ query: "deploy staging server", match: "any", folder: "memory", limit: 3 }]);
  });

  it("recalls nothing on a second message", async () => {
    const { turn } = await boot({ hits: [hit(1)] });
    expect((await turn({ messages: [user("first"), reply, user("How do we deploy?")] })).recall).toBeUndefined();
  });

  it("recalls nothing for ticket or other purposes, non-text input, or when the setting is off", async () => {
    const on = await boot({ hits: [hit(1)] });
    expect((await on.turn({ purpose: "code" })).recall).toBeUndefined();
    expect((await on.turn({ purpose: "general" })).recall).toBeUndefined();
    expect((await on.turn({ input: { kind: "answer" } })).recall).toBeUndefined();
    const off = await boot({ hits: [hit(1)], recall: false });
    expect((await off.turn()).recall).toBeUndefined();
    expect(off.calls).toEqual([]);
  });

  it("recalls nothing when memory/ has no matches or does not exist", async () => {
    const { turn } = await boot({ hits: [] });
    expect((await turn()).recall).toBeUndefined();
  });

  it("asks for as many notes as the setting says", async () => {
    const { turn, calls } = await boot({ hits: [hit(1)], recallHits: 5 });
    await turn();
    expect((calls[0] as { limit: number }).limit).toBe(5);
  });

  it("caps the section at 1200 characters", async () => {
    const { turn } = await boot({ hits: [1, 2, 3, 4, 5].map((n) => hit(n, "x".repeat(400))), recallHits: 5 });
    const { recall } = await turn();
    expect(recall!.length).toBeLessThanOrEqual(1200);
    expect(recall).toContain("memory/n1.md");
  });

  it("swallows a failing search", async () => {
    const { turn } = await boot({ fail: true });
    expect((await turn()).recall).toBeUndefined();
  });

  it("keeps CJK runs and drops short words and stopwords", async () => {
    const { turn, calls } = await boot({ hits: [hit(1)] });
    await turn({ input: { kind: "text", text: "部署流程 is it ok for the db?" } });
    expect((calls[0] as { query: string }).query).toBe("部署流程");
  });
});
