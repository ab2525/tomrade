/**
 * completeJson with `delivery: "batch"` goes through the worker profile's batch
 * API only when the person allowed it and nobody else answers; otherwise it is
 * the standard call it always was.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { Db } from "@tomradex/db";
import { Settings } from "@tomradex/settings";
import { BATCH_GATHER_MS, BATCH_POLL_MS, BatchPending, FakeChatModel, Llm, MODELS_SECTION, type BatchApi, type BatchOutcome, type ChatEvent, type ChatRequest, type ModelProviderSpec } from "@tomradex/llm";

type Result = { customId: string; outcome: BatchOutcome; events: ChatEvent[] };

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
  const finish = (n: number, reply: string | BatchOutcome) =>
    ended.set(
      `batch_${n}`,
      submits[n - 1]!.map((e) =>
        reply === "errored" || reply === "expired"
          ? { customId: e.customId, outcome: reply, events: [] }
          : { customId: e.customId, outcome: "succeeded", events: [{ type: "usage", inputTokens: 100, outputTokens: 5 }, { type: "text", delta: reply }, { type: "stop", reason: "end" }] }
      )
    );
  return { api, submits, finish };
}

const schema = z.object({ n: z.number() });

let dir = "";
beforeEach(() => {
  vi.useFakeTimers();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-batch-route-"));
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function start(opts: { batch?: boolean; worker?: string; standard?: string; draft?: string } = {}) {
  const { api, submits, finish } = fakeApi();
  const standard = new FakeChatModel(() => ({ text: opts.standard ?? '{"n":1}' }));
  const drafter = new FakeChatModel(() => ({ text: '{"n":3}' }));
  const home = fs.mkdtempSync(path.join(dir, "ctx-"));
  const ctx = new Context();
  await ctx.plugin(Db, { dir: home });
  await ctx.plugin(Settings, { path: path.join(home, "settings.json") });
  await ctx.plugin(Llm);
  const llm = ctx.llm as Llm;
  const provider: ModelProviderSpec = {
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
    build: (p) => (p.id === "d" ? drafter : standard),
    batch: () => api
  };
  llm.registerProvider(provider);
  const profile = { id: "p", title: "Batchy", provider: "fake", apiKey: "", model: "m1", ...(opts.batch === false ? {} : { batch: true }) };
  const drafty = { id: "d", title: "Drafty", provider: "fake", apiKey: "", model: "m2", batch: true };
  ctx.settings.set({ ...ctx.settings.get(), models: { profiles: opts.draft === undefined ? [profile] : [profile, drafty], roles: { worker: opts.worker ?? "", ...(opts.draft === undefined ? {} : { draft: opts.draft }) } } });
  ctx.emit("app/started");
  const lentAsked: ChatRequest[] = [];
  const lent = new FakeChatModel((r) => (lentAsked.push(r), { text: '{"n":2}' }));
  const lend = () => llm.lend({ id: "a", title: "Agent A", ready: async () => true, model: lent });
  const calls = () => ctx.db.hub.prepare("SELECT ok, delivery FROM plugin_llm_worker_calls ORDER BY delivery").all() as { ok: number; delivery: string }[];
  const sources = () => ctx.db.hub.prepare("SELECT source, title, delivery FROM plugin_llm_worker_calls ORDER BY at, delivery").all() as { source: string; title: string; delivery: string }[];
  const row = (key: string) => ctx.db.hub.prepare("SELECT status FROM plugin_llm_batches WHERE key = ?").get(key) as { status: string } | undefined;
  const setProfile = (change: Partial<typeof profile>) => ctx.settings.set({ ...ctx.settings.get(), models: { ...ctx.settings.get().models, profiles: [{ ...profile, ...change }] } });
  return { llm, standard, drafter, submits, finish, lend, lentAsked, calls, sources, row, setProfile };
}

const ask = { system: "s", user: "u", purpose: "inbox" as const, delivery: "batch" as const, key: "k" };

it("sends a batch call from a profile allowed to batch through its batch API", async () => {
  const t = await start();
  expect(await t.llm.workerBatches()).toBe(true);
  const answer = t.llm.completeJson(schema, ask);
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  expect(t.submits).toHaveLength(1);
  expect(t.submits[0]![0]!.request.batch).toEqual({ key: "k", purpose: "inbox", source: "profile:p", title: "Batchy" });
  t.finish(1, '{"n":7}');
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(await answer).toEqual({ n: 7 });
  expect(t.standard.requests).toHaveLength(0);
  expect(t.calls()).toEqual([{ ok: 1, delivery: "batch" }]);
});

it("goes standard when the profile is not allowed, the worker is lent, or a preferred agent is ready", async () => {
  const unset = await start({ batch: false });
  expect(await unset.llm.workerBatches()).toBe(false);
  expect(await unset.llm.completeJson(schema, ask)).toEqual({ n: 1 });
  expect(unset.submits).toHaveLength(0);

  const lentWorker = await start({ worker: "lent:a" });
  lentWorker.lend();
  expect(await lentWorker.llm.workerBatches()).toBe(false);
  expect(await lentWorker.llm.completeJson(schema, ask)).toEqual({ n: 2 });
  expect(lentWorker.submits).toHaveLength(0);

  const preferred = await start();
  preferred.lend();
  expect(await preferred.llm.completeJson(schema, { ...ask, preferEngine: "a" })).toEqual({ n: 2 });
  expect(preferred.submits).toHaveLength(0);
});

it("with timeoutMs 0, enqueues the request and throws BatchPending without a failed worker call", async () => {
  const t = await start();
  await expect(t.llm.completeJson(schema, { ...ask, timeoutMs: 0 })).rejects.toMatchObject({ name: "BatchPending", key: "k" });
  expect(t.row("k")).toEqual({ status: "gathering" });
  expect(t.calls()).toEqual([]);
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  expect(t.submits).toHaveLength(1);
});

it("repairs a batched answer that misses the schema through the standard model, recording one standard call", async () => {
  const t = await start();
  const answer = t.llm.completeJson(schema, ask);
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  t.finish(1, "not json");
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(await answer).toEqual({ n: 1 });
  expect(t.standard.requests).toHaveLength(1);
  expect(t.calls()).toEqual([{ ok: 1, delivery: "batch" }, { ok: 1, delivery: "standard" }]);
});

it("answers an errored batch request with a standard call", async () => {
  const t = await start();
  await expect(t.llm.completeJson(schema, { ...ask, timeoutMs: 0 })).rejects.toBeInstanceOf(BatchPending);
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  t.finish(1, "errored");
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(await t.llm.completeJson(schema, { ...ask, timeoutMs: 0 })).toEqual({ n: 1 });
  expect(t.standard.requests).toHaveLength(1);
});

it("leaves the profile un-cooled after BatchPending, so the next standard call is not handed to a stand-in", async () => {
  const t = await start();
  t.lend();
  await expect(t.llm.completeJson(schema, { ...ask, timeoutMs: 0 })).rejects.toBeInstanceOf(BatchPending);
  expect(await t.llm.completeJson(schema, { system: "s", user: "u" })).toEqual({ n: 1 });
  expect(t.lentAsked).toHaveLength(0);
});

const userOf = (r: ChatRequest) => (r.messages[0]!.content[0] as { text: string }).text;

it("collects a landed answer whatever the prompt is now, and repairs it from the prompt it was asked with", async () => {
  const t = await start();
  await expect(t.llm.completeJson(schema, { ...ask, timeoutMs: 0 })).rejects.toBeInstanceOf(BatchPending);
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  t.finish(1, "not json");
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(await t.llm.completeJson(schema, { ...ask, system: "s2", user: "u2" })).toEqual({ n: 1 });
  expect(t.submits).toHaveLength(1);
  const [repair] = t.standard.requests;
  expect(repair!.system).toBe("s");
  expect(repair!.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  expect(userOf(repair!)).toBe("u");
});

it("answers a failed batch request with a standard call on the prompt it was asked with", async () => {
  const t = await start();
  await expect(t.llm.completeJson(schema, { ...ask, timeoutMs: 0 })).rejects.toBeInstanceOf(BatchPending);
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  t.finish(1, "expired");
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(await t.llm.completeJson(schema, { ...ask, system: "s2", user: "u2" })).toEqual({ n: 1 });
  const [fallback] = t.standard.requests;
  expect([fallback!.system, userOf(fallback!)]).toEqual(["s", "u"]);
});

it.each([{ batch: false }, { model: "m9" }])("collects what was sent for after the profile changes (%o) instead of asking again", async (change) => {
  const t = await start();
  await expect(t.llm.completeJson(schema, { ...ask, timeoutMs: 0 })).rejects.toBeInstanceOf(BatchPending);
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  t.setProfile(change);
  const answer = t.llm.completeJson(schema, ask);
  t.finish(1, '{"n":7}');
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(await answer).toEqual({ n: 7 });
  expect(await t.llm.completeJson(schema, ask)).toEqual({ n: 7 });
  expect(t.submits).toHaveLength(1);
  expect(t.standard.requests).toHaveLength(0);
});

it("refuses a batch call without a key", async () => {
  const t = await start();
  await expect(t.llm.completeJson(schema, { system: "s", user: "u", delivery: "batch" })).rejects.toThrow(/needs a key/);
});

const draftAsk = { ...ask, role: "draft" as const };

it("sends a draft call to the draft profile: batch, its repair and its standard fallback, recorded under that profile", async () => {
  const t = await start({ batch: false, draft: "d" });
  t.lend();
  expect(await t.llm.workerBatches()).toBe(false);
  expect(await t.llm.workerBatches("draft")).toBe(true);
  // the worker call is untouched
  expect(await t.llm.completeJson(schema, { system: "s", user: "u" })).toEqual({ n: 1 });

  const answer = t.llm.completeJson(schema, { ...draftAsk, preferEngine: "a" });
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  expect(t.submits[0]![0]!.request.batch).toEqual({ key: "k", purpose: "inbox", source: "profile:d", title: "Drafty" });
  t.finish(1, "not json");
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(await answer).toEqual({ n: 3 });
  expect(t.drafter.requests).toHaveLength(1);

  await expect(t.llm.completeJson(schema, { ...draftAsk, key: "k2", timeoutMs: 0 })).rejects.toBeInstanceOf(BatchPending);
  await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
  t.finish(2, "expired");
  await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
  expect(await t.llm.completeJson(schema, { ...draftAsk, key: "k2", timeoutMs: 0 })).toEqual({ n: 3 });
  expect(t.drafter.requests).toHaveLength(2);
  expect(t.standard.requests).toHaveLength(1);
  expect(t.lentAsked).toHaveLength(0);
  expect(t.sources().filter((r) => r.source !== "profile:p")).toEqual(expect.arrayContaining([
    { source: "profile:d", title: "Drafty", delivery: "batch" },
    { source: "profile:d", title: "Drafty", delivery: "standard" }
  ]));
  expect(t.sources().some((r) => r.source.startsWith("lent:"))).toBe(false);
});

it("throws a draft profile's failure without a stand-in", async () => {
  const t = await start({ draft: "d" });
  t.lend();
  t.drafter.chat = async function* () {
    yield* [];
    throw new Error("draft key out of credit");
  };
  await expect(t.llm.completeJson(schema, { system: "s", user: "u", role: "draft" })).rejects.toThrow(/out of credit/);
  expect(t.lentAsked).toHaveLength(0);
});

it("treats a draft call as a worker call when roles.draft is empty or names a deleted profile", async () => {
  for (const draft of ["", "gone"]) {
    const t = await start({ draft });
    expect(await t.llm.workerBatches("draft")).toBe(true);
    const answer = t.llm.completeJson(schema, draftAsk);
    await vi.advanceTimersByTimeAsync(BATCH_GATHER_MS);
    expect(t.submits[0]![0]!.request.batch).toMatchObject({ source: "profile:p", title: "Batchy" });
    t.finish(1, '{"n":7}');
    await vi.advanceTimersByTimeAsync(BATCH_POLL_MS);
    expect(await answer).toEqual({ n: 7 });
    expect(t.drafter.requests).toHaveLength(0);
  }
});

it("loads saved roles without a draft as the worker's", () => {
  expect(MODELS_SECTION.schema.parse({ roles: { worker: "p" } }).roles).toEqual({ worker: "p", draft: "" });
});
