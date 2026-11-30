import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Context } from "cordis";
import type { z } from "zod";
import { describe, expect, it } from "vitest";
import { Contributions } from "@tomradex/contributions";
import type { Item } from "@tomradex/domain";
import { Inbox, entryId, type InboxEntry } from "@tomradex/inbox";
import { BatchPending, FakeLlm, type CompletionRequest } from "@tomradex/llm";
import { Settings } from "@tomradex/settings";
import { fresh, settle } from "@tomradex/testkit";
import * as InboxTriage from "@tomradex/inbox-triage";
import { candidates, suggest } from "@tomradex/inbox-triage";

const entry = (id: string, title: string, body = ""): InboxEntry => ({
  id,
  projectId: "p",
  source: "app",
  externalId: id.toUpperCase(),
  url: null,
  kind: "feedback",
  reporter: null,
  title,
  body,
  attachments: [],
  receivedAt: 0,
  status: "new",
  itemId: null,
  closeReason: null,
  reply: null,
  repliedAt: null,
  triagedAt: null,
  activityAt: null,
  shippedIn: null,
  duplicateOf: null,
  suggestion: null,
  suggestError: null
});

const item = (id: string, key: string, title: string, extra: Partial<Item> = {}) => ({ id, key, title, body: "", kind: "ticket", status: "todo", ...extra }) as Item;

describe("inbox triage", () => {
  const items = [item("i1", "TOM-1", "Login times out on slow networks"), item("i2", "TOM-2", "Dark mode for the board"), item("i3", "TOM-3", "Login timeout old", { status: "cancelled" })];

  it("shows the model only the tickets and entries near the feedback", () => {
    const near = candidates(entry("a", "Login times out"), items, [entry("a", "Login times out"), entry("b", "Login keeps timing out"), entry("c", "Export to CSV")]);
    expect(near.tickets.map((t) => t.key)).toEqual(["TOM-1"]);
    expect(near.entries.map((e) => e.id)).toEqual(["b"]);
  });

  it("maps the model's labels back to the ticket or entry it means", async () => {
    let prompt = "";
    const llm = new FakeLlm((_system, user) => ((prompt = user), { action: "merge", target: "T1", kind: "bug", priority: 3, title: "Login times out", reason: "Same as TOM-1", reply: "Thanks, we know." }));
    const out = await suggest(llm, entry("a", "Login times out"), { canReply: true, items, entries: [], locale: "en" });
    expect(prompt).toContain("T1 [TOM-1, todo] Login times out on slow networks");
    expect(out).toEqual({ action: "merge", kind: "bug", priority: 3, title: "Login times out", itemId: "i1", duplicateOf: null, reason: "Same as TOM-1", reply: "Thanks, we know." });

    const dup = new FakeLlm(() => ({ action: "duplicate", target: "E1", kind: "bug", priority: 2, title: "x", reason: "r", reply: "hi" }));
    expect(await suggest(dup, entry("a", "Login times out"), { canReply: false, items: [], entries: [entry("b", "Login times out again")], locale: "en" })).toMatchObject({ action: "duplicate", duplicateOf: "b", reply: null });
  });

  it("falls back to accept when the model names something it was not shown", async () => {
    const llm = new FakeLlm(() => ({ action: "merge", target: "T9", kind: "idea", priority: 1, title: "  ", reason: "r", reply: null }));
    expect(await suggest(llm, entry("a", "Dark mode please"), { canReply: true, items, entries: [], locale: "zh" })).toMatchObject({ action: "accept", itemId: null, title: "Dark mode please", reply: null });
  });
});

const answer = { action: "accept", target: null, kind: "bug", priority: 2, title: "Login times out", reason: "r", reply: null };

/** A worker whose batched answers stay pending until `landed`. */
class BatchingLlm extends FakeLlm {
  requests: CompletionRequest[] = [];
  landed = false;
  constructor() {
    super(() => answer);
  }
  override async completeJson<T>(schema: z.ZodType<T>, request: CompletionRequest): Promise<T> {
    this.requests.push(request);
    if (request.delivery === "batch" && !this.landed) throw new BatchPending(request.key!);
    return super.completeJson(schema, request);
  }
}

describe("background triage", () => {
  it("asks in the background through a batch keyed by the entry, and is null while pending", async () => {
    const llm = new BatchingLlm();
    expect(await suggest(llm, entry("a", "Login times out"), { canReply: false, items: [], entries: [], locale: "en", background: true })).toBeNull();
    expect(llm.requests[0]).toMatchObject({ delivery: "batch", key: "inbox:triage:p:a", timeoutMs: 0 });
    expect(await suggest(llm, entry("a", "Login times out"), { canReply: false, items: [], entries: [], locale: "en", background: false })).toMatchObject({ action: "accept" });
    expect(llm.requests[1]).not.toHaveProperty("delivery");
  });

  async function boot() {
    const llm = new BatchingLlm();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-triage-"));
    const f = await fresh({
      plugins: [Contributions, [Settings, { path: path.join(dir, "settings.json") }], { name: "batching-llm", apply: (ctx: Context) => ctx.provide("llm", llm) }, [Inbox, { pullMs: 3_600_000 }], InboxTriage]
    });
    const feed = ["R-AAAAAA", "R-BBBBBB"].map((externalId, i) => ({ externalId, title: `Login times out ${i}`, body: "", kind: "bug" as const, reporter: null, receivedAt: i }));
    f.ctx.inbox.source({ id: "app", title: "In-app", pull: async () => feed });
    await settle();
    const p = f.project.id;
    await f.ctx.inbox.setSource(p, "app", true);
    await f.ctx.inbox.suggestionsIdle(p);
    const land = async (id: string) => (f.ctx.emit("llm/batchLanded", { key: `inbox:triage:${p}:${id}`, purpose: "inbox", outcome: "succeeded" }), await settle());
    return { ...f, llm, p, a: entryId("app", "R-AAAAAA"), b: entryId("app", "R-BBBBBB"), land };
  }

  it("leaves pending entries blank, and a landing fills in the suggestion", async () => {
    const t = await boot();
    expect(t.llm.requests.map((r) => r.delivery)).toEqual(["batch", "batch"]);
    expect(t.ctx.inbox.get(t.p, t.a)).toMatchObject({ suggestion: null, suggestError: null });

    t.llm.landed = true;
    await t.land(t.a);
    expect(t.ctx.inbox.get(t.p, t.a)!.suggestion).toMatchObject({ action: "accept", title: "Login times out" });
    expect(t.llm.requests.at(-1)).toMatchObject({ delivery: "batch", key: `inbox:triage:${t.p}:${t.a}` });
  });

  it("asks by hand at once, and a later landing leaves that suggestion alone", async () => {
    const t = await boot();
    const mine = await t.ctx.inbox.suggest(t.p, t.b);
    expect(t.llm.requests.at(-1)).not.toHaveProperty("delivery");
    const asked = t.llm.requests.length;

    t.llm.landed = true;
    await t.land(t.b);
    expect(t.llm.requests).toHaveLength(asked);
    expect(t.ctx.inbox.get(t.p, t.b)!.suggestion).toEqual(mine.suggestion);
  });
});
