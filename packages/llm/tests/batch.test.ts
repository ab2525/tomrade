/**
 * Batched worker requests: gathered per profile into one submit, kept in the
 * hub by a stable key, polled until they land, and told to listeners when
 * nobody waits — after a restart too.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Db } from "@tomradex/db";
import { Settings } from "@tomradex/settings";
import { BATCH_GATHER_MS, BATCH_POLL_MS, BatchFailed, FakeChatModel, Llm, collect, userMessage, type BatchApi, type BatchLanded, type BatchOutcome, type ChatEvent, type ChatRequest, type ModelProviderSpec } from "@tomradex/llm";

type Result = { customId: string; outcome: BatchOutcome; events: ChatEvent[]; error?: string };

/** A batch API whose batches end when the test says so. */
function fakeApi() {
  const submits: { customId: string; request: ChatRequest }[][] = [];
  const ended = new Map<string, Result[]>();
  const api: BatchApi = {
    async submit(entries) {
      submits.push(entries);
      return `batch_${submits.length}`;
    },
    status: async (id) => (ended.has(id) ? "ended" : "in_progress"),
    async *results(id) {
      yield* ended.get(id) ?? [];
    }
  };
  const answer = (id: string, text: string, input = 100): Result => ({
    customId: id,
    outcome: "succeeded",
    events: [{ type: "usage", inputTokens: input, cacheReadTokens: 10, outputTokens: 5 }, { type: "text", delta: text }, { type: "stop", reason: "end" }]
  });
  /** Ends a batch with a reply per entry, in the order `order` gives (default: reversed). */
  const finish = (n: number, reply: (prompt: string) => Result["outcome"] | string = (p) => `re: ${p}`) => {
    const entries = submits[n - 1]!;
    ended.set(
      `batch_${n}`,
      [...entries].reverse().map((e, i) => {
        const prompt = (e.request.messages[0]!.content[0] as { text: string }).text;
        const r = reply(prompt);
        return r === "errored" || r === "expired" || r === "canceled" ? { customId: e.customId, outcome: r, events: [], error: `${r}!` } : answer(e.customId, r, 100 + i);
      })
    );
  };
  return { api, submits, finish };
}

const provider = (api: BatchApi): ModelProviderSpec => ({
  id: "fake",
  title: { en: "Fake", zh: "假" },
  keyRequired: false,
  baseURL: { default: "", editable: true },
  chat: true,
  defaultInput: [],
  presets: [],
  list: async () => ({ ok: true, models: null, capabilities: {} }),
  usable: (listed) => listed,
  capabilities: () => undefined,
  build: () => new FakeChatModel([]),
  batch: () => api
});

let dir = "";
beforeEach(() => {
  vi.useFakeTimers();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-batch-"));
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function start(api: BatchApi) {
  const ctx = new Context();
  await ctx.plugin(Db, { dir });
  await ctx.plugin(Settings, { path: path.join(dir, "settings.json") });
  await ctx.plugin(Llm);
  const llm = ctx.llm as Llm;
  llm.registerProvider(provider(api));
  ctx.settings.set({ ...ctx.settings.get(), models: { profiles: [{ id: "p", title: "Batchy", provider: "fake", apiKey: "", model: "m1" }], roles: { worker: "" } } });
  const landed: BatchLanded[] = [];
  ctx.on("llm/batchLanded", (l) => void landed.push(l));
  ctx.emit("app/started");
  return { ctx, llm, model: llm.batched("p")!, landed };
}

const ask = (key: string, prompt: string): ChatRequest => ({ system: "s", messages: [userMessage(prompt)], batch: { key, purpose: "inbox", source: "profile:p", title: "Batchy" } });
const textOf = async (events: AsyncIterable<ChatEvent>) => (await collect(events)).text;

it("gathers asks within two seconds into one submit, and hands each result to its own waiter", async () => {
  const { api, submits, finish } = fakeApi();
  const { model } = await start(api);
  const answers = ["a", "b", "c"].map((p) => textOf(model.chat(ask(`k:${p}`, p))));
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  expect(submits).toHaveLength(1);
  expect(submits[0]!.map((e) => e.customId)).toHaveLength(3);
  expect(submits[0]![0]!.customId).toMatch(/^[A-Za-z0-9_-]{43}$/);

  finish(1); // results come back reversed
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(await Promise.all(answers)).toEqual(["re: a", "re: b", "re: c"]);
});

it("submits a key once, collects the stored answer after, and asks anew when the prompt changes", async () => {
  const { api, submits, finish } = fakeApi();
  const { model, landed } = await start(api);
  const first = textOf(model.chat(ask("k", "hello")));
  const second = textOf(model.chat(ask("k", "hello")));
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  finish(1);
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect([await first, await second]).toEqual(["re: hello", "re: hello"]);
  expect(await textOf(model.chat(ask("k", "hello")))).toBe("re: hello");
  expect(submits).toHaveLength(1);
  expect(landed).toEqual([]);

  const changed = textOf(model.chat(ask("k", "hello again")));
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  expect(submits).toHaveLength(2);
  finish(2);
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(await changed).toBe("re: hello again");
});

it("stops waiting on abort; the row lands later and is told", async () => {
  const { api, finish } = fakeApi();
  const { model, landed } = await start(api);
  const stop = new AbortController();
  const waiting = textOf(model.chat(ask("k", "x"), stop.signal));
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  stop.abort(new Error("gone"));
  await expect(waiting).rejects.toThrow("gone");

  finish(1);
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(landed).toEqual([{ key: "k", purpose: "inbox", outcome: "succeeded" }]);
  expect(await textOf(model.chat(ask("k", "x")))).toBe("re: x");
});

it("keeps one worker call per landed request, as batch, with its tokens", async () => {
  const { api, finish } = fakeApi();
  const { ctx, model } = await start(api);
  const answers = [textOf(model.chat(ask("ok", "fine"))), textOf(model.chat(ask("bad", "nope"))).catch((e: unknown) => e)];
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  finish(1, (p) => (p === "nope" ? "errored" : `re: ${p}`));
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(await answers[0]).toBe("re: fine");
  expect(await answers[1]).toBeInstanceOf(BatchFailed);
  const rows = ctx.db.hub.prepare("SELECT source, title, purpose, input_tokens AS input, cache_read_tokens AS cached, output_tokens AS output, ok, delivery FROM plugin_llm_worker_calls ORDER BY ok").all();
  expect(rows).toEqual([
    { source: "profile:p", title: "Batchy", purpose: "inbox", input: 0, cached: 0, output: 0, ok: 0, delivery: "batch" },
    { source: "profile:p", title: "Batchy", purpose: "inbox", input: 101, cached: 10, output: 5, ok: 1, delivery: "batch" }
  ]);
});

it("throws BatchFailed on the next ask after an errored, expired or canceled outcome, and forgets the row", async () => {
  const { api, finish } = fakeApi();
  const { ctx, model } = await start(api);
  const stop = new AbortController();
  const asked = ["errored", "expired", "canceled"].map((p) => textOf(model.chat(ask(p, p), stop.signal)).catch(() => null));
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  stop.abort();
  await Promise.all(asked);
  finish(1, (p) => p as BatchOutcome);
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  for (const key of ["errored", "expired", "canceled"]) {
    await expect(textOf(model.chat(ask(key, key)))).rejects.toMatchObject({ name: "BatchFailed", outcome: key });
    expect(ctx.db.hub.prepare("SELECT key FROM plugin_llm_batches WHERE key = ?").get(key)).toBeUndefined();
  }
});

it("after a restart: polls submitted rows, tells a landed row, and cancels what was still gathering", async () => {
  const { api, finish } = fakeApi();
  const before = await start(api);
  const stop = new AbortController();
  stop.abort();
  const away = (key: string) => void textOf(before.model.chat(ask(key, key), stop.signal)).catch(() => null);
  away("landed");
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  finish(1);
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(before.landed.map((l) => l.key)).toEqual(["landed"]);
  away("open");
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  away("gathering");
  await before.ctx.fiber.dispose();

  const after = await start(api);
  expect(after.landed).toEqual([
    { key: "landed", purpose: "inbox", outcome: "succeeded" },
    { key: "gathering", purpose: "inbox", outcome: "canceled" }
  ]);
  finish(2);
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(after.landed.at(-1)).toEqual({ key: "open", purpose: "inbox", outcome: "succeeded" });
  expect(await textOf(after.model.chat(ask("landed", "landed")))).toBe("re: landed");
  await expect(textOf(after.model.chat(ask("gathering", "gathering")))).rejects.toBeInstanceOf(BatchFailed);
  await after.ctx.fiber.dispose();

  // only what nobody collected is told again
  const again = await start(api);
  expect(again.landed.map((l) => l.key)).toEqual(["open"]);
  await again.ctx.fiber.dispose();
});

it("reopened days after submit: collects the answer that landed, and expires only past the 29 days results are kept", async () => {
  const { api, finish } = fakeApi();
  const before = await start(api);
  const stop = new AbortController();
  stop.abort();
  const away = (model: typeof before.model, key: string) => void textOf(model.chat(ask(key, key), stop.signal)).catch(() => null);
  away(before.model, "weekend");
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  await before.ctx.fiber.dispose();

  vi.setSystemTime(Date.now() + 3 * 86_400_000);
  finish(1);
  const monday = await start(api);
  await vi.advanceTimersByTimeAsync(0);
  expect(monday.landed).toEqual([{ key: "weekend", purpose: "inbox", outcome: "succeeded" }]);
  expect(await textOf(monday.model.chat(ask("weekend", "weekend")))).toBe("re: weekend");
  away(monday.model, "forgotten");
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  await monday.ctx.fiber.dispose();

  vi.setSystemTime(Date.now() + 30 * 86_400_000);
  const later = await start(api);
  await vi.advanceTimersByTimeAsync(0);
  expect(later.landed).toEqual([{ key: "forgotten", purpose: "inbox", outcome: "expired" }]);
  await later.ctx.fiber.dispose();
});
