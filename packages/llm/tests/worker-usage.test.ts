/**
 * Worker calls spend tokens — on a profile, or on the person's own Claude Code
 * or Codex limits — that no run shows. Each one is kept as numbers only, by
 * source and purpose, for the Usage pane.
 */
import { Context } from "cordis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Db } from "@tomradex/db";
import { Settings } from "@tomradex/settings";
import { Llm, collect, userMessage, type ChatEvent, type ChatModel } from "@tomradex/llm";
import os from "node:os";
import path from "node:path";

const schema = z.object({ n: z.number() });

/** Answers each call with the next reply, reporting `usage` every time. */
function scripted(replies: string[], usage: Extract<ChatEvent, { type: "usage" }>): ChatModel {
  return {
    capabilities: { tools: false, streaming: false, json: false },
    async *chat() {
      yield usage;
      yield { type: "text", delta: replies.shift() ?? "" };
      yield { type: "stop", reason: "end" };
    }
  };
}

async function setup() {
  const ctx = new Context();
  await ctx.plugin(Db, { dir: ":memory:" });
  await ctx.plugin(Settings, { path: path.join(os.tmpdir(), `tomrade-worker-usage-${Date.now()}-${Math.random()}.json`) });
  await ctx.plugin(Llm);
  return { ctx, llm: ctx.llm as unknown as Llm };
}

afterEach(() => vi.unstubAllGlobals());

it("keeps each call's tokens by source and purpose, a repair round included, and failures counted", async () => {
  const { ctx, llm } = await setup();
  const usage = { type: "usage", inputTokens: 15_000, cacheReadTokens: 14_000, outputTokens: 20 } as const;
  ctx.llm.lend({ id: "codex", title: "Codex", ready: async () => true, model: scripted(['{"n":1}', "nope", '{"n":2}', "no", "still no"], usage) });

  await ctx.llm.completeJson(schema, { system: "s", user: "a secret prompt", purpose: "similar" });
  await ctx.llm.completeJson(schema, { system: "s", user: "u", purpose: "similar" });
  await expect(ctx.llm.completeJson(schema, { system: "s", user: "u", purpose: "plan" })).rejects.toThrow(/schema validation/);

  const { today, week, range } = llm.workerUsage();
  expect(today).toMatchObject([
    { source: "lent:codex", title: "Codex", purpose: "similar", calls: 2, failed: 0, inputTokens: 45_000, cacheReadTokens: 42_000, outputTokens: 60, cacheHitRate: 42_000 / 45_000 },
    { source: "lent:codex", title: "Codex", purpose: "plan", calls: 1, failed: 1, inputTokens: 30_000, cacheReadTokens: 28_000, outputTokens: 40 }
  ]);
  // Every call was timed: the pane can show how long a worker waits on it.
  expect(today.map((r) => r.duration?.samples)).toEqual([2, 1]);
  expect(week).toMatchObject(today);
  // The range is seven local days, zeros included, and its totals are the calls themselves.
  expect(range.days).toHaveLength(7);
  const now = new Date();
  expect(range.days.at(-1)!.date).toBe(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`);
  expect(range.totals).toMatchObject({ calls: 3, failed: 1, inputTokens: 75_000, cacheReadTokens: 70_000, outputTokens: 100 });
  expect(range.purposes.map((p) => [p.purpose, p.calls])).toEqual([["similar", 2], ["plan", 1]]);
  // numbers only: nothing of what was asked or answered
  expect(JSON.stringify(ctx.db.hub.prepare("SELECT * FROM plugin_llm_worker_calls").all())).not.toMatch(/secret|"n"/);
});

it("names a profile by its title, and counts yesterday's calls in the week only", async () => {
  const { ctx, llm } = await setup();
  ctx.settings.set({ ...ctx.settings.get(), models: { profiles: [{ id: "ds", title: "DeepSeek", provider: "openai-compatible", baseURL: "http://localhost/v1", apiKey: "k", model: "deepseek-chat" }], roles: { worker: "" } } });
  vi.stubGlobal("fetch", async () => new Response('data: {"choices":[{"delta":{"content":"{\\"n\\":3}"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":900,"completion_tokens":7,"prompt_cache_hit_tokens":512}}\n\ndata: [DONE]\n\n', { status: 200 }));
  await ctx.llm.completeJson(schema, { system: "s", user: "u", purpose: "dependencies" });
  const tomorrow = Date.now() + 86_400_000;
  expect(llm.workerUsage(tomorrow).today).toEqual([]);
  expect(llm.workerUsage(tomorrow).week).toMatchObject([{ source: "profile:ds", title: "DeepSeek", purpose: "dependencies", calls: 1, failed: 0, inputTokens: 900, cacheReadTokens: 512, outputTokens: 7 }]);
});

it("answers the call when its numbers cannot be kept", async () => {
  const { ctx, llm } = await setup();
  ctx.llm.lend({ id: "claude-code", title: "Claude Code", ready: async () => true, model: scripted(['{"n":4}'], { type: "usage", inputTokens: 10, outputTokens: 2 }) });
  ctx.db.hub.exec("DROP TABLE plugin_llm_worker_calls");
  expect(await ctx.llm.completeJson(schema, { system: "s", user: "u", purpose: "inbox" })).toEqual({ n: 4 });
  expect(() => llm.workerUsage()).toThrow();
});

describe("the advisor role", () => {
  const profile = (id: string, model: string) => ({ id, title: id, provider: "openai-compatible", baseURL: "http://localhost/v1", apiKey: "k", model });
  /** Each model answers with its own number; `down` models fail. */
  function serve(down: string[] = []): string[] {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      const model = (JSON.parse(init.body) as { model: string }).model;
      asked.push(model);
      if (down.includes(model)) return new Response("overloaded", { status: 400 });
      const n = model === "strong" ? 9 : 1;
      return new Response(`data: {"choices":[{"delta":{"content":"{\\"n\\":${n}}"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":5}}\n\ndata: [DONE]\n\n`, { status: 200 });
    });
    return asked;
  }
  async function withRoles(roles: { worker: string; advisor?: string }) {
    const env = await setup();
    env.ctx.settings.set({ ...env.ctx.settings.get(), models: { profiles: [profile("cheap", "cheap"), profile("strong", "strong")], roles } });
    return env;
  }

  it("answers the calls marked as judgements, and Usage says it did", async () => {
    const { ctx, llm } = await withRoles({ worker: "cheap", advisor: "strong" });
    const asked = serve();
    expect(await ctx.llm.completeJson(schema, { system: "s", user: "u", purpose: "plan", role: "advisor" })).toEqual({ n: 9 });
    expect(await ctx.llm.completeJson(schema, { system: "s", user: "u", purpose: "plan" })).toEqual({ n: 1 });
    expect(asked).toEqual(["strong", "cheap"]);
    expect(llm.workerUsage().today.map((r) => [r.source, r.role])).toEqual(expect.arrayContaining([["profile:strong", "advisor"], ["profile:cheap", "worker"]]));
  });

  it("leaves them to the worker when unset or its profile is gone", async () => {
    for (const roles of [{ worker: "cheap" }, { worker: "cheap", advisor: "" }, { worker: "cheap", advisor: "removed" }]) {
      const { ctx, llm } = await withRoles(roles);
      const asked = serve();
      expect(await ctx.llm.completeJson(schema, { system: "s", user: "u", role: "advisor" })).toEqual({ n: 1 });
      expect(asked).toEqual(["cheap"]);
      expect(llm.workerUsage().today).toMatchObject([{ source: "profile:cheap", role: "worker" }]);
    }
  });

  it("hands the call to the worker when the advisor cannot answer", async () => {
    const { ctx, llm } = await withRoles({ worker: "cheap", advisor: "strong" });
    const asked = serve(["strong"]);
    expect(await ctx.llm.completeJson(schema, { system: "s", user: "u", role: "advisor", repair: false })).toEqual({ n: 1 });
    expect(asked.at(-1)).toBe("cheap");
    expect(llm.workerUsage().today).toEqual(expect.arrayContaining([expect.objectContaining({ source: "profile:strong", role: "advisor", failed: 1 })]));
  });

  it("chats through llm.for(\"advisor\"), the worker's model while none is picked", async () => {
    const asked = serve();
    const picked = await withRoles({ worker: "cheap", advisor: "strong" });
    await collect(picked.ctx.llm.for("advisor").chat({ system: "s", messages: [userMessage("u")] }));
    const unset = await withRoles({ worker: "cheap" });
    await collect(unset.ctx.llm.for("advisor").chat({ system: "s", messages: [userMessage("u")] }));
    expect(asked).toEqual(["strong", "cheap"]);
  });
});
