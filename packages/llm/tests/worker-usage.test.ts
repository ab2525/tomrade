/**
 * Worker calls spend tokens — on a profile, or on the person's own Claude Code
 * or Codex limits — that no run shows. Each one is kept as numbers only, by
 * source and purpose, for the Usage pane.
 */
import { Context } from "cordis";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { Db } from "@tomradex/db";
import { Settings } from "@tomradex/settings";
import { Llm, type ChatEvent, type ChatModel } from "@tomradex/llm";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REFUSED_MEDIA_MIGRATION, REFUSED_MEDIA_TABLES } from "../src/refused-media.js";
import { WORKER_CALLS_MIGRATIONS, WORKER_CALLS_TABLES } from "../src/worker-usage.js";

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
  expect(range.deliveries.map((d) => [d.delivery, d.calls])).toEqual([["standard", 3]]);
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

const insert = (ctx: Context, delivery: "standard" | "batch", durationMs: number, inputTokens: number, ok = 1) =>
  ctx.db.hub
    .prepare("INSERT INTO plugin_llm_worker_calls (at, source, title, purpose, input_tokens, cache_read_tokens, output_tokens, ok, duration_ms, delivery) VALUES (?, 'profile:a', 'A', 'plan', ?, ?, 5, ?, ?, ?)")
    .run(Date.now(), inputTokens, inputTokens / 2, ok, durationMs, delivery);

it("splits the range by delivery, and leaves batch calls' queue time out of the call time", async () => {
  const { ctx, llm } = await setup();
  insert(ctx, "standard", 100, 1000);
  insert(ctx, "standard", 300, 2000, 0);
  insert(ctx, "batch", 3_600_000, 4000);
  insert(ctx, "batch", 7_200_000, 6000);
  insert(ctx, "batch", 9_000_000, 8000);
  const { range, today } = llm.workerUsage();
  expect(range.deliveries).toMatchObject([
    { delivery: "batch", calls: 3, failed: 0, inputTokens: 18_000, cacheReadTokens: 9000, outputTokens: 15, cacheHitRate: 0.5, duration: null },
    { delivery: "standard", calls: 2, failed: 1, inputTokens: 3000, cacheReadTokens: 1500, outputTokens: 10, duration: { samples: 2, medianMs: 200, p95Ms: 300 } }
  ]);
  expect(range.totals).toMatchObject({ calls: 5, duration: { samples: 2, medianMs: 200, p95Ms: 300 } });
  expect(range.days.at(-1)!.duration).toEqual({ samples: 2, medianMs: 200, p95Ms: 300 });
  expect(today[0]!.duration).toEqual({ samples: 2, medianMs: 200, p95Ms: 300 });
});

it("reads every call kept before deliveries were told apart as standard", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-worker-delivery-"));
  try {
    const old = new Context();
    await old.plugin(Db, { dir: root });
    old.db.migrate("llm", [...WORKER_CALLS_MIGRATIONS.filter((m) => m.version < 4), REFUSED_MEDIA_MIGRATION], { scope: "hub", tables: { ...WORKER_CALLS_TABLES, ...REFUSED_MEDIA_TABLES } });
    old.db.hub.prepare("INSERT INTO plugin_llm_worker_calls (at, source, title, purpose, input_tokens, cache_read_tokens, output_tokens, ok, duration_ms) VALUES (?, 'lent:codex', 'Codex', 'plan', 10, 0, 1, 1, 50)").run(Date.now());
    await old.fiber.dispose();

    const ctx = new Context();
    await ctx.plugin(Db, { dir: root });
    await ctx.plugin(Settings, { path: path.join(root, "settings.json") });
    await ctx.plugin(Llm);
    expect(ctx.db.hub.prepare("SELECT delivery FROM plugin_llm_worker_calls").all()).toEqual([{ delivery: "standard" }]);
    expect((ctx.llm as unknown as Llm).workerUsage().range.deliveries).toMatchObject([{ delivery: "standard", calls: 1, duration: { samples: 1 } }]);
    await ctx.fiber.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
