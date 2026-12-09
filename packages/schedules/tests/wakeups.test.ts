import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { Settings } from "@tomradex/settings";
import { fresh, settle } from "@tomradex/testkit";
import { Tools, type ToolInvocation } from "@tomradex/tools";
import { Agent } from "@tomradex/agent";
import { Schedules } from "@tomradex/schedules";

// the latest 10:00 local: texts assert "10:30", and item/agent ticks read the real clock, which must stay inside T0+24h or wake-ups expire
const T0 = (() => { const d = new Date(); d.setHours(10, 0, 0, 0); return d.getTime() > Date.now() ? d.getTime() - 24 * 3_600_000 : d.getTime(); })();
const MIN = 60_000;
const HOUR = 60 * MIN;

async function boot(language: "en" | "zh" = "en") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-wakeups-"));
  const f = await fresh({ plugins: [Tools, [Settings, { path: path.join(dir, "settings.json") }], Agent, [Schedules, { tickMs: 3_600_000 }]] });
  await settle();
  f.ctx.settings.set({ ...f.ctx.settings.get(), language });
  const heard: string[] = [];
  const gate = { release: null as (() => void) | null, hold: false };
  f.ctx.agent.engine({ id: "echo", title: "Echo", author: "ai:test", available: async () => ({ ok: true }),
    async turn(input) {
      heard.push(input.input.kind === "text" ? input.input.text : "");
      if (gate.hold) await new Promise<void>((resolve) => { gate.release = resolve; });
      return { stop: "end" };
    } });
  const thread = f.ctx.agent.newThread(f.project.id, "echo");
  const w = f.ctx.schedules.wakeups;
  const inv = (threadId = thread.id, runId = "run-x"): ToolInvocation => ({
    by: "ai:test",
    projectId: f.project.id,
    run: { id: runId, threadId, projectId: f.project.id, author: "ai:test", ledger: { all: () => [], find: () => undefined }, waivers: new Set(), scratch: new Map() }
  });
  const call = (name: string, args: unknown, i: ToolInvocation = inv()) => f.ctx.tools.get(name)!.execute(f.ctx.tools.get(name)!.input.parse(args), i) as any;
  return { ...f, heard, gate, thread, w, inv, call };
}

it("fires one turn in the same thread when due, in the person's language, and not again", async () => {
  for (const [language, prefix] of [["en", "Wake-up: it is 10:30."], ["zh", "唤醒：现在是 10:30。"]] as const) {
    const t = await boot(language);
    try {
      const made = t.call("schedule_wakeup", { when: { afterMinutes: 30 }, note: "check the build" });
      expect(made.pendingInThisConversation).toBe(1);
      const id = made.id as string;
      // the tool used the real clock; move its row to the test's
      t.ctx.db.for(t.project.id).prepare("UPDATE plugin_schedules_wakeups SET due_at = ?, expires_at = ?, trigger_json = ? WHERE id = ?").run(T0 + 30 * MIN, T0 + 30 * MIN + 24 * HOUR, JSON.stringify({ kind: "time", dueAt: T0 + 30 * MIN }), id);
      await t.ctx.schedules.tick(T0 + 29 * MIN);
      expect(t.heard).toEqual([]);
      await t.ctx.schedules.tick(T0 + 30 * MIN);
      await settle();
      await t.ctx.schedules.tick(T0 + 31 * MIN);
      await settle();
      expect(t.heard).toHaveLength(1);
      expect(t.heard[0]!.startsWith(prefix)).toBe(true);
      expect(t.heard[0]).toContain("check the build");
      const row = t.w.get(t.project.id, id)!;
      expect(row.state).toBe("fired");
      expect(row.firedRunId).toBeTruthy();
    } finally {
      await t.ctx.fiber.dispose();
    }
  }
});

it("a re-send after a crash between send and the row update starts no second turn", async () => {
  const t = await boot();
  try {
    const wake = t.w.schedule(t.project.id, t.thread.id, null, { afterMinutes: 5 }, "again", T0);
    const text = "Wake-up: it is 10:05. You scheduled it to: again\nThis turn was started by your wake-up, not by the person. Carry on with what you said you would do; anything outward-facing still needs the person's yes.";
    const { runId } = t.ctx.agent.send(t.project.id, t.thread.id, { kind: "text", text }, { requestId: `wakeup:${wake.id}`, source: { kind: "wakeup", wakeupId: wake.id } });
    await settle();
    await t.ctx.schedules.tick(T0 + 9 * MIN);
    await settle();
    expect(t.heard).toHaveLength(1);
    expect(t.w.get(t.project.id, wake.id)).toMatchObject({ state: "fired", firedRunId: runId });
  } finally {
    await t.ctx.fiber.dispose();
  }
});

it("waits while the thread is busy and fires once that run ends", async () => {
  const t = await boot();
  try {
    t.gate.hold = true;
    t.ctx.agent.send(t.project.id, t.thread.id, { kind: "text", text: "busy" });
    await settle();
    const wake = t.w.schedule(t.project.id, t.thread.id, null, { afterMinutes: 1 }, "later", T0);
    await t.ctx.schedules.tick(T0 + 2 * MIN);
    expect(t.w.get(t.project.id, wake.id)!.state).toBe("pending");
    t.gate.hold = false;
    t.gate.release!();
    await settle();
    await t.ctx.schedules.tick(T0 + 3 * MIN);
    await settle();
    expect(t.w.get(t.project.id, wake.id)!.state).toBe("fired");
    expect(t.heard).toHaveLength(2);
  } finally {
    await t.ctx.fiber.dispose();
  }
});

it("due while closed: fires within 24 hours, expires after", async () => {
  const t = await boot();
  try {
    const soon = t.w.schedule(t.project.id, t.thread.id, null, { afterMinutes: 10 }, "soon", T0);
    await t.ctx.schedules.tick(T0 + 20 * HOUR);
    await settle();
    expect(t.w.get(t.project.id, soon.id)!.state).toBe("fired");
    const late = t.w.schedule(t.project.id, t.thread.id, null, { afterMinutes: 10 }, "late", T0);
    await t.ctx.schedules.tick(T0 + 10 * MIN + 25 * HOUR);
    expect(t.w.get(t.project.id, late.id)).toMatchObject({ state: "expired" });
    expect(t.w.get(t.project.id, late.id)!.outcome).toContain("Gave up");
    // finished rows go 7 days after they ended
    await t.ctx.schedules.tick(T0 + 10 * MIN + 25 * HOUR + 8 * 24 * HOUR);
    expect(t.w.get(t.project.id, late.id)).toBeNull();
  } finally {
    await t.ctx.fiber.dispose();
  }
});

it("refuses a 4th in a thread, the 21st in a project, bad times, and a call outside a run", async () => {
  const t = await boot();
  try {
    const when = { afterMinutes: 60 };
    for (let i = 0; i < 3; i++) t.call("schedule_wakeup", { when, note: "n" });
    expect(() => t.call("schedule_wakeup", { when, note: "n" })).toThrow(/already has 3 pending wake-ups \(/);
    expect(() => t.call("schedule_wakeup", { when: { afterMinutes: 0 }, note: "n" })).toThrow();
    expect(() => t.call("schedule_wakeup", { when: { at: new Date(Date.now() + 30_000).toISOString() }, note: "n" })).toThrow(/at least 1 minute/);
    expect(() => t.call("schedule_wakeup", { when: { at: new Date(Date.now() + 73 * HOUR).toISOString() }, note: "n" })).toThrow(/at most 72 hours/);
    expect(() => t.call("schedule_wakeup", { when: { at: "tomorrow" }, note: "n" })).toThrow(/HH:MM/);
    expect(t.call("schedule_wakeup", { when: { at: new Date(Date.now() + 2 * HOUR).toISOString() }, note: "iso" }, t.inv(t.ctx.agent.newThread(t.project.id, "echo").id)).dueAt).toBeGreaterThan(Date.now());
    expect(() => t.call("schedule_wakeup", { when, note: "n" }, { by: "ai:test", projectId: t.project.id })).toThrow("only a conversation in Tomrade can schedule a wake-up");

    for (let i = 0; i < 20 - 4; i++) t.call("schedule_wakeup", { when, note: "n" }, t.inv(t.ctx.agent.newThread(t.project.id, "echo").id));
    expect(() => t.call("schedule_wakeup", { when, note: "n" }, t.inv(t.ctx.agent.newThread(t.project.id, "echo").id))).toThrow(/project already has 20/);
  } finally {
    await t.ctx.fiber.dispose();
  }
});

it("allows 5 wake-up turns since the person last wrote, refuses the 6th; only the person's message resets", async () => {
  const c = await boot();
  try {
    const fire = (n: number) => {
      for (let i = 0; i < n; i++) {
        const made = c.w.schedule(c.project.id, c.thread.id, `r${i}`, { afterMinutes: 5 }, "chain", T0);
        c.ctx.db.for(c.project.id).prepare("UPDATE plugin_schedules_wakeups SET fired_run_id = ?, state = 'fired', ended_at = ? WHERE id = ?").run(`f${i}`, T0, made.id);
      }
    };
    const again = () => c.w.schedule(c.project.id, c.thread.id, "r", { afterMinutes: 5 }, "chain", T0);
    fire(5);
    expect(again).toThrow(/5 wake-up turns since the person last wrote.*ask the person/);
    // an IM relay, a routine and the like are not the person
    c.ctx.agent.send(c.project.id, c.thread.id, { kind: "text", text: "relayed" }, { requestId: "im:1", source: { kind: "im" } });
    await settle();
    c.ctx.agent.send(c.project.id, c.thread.id, { kind: "text", text: "routine" });
    await settle();
    expect(again).toThrow(/since the person last wrote/);
    // the person's composer send resets it
    c.ctx.agent.send(c.project.id, c.thread.id, { kind: "text", text: "hi" }, { requestId: "person:1", source: { kind: "person" } });
    await settle();
    expect(again().state).toBe("pending");
  } finally {
    await c.ctx.fiber.dispose();
  }
});

it("lists and cancels only the caller's thread", async () => {
  const t = await boot();
  try {
    const other = t.ctx.agent.newThread(t.project.id, "echo");
    const mine = t.call("schedule_wakeup", { when: { afterMinutes: 10 }, note: "mine" });
    const theirs = t.call("schedule_wakeup", { when: { afterMinutes: 10 }, note: "theirs" }, t.inv(other.id));
    expect(t.call("list_wakeups", {}).map((x: any) => x.id)).toEqual([mine.id]);
    expect(() => t.call("cancel_wakeup", { id: theirs.id })).toThrow(/No such wake-up/);
    expect(t.call("cancel_wakeup", { id: mine.id })).toEqual({ cancelled: true });
    expect(() => t.call("cancel_wakeup", { id: mine.id })).toThrow(/already finished/);
    expect(t.call("list_wakeups", {})[0]).toMatchObject({ id: mine.id, state: "cancelled", outcome: "Cancelled" });
  } finally {
    await t.ctx.fiber.dispose();
  }
});

it("deleting the thread deletes its wake-ups; an archived thread's ends failed", async () => {
  const t = await boot();
  try {
    const gone = t.ctx.agent.newThread(t.project.id, "echo");
    const a = t.w.schedule(t.project.id, gone.id, null, { afterMinutes: 5 }, "x", T0);
    t.ctx.agent.deleteThread(t.project.id, gone.id);
    expect(t.w.get(t.project.id, a.id)).toBeNull();
    const b = t.w.schedule(t.project.id, t.thread.id, null, { afterMinutes: 5 }, "y", T0);
    t.ctx.agent.archiveThread(t.project.id, t.thread.id);
    await t.ctx.schedules.tick(T0 + 6 * MIN);
    expect(t.w.get(t.project.id, b.id)).toMatchObject({ state: "failed" });
    expect(t.w.get(t.project.id, b.id)!.outcome).toMatch(/^Could not wake this conversation: /);
    expect(t.heard).toEqual([]);
  } finally {
    await t.ctx.fiber.dispose();
  }
});

it("posts one wakeup card and every state change updates that same card; the IPC cancel refuses a finished one", async () => {
  const t = await boot();
  try {
    const cards = () => t.ctx.agent.store.cards(t.project.id, t.thread.id).filter((c) => c.schema === "wakeup");
    const row = (id: string, due: number) => t.ctx.db.for(t.project.id).prepare("UPDATE plugin_schedules_wakeups SET due_at = ?, expires_at = ?, trigger_json = ? WHERE id = ?").run(due, due + 24 * HOUR, JSON.stringify({ kind: "time", dueAt: due }), id);
    const a = t.call("schedule_wakeup", { when: { afterMinutes: 30 }, note: "a" }).id as string;
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toMatchObject({ id: `wakeup:${a}`, title: "Wake-up", data: { state: "pending", note: "a", outcome: null } });
    row(a, T0 + 30 * MIN);
    await t.ctx.schedules.tick(T0 + 30 * MIN);
    await settle();
    expect(cards()).toHaveLength(1);
    expect((cards()[0]!.data as any).state).toBe("fired");

    const b = t.call("schedule_wakeup", { when: { afterMinutes: 30 }, note: "b" }).id as string;
    expect(cards()).toHaveLength(2);
    await t.ctx.schedules.wakeups.cancel(t.project.id, null, b);
    expect(cards()).toHaveLength(2);
    expect(cards().find((c) => c.id === `wakeup:${b}`)!.data).toMatchObject({ state: "cancelled", outcome: "Cancelled" });
    expect(() => t.w.cancel(t.project.id, null, b)).toThrow(/already finished/);
    expect(() => t.w.cancel(t.project.id, null, a)).toThrow(/already fired/);

    const c = t.call("schedule_wakeup", { when: { afterMinutes: 30 }, note: "c" }).id as string;
    row(c, T0 + 5 * MIN);
    t.ctx.db.for(t.project.id).prepare("UPDATE plugin_schedules_wakeups SET expires_at = ? WHERE id = ?").run(T0 + 6 * MIN, c);
    await t.ctx.schedules.tick(T0 + 7 * MIN);
    expect(cards()).toHaveLength(3);
    expect(cards().find((x) => x.id === `wakeup:${c}`)!.data).toMatchObject({ state: "expired" });
    t.heard.length = 0;
    await settle();
    expect(t.heard).toEqual([]);
  } finally {
    await t.ctx.fiber.dispose();
  }
});

// the item write ticks on the real clock, so these run on it too
async function watched(status: "doing" | "done") {
  const t = await boot();
  const board = t.ctx.boards.list(t.project.id)[0]!;
  const item = t.ctx.items.create({ projectId: t.project.id, title: "Watched", boardId: board.id, by: "human" });
  const wake = t.w.schedule(t.project.id, t.thread.id, null, { onItemStatus: { key: item.key, status } }, "check it", Date.now());
  const move = (to: "todo" | "doing" | "verifying" | "done") => t.ctx.items.update(t.project.id, item.id, { status: to }, "human");
  return { t, wake, move };
}

it("a status wake-up fires when the ticket passed through the target and left between ticks", async () => {
  const { t, wake, move } = await watched("doing");
  try {
    move("doing");
    move("verifying");
    await t.ctx.schedules.tick(Date.now() + MIN);
    await settle();
    expect(t.w.get(t.project.id, wake.id)!.state).toBe("fired");
    expect(t.heard[0]).toContain("Doing");
  } finally {
    await t.ctx.fiber.dispose();
  }
});

it("a status wake-up that came due while the thread was busy fires once it is free, though the ticket moved on", async () => {
  const { t, wake, move } = await watched("doing");
  try {
    t.gate.hold = true;
    t.ctx.agent.send(t.project.id, t.thread.id, { kind: "text", text: "busy" });
    await settle();
    move("doing");
    await t.ctx.schedules.tick(Date.now() + MIN);
    expect(t.w.get(t.project.id, wake.id)!.state).toBe("pending");
    move("verifying");
    t.gate.hold = false;
    t.gate.release!();
    await settle();
    await t.ctx.schedules.tick(Date.now() + 2 * MIN);
    await settle();
    expect(t.w.get(t.project.id, wake.id)!.state).toBe("fired");
  } finally {
    await t.ctx.fiber.dispose();
  }
});

it("a status wake-up ends with the reason when the ticket reaches Done without passing the target", async () => {
  const { t, wake, move } = await watched("doing");
  try {
    move("done");
    await t.ctx.schedules.tick(Date.now() + MIN);
    await settle();
    const row = t.w.get(t.project.id, wake.id)!;
    expect(row.state).toBe("fired");
    expect(t.heard[0]).toContain("is Done, so it will not reach Doing");
  } finally {
    await t.ctx.fiber.dispose();
  }
});

it("schedule_wakeup with onItemStatus: schedules, refuses an unknown key, a ticket already there, and expiry without it", async () => {
  const t = await boot();
  try {
    const board = t.ctx.boards.list(t.project.id)[0]!;
    const item = t.ctx.items.create({ projectId: t.project.id, title: "Watched", boardId: board.id, by: "human" });
    const when = { onItemStatus: { key: item.key, status: "done" } };
    const made = t.call("schedule_wakeup", { when, note: "after the merge" });
    expect(made.trigger).toContain(item.key);
    expect(made.dueAt).toBeNull();
    expect(made.expiresAt - Date.now()).toBeGreaterThan(23 * HOUR);
    expect(t.call("schedule_wakeup", { when, note: "n", expiresAfterMinutes: 60 }).expiresAt - Date.now()).toBeLessThan(2 * HOUR);

    expect(() => t.call("schedule_wakeup", { when: { onItemStatus: { key: "NOPE-999", status: "done" } }, note: "n" })).toThrow(/No ticket NOPE-999/);
    expect(() => t.call("schedule_wakeup", { when: { onItemStatus: { key: item.key, status: item.status } }, note: "n" })).toThrow(/already/);
    expect(() => t.call("schedule_wakeup", { when: { afterMinutes: 10 }, note: "n", expiresAfterMinutes: 60 })).toThrow(/only goes with onItemStatus/);

    // fires through the tick once the ticket gets there
    t.ctx.items.update(t.project.id, item.id, { status: "done" }, "human");
    await t.ctx.schedules.tick(Date.now() + MIN);
    await settle();
    expect(t.w.get(t.project.id, made.id)!.state).toBe("fired");
  } finally {
    await t.ctx.fiber.dispose();
  }
});

it("cancel errors, state name included, come out in the person's language", async () => {
  const t = await boot("zh");
  try {
    const id = t.call("schedule_wakeup", { when: { afterMinutes: 30 }, note: "a" }).id as string;
    t.w.cancel(t.project.id, null, id);
    expect(() => t.w.cancel(t.project.id, null, id)).toThrow("这个唤醒已经结束（已取消）");
    expect(() => t.w.cancel(t.project.id, null, "nope")).toThrow("这个对话里没有这个唤醒");
  } finally { await t.ctx.fiber.dispose(); }
});
