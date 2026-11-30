import { describe, expect, it } from "vitest";
import type { Context } from "cordis";
import { fresh, settle } from "@tomradex/testkit";
import { Tools } from "@tomradex/tools";
import memory from "@tomradex/memory";

async function boot(opts: { schedules?: boolean; syncFails?: boolean } = {}) {
  const store = new Map<string, string>();
  const calls: string[] = [];
  const templates: { id: string; name: string; action: { kind: string; prompt: string } }[] = [];
  const schedules: unknown[] = [];
  const playbooks: { id: string; body: string }[] = [];
  const fakes = (ctx: Context) => {
    ctx.provide("agent", { conversations: () => [], conversationMessages: () => [], playbook: (p: never) => void playbooks.push(p) } as never);
    ctx.provide("files", {
      setSyncRules: async (_p: string, paths: string[], mode: string) => {
        if (opts.syncFails) throw new Error("no selective sharing");
        calls.push(`sync ${paths} ${mode}`);
      },
      read: async (_p: string, path: string) => store.get(path) ?? null,
      save: async (_p: string, path: string, body: string) => (store.set(path, body), { ok: true })
    } as never);
    if (opts.schedules !== false)
      ctx.provide("schedules", {
        templates: () => templates,
        createTemplate: (_p: string, t: never) => (templates.push({ id: `t${templates.length}`, ...(t as object) } as never), templates.at(-1)),
        createSchedule: (_p: string, s: unknown) => void schedules.push(s)
      } as never);
  };
  const bag = await fresh({ plugins: [Tools, { name: "fakes", apply: fakes }, memory as never] });
  await settle();
  const run = (args: Record<string, unknown>, ask?: (t: string, o: string[]) => Promise<string | null>) =>
    bag.ctx.tools.execute("set_up_memory", args, { by: "ai:test", projectId: bag.project.id, run: { id: "r1", threadId: "me", projectId: bag.project.id } as never, ...(ask && { ask }) }) as Promise<Record<string, unknown>>;
  return { run, store, calls, templates, schedules, playbooks };
}

const yes = async (_t: string, o: string[]) => o[0]!;

describe("set_up_memory", () => {
  it("registers the distill playbook with every step", async () => {
    const { playbooks } = await boot();
    expect(playbooks.map((p) => p.id)).toEqual(["memory.distill"]);
    const body = playbooks[0]!.body;
    expect(body).toContain("Never call update_project_brief");
    for (let i = 1; i <= 11; i++) expect(body).toMatch(new RegExp(`^${i}\. `, "m"));
  });

  it("writes nothing without confirmation or when declined", async () => {
    const b = await boot();
    await expect(b.run({})).rejects.toThrow(/userSaid/);
    expect((await b.run({}, async (_t, o) => o[1]!)).setUp).toBe(false);
    expect(b.calls).toEqual([]);
    expect(b.store.size).toBe(0);
    expect(b.templates).toEqual([]);
  });

  it("sets up through ask, and a second call creates no duplicates", async () => {
    const b = await boot();
    const asked: string[] = [];
    const first = await b.run({}, async (t, o) => (asked.push(t), o[0]!));
    expect(asked[0]).toContain("23:30");
    expect(first).toMatchObject({ setUp: true, routine: "created" });
    expect(b.calls).toEqual(["sync memory local"]);
    expect([...b.store.keys()].sort()).toEqual(["memory/README.md", "memory/review.md"]);
    expect(b.store.get("memory/review.md")).toMatch(/## Brief candidates[\s\S]*## Conflicts[\s\S]*## Personal \(not stored yet\)/);
    expect(b.templates).toHaveLength(1);
    expect(b.templates[0]).toMatchObject({ name: "Distill memory", action: { kind: "assistant", prompt: "Open the memory.distill playbook and follow it.", engine: null, options: null } });
    expect(b.schedules).toEqual([{ templateId: "t0", cadence: { kind: "daily", at: "23:30" }, catchUp: true }]);
    const second = await b.run({ userSaid: "yes" });
    expect(second).toMatchObject({ routine: "exists", created: [] });
    expect(b.templates).toHaveLength(1);
    expect(b.schedules).toHaveLength(1);
  });

  it("does not overwrite existing files", async () => {
    const b = await boot();
    b.store.set("memory/README.md", "mine");
    await b.run({}, yes);
    expect(b.store.get("memory/README.md")).toBe("mine");
  });

  it("stops before writing anything when the sync rule fails", async () => {
    const b = await boot({ syncFails: true });
    await expect(b.run({}, yes)).rejects.toThrow(/selective/);
    expect(b.store.size).toBe(0);
    expect(b.templates).toEqual([]);
  });

  it("says to run the distill by hand without schedules", async () => {
    const b = await boot({ schedules: false });
    const r = await b.run({}, yes);
    expect(r).toMatchObject({ routine: "unavailable" });
    expect(r.note).toContain("memory.distill");
    expect(b.store.size).toBe(2);
  });
});
