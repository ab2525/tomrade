import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Service, type Context } from "cordis";
import { expect, it } from "vitest";
import { Settings } from "@tomradex/settings";
import { fresh, settle as ready } from "@tomradex/testkit";
import { Workcheck } from "@tomradex/workcheck";

type Call = { purpose?: string; preferEngine?: unknown; user: string };

async function boot(answer: (call: Call) => unknown, config: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const sent: { how: "propose" | "announce"; n: any }[] = [];
  class StubLlm extends Service {
    static provide = "llm";
    constructor(ctx: Context) { super(ctx, "llm"); }
    async completeJson(_schema: unknown, request: Call) {
      calls.push(request);
      const out = answer(request);
      if (out instanceof Error) throw out;
      return out;
    }
  }
  class StubIm extends Service {
    static provide = "im";
    constructor(ctx: Context) { super(ctx, "im"); }
    propose(n: unknown) { sent.push({ how: "propose", n }); return true; }
    announce(n: unknown) { sent.push({ how: "announce", n }); return true; }
  }
  const f = await fresh({ plugins: [[Settings, { path: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-workcheck-")), "settings.json") }], StubLlm, StubIm, Workcheck] });
  await ready();
  const p = f.project.id;
  const board = f.boards.list(p)[0]!.id;
  const make = (title: string) => f.items.create({ projectId: p, boardId: board, title, status: "todo", workType: "coding", by: "human" });
  const wc = f.ctx.workcheck;
  wc.store.setConfig(p, { enabled: true, ...config });
  return { ...f, p, make, wc, calls, sent };
}

const say = (over: Record<string, unknown> = {}) => ({ silent: false, sections: [], proposals: [], ...over });

it("makes no call and sends nothing when there is no news", async () => {
  const t = await boot(() => say());
  await t.wc.check(t.p, "manual");
  expect(t.calls).toHaveLength(0);
  expect(t.sent).toHaveLength(0);
  expect(t.wc.store.state(t.p).lastOutcome).toBe("nothing-new");
});

const digestOf = (c: Call) => JSON.parse(c.user) as { maxProposals: number; facts: { id: string }[]; candidates: { itemId: string }[] };
const line = (c: Call) => ({ facts: [digestOf(c).facts[0]!.id], text: "TOM-1 moved" });

it("asks once for a new fact, without preferEngine, and sends one message; unknown ids are dropped", async () => {
  const t = await boot((c) => say({ sections: [{ kind: "done", lines: [line(c), { facts: ["nope"], text: "invented" }] }], proposals: [{ itemId: "not-a-candidate", why: "x" }] }));
  t.make("A");
  await t.wc.check(t.p, "manual");
  expect(t.calls).toHaveLength(1);
  expect(t.calls[0]).toMatchObject({ purpose: "workcheck" });
  expect("preferEngine" in t.calls[0]!).toBe(false);
  expect(t.sent).toHaveLength(1);
  expect(t.sent[0]!.how).toBe("announce");
  expect(t.sent[0]!.n.kind).toBe("workcheck");
  expect(t.sent[0]!.n.body).toContain("TOM-1 moved");
  expect(t.sent[0]!.n.body).not.toContain("invented");
  expect(t.wc.store.state(t.p)).toMatchObject({ lastOutcome: "sent", lastDetail: "1 thing" });
  await t.wc.check(t.p, "manual");
  expect(t.calls).toHaveLength(1);
});

it("maxProposals caps proposals", async () => {
  const t = await boot((c) => say({ proposals: digestOf(c).candidates.map((x) => ({ itemId: x.itemId, why: "ready" })) }), { maxProposals: 1 });
  t.make("A");
  t.make("B");
  await t.wc.check(t.p, "manual");
  expect(t.sent).toHaveLength(1);
  expect(t.sent[0]!.how).toBe("propose");
  expect(t.sent[0]!.n.tickets).toHaveLength(1);
  expect(t.sent[0]!.n.body).toContain("I'd like to pick up");
});

it("propose: false asks for none and sends none", async () => {
  const t = await boot((c) => say({ sections: [{ kind: "other", lines: [line(c)] }], proposals: digestOf(c).candidates.map((x) => ({ itemId: x.itemId, why: "ready" })) }), { propose: false });
  const a = t.make("A");
  t.items.update(t.p, a.id, { status: "verifying" }, "ai:test");
  await t.wc.check(t.p, "manual");
  expect(digestOf(t.calls[0]!)).toMatchObject({ maxProposals: 0, candidates: [] });
  expect(t.sent).toHaveLength(1);
  expect(t.sent[0]!.how).toBe("announce");
});

it("silent sends nothing and settles", async () => {
  const t = await boot(() => say({ silent: true }));
  t.make("A");
  await t.wc.check(t.p, "manual");
  expect(t.sent).toHaveLength(0);
  expect(t.wc.store.state(t.p).lastOutcome).toBe("silent");
  await t.wc.check(t.p, "manual");
  expect(t.calls).toHaveLength(1);
});

it("a failing call records failed and does not settle", async () => {
  let fail = true;
  const t = await boot(() => (fail ? new Error("no worker") : say({ silent: true })));
  t.make("A");
  await t.wc.check(t.p, "manual");
  expect(t.wc.store.state(t.p)).toMatchObject({ lastOutcome: "failed", lastDetail: "no worker", seen: [] });
  fail = false;
  await t.wc.check(t.p, "manual");
  expect(t.calls).toHaveLength(2);
});

it("Not now snoozes the ticket until its version changes", async () => {
  const t = await boot(() => say({ silent: true }));
  const a = t.make("A");
  t.ctx.emit("im/proposalDeclined", t.p, a.id, "k");
  expect(t.wc.store.snoozed(t.p).has(a.id)).toBe(true);
  t.items.update(t.p, a.id, { title: "A2" }, "human");
  expect(t.wc.store.snoozed(t.p).has(a.id)).toBe(false);
});

// batch delivery: the stub throws BatchPending on the first ask of a key and answers the second
import { BatchPending } from "@tomradex/llm";
type BCall = Call & { delivery?: string; key?: string; timeoutMs?: number };
const landed = (t: { ctx: Context }, key: string) => t.ctx.emit("llm/batchLanded", { key, purpose: "workcheck", outcome: "answered" } as never);
const flush = () => new Promise((r) => setTimeout(r, 20));

async function bootBatch(config: Record<string, unknown> = {}) {
  const asked = new Set<string>();
  const t = await boot((c: BCall) => {
    if (c.delivery === "batch" && !asked.has(c.key!)) { asked.add(c.key!); return new BatchPending(c.key!); }
    return say({ sections: [{ kind: "done", lines: [line(c)] }] });
  }, config);
  t.make("A");
  return t;
}

it("batch: pending stores the outstanding row, sends nothing and the next check skips the model", async () => {
  const t = await bootBatch();
  await t.wc.check(t.p, "manual");
  expect(t.calls[0]).toMatchObject({ delivery: "batch", timeoutMs: 0 });
  expect(t.sent).toHaveLength(0);
  expect(t.wc.store.state(t.p).lastOutcome).toBe("pending");
  expect(t.wc.store.outstanding(t.p)).toMatchObject({ key: expect.stringMatching(/^workcheck:/), user: t.calls[0]!.user });
  await t.wc.check(t.p, "manual");
  expect(t.calls).toHaveLength(1);
});

it("batch: landing within a cadence asks again with the same prompt, sends as of the gather time and settles", async () => {
  const t = await bootBatch();
  const gathered = Date.now() - 60_000;
  await t.wc.check(t.p, "manual", gathered);
  const out = t.wc.store.outstanding(t.p)!;
  landed(t, out.key);
  await flush();
  expect(t.calls).toHaveLength(2);
  expect(t.calls[1]).toMatchObject({ user: out.user, key: out.key, delivery: "batch" });
  expect(t.sent).toHaveLength(1);
  const at = new Date(gathered);
  expect(t.sent[0]!.n.title).toContain(`${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`);
  expect(t.wc.store.outstanding(t.p)).toBeNull();
  expect(t.wc.store.state(t.p)).toMatchObject({ lastOutcome: "sent", seq: out.seq, seen: out.seen });
});

it("batch: landing more than a cadence late drops it, and the next check still sees the facts", async () => {
  const t = await bootBatch();
  await t.wc.check(t.p, "manual", Date.now() - 2 * 3_600_000);
  const out = t.wc.store.outstanding(t.p)!;
  landed(t, out.key);
  await flush();
  expect(t.sent).toHaveLength(0);
  expect(t.calls).toHaveLength(1);
  expect(t.wc.store.state(t.p)).toMatchObject({ lastOutcome: "dropped", seq: 0 });
  expect(t.wc.store.outstanding(t.p)).toBeNull();
  await t.wc.check(t.p, "manual");
  expect(t.calls).toHaveLength(2);
});

it("batch: after a service restart a landed event is handled from the db row alone; other keys are ignored", async () => {
  const t = await bootBatch();
  await t.wc.check(t.p, "manual");
  const out = t.wc.store.outstanding(t.p)!;
  t.ctx.registry.delete(Workcheck);
  await t.ctx.plugin(Workcheck);
  expect(t.ctx.workcheck).not.toBe(t.wc);
  landed(t, "workcheck:unknown");
  await flush();
  expect(t.ctx.workcheck.store.outstanding(t.p)).not.toBeNull();
  landed(t, out.key);
  await flush();
  expect(t.sent).toHaveLength(1);
  expect(t.ctx.workcheck.store.outstanding(t.p)).toBeNull();
});

it("batch: the stored facts, not rebuilt ones, validate the landed answer", async () => {
  const t = await bootBatch();
  const task = t.make("B");
  t.items.update(t.p, task.id, { status: "done" }, "human");
  await t.wc.check(t.p, "manual");
  const out = t.wc.store.outstanding(t.p)!;
  expect(out.facts.some((f) => f.section !== "moved")).toBe(true);
  expect(out.facts.map((f) => f.id)).toEqual(out.seen);
  landed(t, out.key);
  await flush();
  expect(t.sent).toHaveLength(1);
});

it("batch: a second BatchPending on landing keeps the row and records nothing", async () => {
  const t = await boot((c: BCall) => (c.delivery === "batch" ? new BatchPending(c.key!) : say()));
  t.make("A");
  await t.wc.check(t.p, "manual");
  const out = t.wc.store.outstanding(t.p)!;
  landed(t, out.key);
  await flush();
  expect(t.calls).toHaveLength(2);
  expect(t.wc.store.outstanding(t.p)).toEqual(out);
  expect(t.wc.store.state(t.p).lastOutcome).toBe("pending");
});

it("batch: an outstanding row older than a cadence plus 25 hours is cleared and the check goes on", async () => {
  const t = await bootBatch();
  await t.wc.check(t.p, "manual", Date.now() - 27 * 3_600_000);
  expect(t.wc.store.outstanding(t.p)).not.toBeNull();
  await t.wc.check(t.p, "manual");
  expect(t.calls).toHaveLength(2);
});

it("batch: an answer straight back (not eligible) behaves like the standard path", async () => {
  const t = await boot((c) => say({ sections: [{ kind: "done", lines: [line(c)] }] }));
  t.make("A");
  await t.wc.check(t.p, "manual");
  expect(t.sent).toHaveLength(1);
  expect(t.wc.store.outstanding(t.p)).toBeNull();
  expect(t.wc.store.state(t.p).lastOutcome).toBe("sent");
});

it("standard delivery passes neither delivery nor key", async () => {
  const t = await boot((c) => say({ sections: [{ kind: "done", lines: [line(c)] }] }), { delivery: "standard" });
  t.make("A");
  await t.wc.check(t.p, "manual");
  expect("delivery" in t.calls[0]!).toBe(false);
  expect("key" in t.calls[0]!).toBe(false);
});
