import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Service, type Context } from "cordis";
import { expect, it } from "vitest";
import { Settings } from "@tomradex/settings";
import { fresh, settle as ready } from "@tomradex/testkit";
import { Workcheck, WorkcheckConfig, gather, hasNews } from "@tomradex/workcheck";

class FakeNightShift extends Service {
  static provide = "nightShift";
  rules = (): unknown[] => [{ id: "r", name: "Never", when: { label: "chore" }, then: { skip: true } }];
  constructor(ctx: Context) {
    super(ctx, "nightShift");
  }
}

class NoLlm extends Service {
  static provide = "llm";
  constructor(ctx: Context) {
    super(ctx, "llm");
  }
}

async function boot(withRules = false) {
  const f = await fresh({ plugins: [[Settings, { path: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-workcheck-")), "settings.json") }], NoLlm, ...(withRules ? [FakeNightShift] : []), Workcheck] });
  await ready();
  const p = f.project.id;
  const board = f.boards.list(p)[0]!.id;
  const make = (title: string, extra: Record<string, unknown> = {}) => f.items.create({ projectId: p, boardId: board, title, status: "todo", workType: "coding", by: "human", ...extra });
  const wc = f.ctx.workcheck.store;
  const config = (over: Record<string, unknown> = {}) => WorkcheckConfig.parse(over);
  const run = (over: Record<string, unknown> = {}, now = Date.now()) => gather(f.ctx, p, wc.state(p), config(over), now);
  const settle = (d: ReturnType<typeof run>) => wc.settle(p, { seq: d.seq, seen: d.facts.map((x) => x.id), blocked: d.blocked, at: 1, outcome: "sent", detail: null });
  return { ...f, p, make, wc, run, settle };
}

it("a move after the watermark is a new moved fact, and not new once settled", async () => {
  const t = await boot();
  const a = t.make("A");
  t.items.update(t.p, a.id, { status: "verifying" }, "ai:test");
  const d = t.run({ propose: false });
  expect(d.facts).toMatchObject([{ section: "moved", itemId: a.id, new: true, data: { from: "todo", to: "verifying" } }]);
  expect(hasNews(d)).toBe(true);
  t.settle(d);
  const after = t.run({ propose: false });
  expect(after.facts.map((x) => x.new)).toEqual([]);
  expect(hasNews(after)).toBe(false);
});

it("hasNews is false right after settling with the same facts", async () => {
  const t = await boot();
  t.make("A");
  const d = t.run();
  expect(hasNews(d)).toBe(true);
  t.settle(d);
  expect(hasNews(t.run())).toBe(false);
});

it("a ticket whose only blocker closes is unblocked once", async () => {
  const t = await boot();
  const blocker = t.make("Blocker");
  const b = t.make("B");
  t.items.addRelation(t.p, blocker.id, b.id);
  const first = t.run({ propose: false });
  expect(first.blocked).toEqual([b.id]);
  t.settle(first);
  t.items.update(t.p, blocker.id, { status: "done" }, "human");
  const d = t.run({ propose: false });
  expect(d.facts.filter((x) => x.section === "unblocked")).toMatchObject([{ id: `unblocked:${b.id}`, itemId: b.id, new: true }]);
  t.settle(d);
  expect(t.run({ propose: false }).facts.filter((x) => x.section === "unblocked")).toEqual([]);
});

it("Not now hides a candidate until its version changes", async () => {
  const t = await boot();
  const a = t.make("A");
  expect(t.run().candidates.map((c) => c.itemId)).toEqual([a.id]);
  t.wc.snooze(t.p, a.id, a.version);
  expect(t.run().candidates).toEqual([]);
  t.items.update(t.p, a.id, { title: "A, changed" }, "human");
  expect(t.run().candidates.map((c) => c.itemId)).toEqual([a.id]);
});

it("a work rule with skip hides a matching candidate", async () => {
  const t = await boot(true);
  t.make("Tidy", { labels: ["chore"] });
  const keep = t.make("Real work");
  expect(t.run().candidates.map((c) => c.itemId)).toEqual([keep.id]);
});

it("propose: false yields no candidates", async () => {
  const t = await boot();
  t.make("A");
  const d = t.run({ propose: false });
  expect(d.candidates).toEqual([]);
  expect(d.facts.some((x) => x.section === "candidate")).toBe(false);
});

it("without codeLink or agent, every unblocked To Do ticket is a candidate, best first", async () => {
  const t = await boot();
  const low = t.make("Low", { priority: 1 });
  const high = t.make("High", { priority: 4 });
  const blocker = t.make("Blocker", { priority: 0, status: "backlog" });
  const blocked = t.make("Blocked");
  t.items.addRelation(t.p, blocker.id, blocked.id);
  t.make("Doing", { status: "doing" });
  const d = t.run();
  expect(d.candidates.map((c) => c.itemId)).toEqual([high.id, low.id]);
  expect(d.facts.filter((x) => x.section === "candidate").map((x) => x.id)).toEqual([`candidate:${high.id}`, `candidate:${low.id}`]);
});

it("keeps to the limits: 15 candidates, titles clipped", async () => {
  const t = await boot();
  for (let i = 0; i < 20; i++) t.make(`T${i} ${"x".repeat(200)}`);
  const d = t.run();
  expect(d.candidates).toHaveLength(15);
  expect(d.candidates[0]!.title.length).toBeLessThanOrEqual(120);
});

it("over 40 facts, every section stays represented and candidates match their facts", async () => {
  const t = await boot();
  const blocker = t.make("Blocker");
  const b = t.make("B");
  t.items.addRelation(t.p, blocker.id, b.id);
  t.settle(t.run({ propose: false }));
  t.items.update(t.p, blocker.id, { status: "done" }, "human");
  for (let i = 0; i < 45; i++) t.items.update(t.p, t.make(`Busy ${i}`).id, { status: "doing" }, "ai:test");
  t.make("Idea");
  const d = t.run({}, Date.now() + 365 * 86_400_000);
  const sections = new Set(d.facts.map((x) => x.section));
  expect(d.facts.length).toBeLessThanOrEqual(40);
  expect(sections).toContain("moved");
  expect(sections).toContain("unblocked");
  expect(sections).toContain("stale");
  expect(sections).toContain("candidate");
  const shown = d.facts.filter((x) => x.section === "candidate").map((x) => x.itemId);
  expect(d.candidates.map((c) => c.itemId)).toEqual(shown);
});
