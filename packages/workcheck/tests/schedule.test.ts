import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Service, type Context } from "cordis";
import { expect, it, vi } from "vitest";
import { Settings } from "@tomradex/settings";
import { fresh, settle as ready } from "@tomradex/testkit";
import { Workcheck } from "@tomradex/workcheck";
import { inQuiet } from "../src/quiet.js";

const at = (h: number, m = 0) => new Date(2026, 0, 5, h, m).getTime();

async function boot(config: Record<string, unknown>, since: number, hold?: Promise<void>) {
  const calls: unknown[] = [];
  class StubLlm extends Service {
    static provide = "llm";
    constructor(ctx: Context) { super(ctx, "llm"); }
    async completeJson(_schema: unknown, request: { user: string }) {
      calls.push(JSON.parse(request.user));
      await hold;
      return { silent: true, sections: [], proposals: [] };
    }
  }
  class StubIm extends Service {
    static provide = "im";
    constructor(ctx: Context) { super(ctx, "im"); }
    propose() { return true; }
    announce() { return true; }
  }
  const f = await fresh({ plugins: [[Settings, { path: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-workcheck-")), "settings.json") }], StubLlm, StubIm, Workcheck] });
  await ready();
  const p = f.project.id;
  const board = f.boards.list(p)[0]!.id;
  const make = (title: string) => f.items.create({ projectId: p, boardId: board, title, status: "todo", workType: "coding", by: "human" });
  const wc = f.ctx.workcheck;
  wc.store.setConfig(p, { enabled: true, quiet: null, ...config }, since);
  return { f, p, make, wc, calls, nextAt: () => wc.store.state(p).nextAt };
}

it("every 1: not due at 13:59, one check at 14:00, next slot 15:00", async () => {
  const t = await boot({ every: 1 }, at(13, 30));
  t.make("A");
  await t.wc.tick(at(13, 59));
  expect(t.calls).toHaveLength(0);
  await t.wc.tick(at(14));
  expect(t.calls).toHaveLength(1);
  expect(t.nextAt()).toBe(at(15));
});

it("every 6 runs at 00, 06, 12 and 18", async () => {
  const t = await boot({ every: 6 }, at(-1, 30));
  const slots: number[] = [];
  for (const h of [0, 6, 12, 18]) {
    t.make(`A${h}`);
    await t.wc.tick(at(h));
    slots.push(t.calls.length);
    expect(t.nextAt()).toBe(at(h + 6));
  }
  expect(slots).toEqual([1, 2, 3, 4]);
});

it("quiet 22:00-07:00 records quiet without a model call; 07:00 runs one check covering 23:00", async () => {
  const t = await boot({ every: 1, quiet: { from: "22:00", to: "07:00" } }, at(21, 30));
  for (let h = 22; h < 24; h++) await t.wc.tick(at(h));
  t.make("made at 23:00");
  for (let h = 0; h < 7; h++) await t.wc.tick(new Date(2026, 0, 6, h).getTime());
  expect(t.calls).toHaveLength(0);
  expect(t.wc.store.state(t.p).lastOutcome).toBe("quiet");
  await t.wc.tick(new Date(2026, 0, 6, 7).getTime());
  expect(t.calls).toHaveLength(1);
  expect(JSON.stringify(t.calls[0])).toContain("made at 23:00");
});

it("after a closure from 10:00 to 15:30 one catch-up check runs and the next slot is 16:00", async () => {
  const t = await boot({ every: 1 }, at(9, 30));
  t.make("A");
  await t.wc.tick(at(15, 30));
  expect(t.calls).toHaveLength(1);
  expect(t.nextAt()).toBe(at(16));
});

it("a tick while the same project's check is running starts no second one", async () => {
  let release!: () => void;
  const t = await boot({ every: 1 }, at(13, 30), new Promise<void>((r) => (release = r)));
  t.make("A");
  const first = t.wc.tick(at(14));
  await Promise.resolve();
  await t.wc.tick(at(15));
  release();
  await first;
  expect(t.calls).toHaveLength(1);
});

it("a disabled project never runs; turning it on sets the next slot, not now", async () => {
  const t = await boot({ enabled: false, every: 1 }, at(13, 30));
  t.make("A");
  expect(t.nextAt()).toBeNull();
  await t.wc.tick(at(14));
  expect(t.calls).toHaveLength(0);
  t.wc.store.setConfig(t.p, { enabled: true, quiet: null, every: 1 }, at(14, 10));
  expect(t.nextAt()).toBe(at(15));
  await t.wc.tick(at(14, 10));
  expect(t.calls).toHaveLength(0);
});

it("inQuiet wraps midnight and from = to is never quiet", () => {
  const q = { from: "22:00", to: "07:00" };
  expect([at(21, 59), at(22), at(3), at(6, 59), at(7)].map((n) => inQuiet(q, n))).toEqual([false, true, true, true, false]);
  expect(inQuiet({ from: "09:00", to: "17:00" }, at(12))).toBe(true);
  expect(inQuiet({ from: "08:00", to: "08:00" }, at(8))).toBe(false);
  expect(inQuiet(null, at(3))).toBe(false);
});

async function twoProjects() {
  const t = await boot({ every: 1 }, at(13, 30));
  const other = t.f.projects.create({ name: "Other" }).id;
  await ready(); // the db/opened tick for the new project runs first, on the real clock
  t.wc.store.setConfig(other, { enabled: true, quiet: null, every: 1 }, at(13, 30));
  const ids = [t.p, other];
  for (const id of ids) t.wc.store.setNextAt(id, at(14));
  const warn = vi.fn();
  t.f.ctx.logger.exporter({ export: (m) => { if (m.type === "warn") warn(...m.args); } });
  return { t, ids, warn };
}

it.each([0, 1])("a check that throws (project #%i) does not stop the other or reject the tick, and is logged", async (i) => {
  const { t, ids, warn } = await twoProjects();
  const ran: string[] = [];
  t.wc.check = async (id) => {
    ran.push(id);
    if (id === ids[i]) throw new Error("boom");
  };
  await expect(t.wc.tick(at(14))).resolves.toBeUndefined();
  expect(ran.sort()).toEqual([...ids].sort());
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0]![0])).toContain("boom");
});

it("a slow check does not delay the other project's check", async () => {
  const { t, ids } = await twoProjects();
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const started: string[] = [];
  t.wc.check = async (id) => {
    started.push(id);
    if (id === ids[0]) await hold;
  };
  const ticking = t.wc.tick(at(14));
  await ready();
  expect(started).toEqual(ids); // the second started while the first is still blocked
  release();
  await ticking;
});
