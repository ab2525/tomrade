import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Service, type Context } from "cordis";
import { fresh, settle } from "@tomradex/testkit";
import { Tools } from "@tomradex/tools";
import { Agent } from "@tomradex/agent";
import { Settings } from "@tomradex/settings";
import { BatchPending } from "@tomradex/llm";
import { BatchDraft } from "@tomradex/batch-draft";

class FakeLlm extends Service {
  static provide = "llm";
  batches = true;
  held = { write: true, proof: true };
  failing = { write: false, proof: false };
  asked: { key?: string; user: string; delivery?: string; purpose?: string; role?: string }[] = [];
  batchesAsked: (string | undefined)[] = [];
  constructor(ctx: Context) {
    super(ctx, "llm");
  }
  async workerBatches(role?: string) {
    this.batchesAsked.push(role);
    return this.batches;
  }
  async completeJson(_schema: unknown, request: { key?: string; user: string; delivery?: string; purpose?: string; role?: string }) {
    this.asked.push(request);
    const step = request.key!.endsWith(":proof") ? "proof" : "write";
    if (this.failing[step]) throw new Error("the model fell over");
    if (this.held[step]) throw new BatchPending(request.key!);
    return step === "write" ? { markdown: "# Release notes\n" } : { markdown: "# Release notes, checked\n", notes: ["Fixed a typo", "Could not verify PR #2"] };
  }
}

class FakeFiles extends Service {
  static provide = "files";
  static inject = ["items"];
  versions = new Map<string, { fileId: string; path: string; body: string }>();
  constructor(ctx: Context) {
    super(ctx, "files");
    ctx.effect(() => ctx.items.files({ getVersion: async (_p, ref) => (this.versions.get(ref.versionId)?.fileId === ref.fileId ? ref : null), describe: async () => [] }));
  }
  pathFor(_projectId: string, itemId: string, p: string) {
    return `work/${itemId}/${p}`;
  }
  async write(_projectId: string, p: string, body: string) {
    const versionId = `v${this.versions.size + 1}`;
    const fileId = `f:${p}`;
    this.versions.set(versionId, { fileId, path: p, body });
    return { fileId, versionId, path: p, size: body.length };
  }
  async readVersion(_projectId: string, ref: { fileId: string; versionId: string }) {
    const v = this.versions.get(ref.versionId);
    return v && v.fileId === ref.fileId ? { ...v, versionId: ref.versionId, name: path.basename(v.path), mime: "text/markdown", size: v.body.length, encoding: "utf8", truncated: false } : null;
  }
}

class FakeAlerts extends Service {
  static provide = "alerts";
  notices: { title: string; body?: string }[] = [];
  constructor(ctx: Context) {
    super(ctx, "alerts");
  }
  notify(notice: { title: string; body?: string }) {
    this.notices.push(notice);
  }
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-batch-draft-"));
  dirs.push(dir);
  const f = await fresh({ plugins: [Tools, [Settings, { path: path.join(dir, "settings.json") }], Agent, FakeLlm, FakeFiles, FakeAlerts, BatchDraft] });
  await settle();
  const llm = f.ctx.llm as unknown as FakeLlm;
  const files = f.ctx.files as unknown as FakeFiles;
  const alerts = f.ctx.alerts as unknown as FakeAlerts;
  const make = (workType: "general" | "coding" = "general") => f.items.create({ projectId: f.project.id, boardId: f.board.id, title: "Release notes", status: "doing", workType, by: "human" });
  const brief = async (body = "Facts: shipped X (PR #1). Tone: plain.") => {
    const { fileId, versionId } = await files.write(f.project.id, "brief.md", body);
    return { fileId, versionId };
  };
  const jobs = () => f.ctx.db.hub.prepare("SELECT key, stage, round, error FROM plugin_batch_draft_jobs ORDER BY round").all() as { key: string; stage: string; round: number; error: string | null }[];
  const queue = (id: string, ref: { fileId: string; versionId: string }, proofread?: boolean) =>
    f.ctx.tools.execute("queue_batch_draft", { id, brief: ref, instructions: "Write the release notes.", outputPath: "notes.md", ...(proofread === undefined ? {} : { proofread }) }, { by: "ai:mcp", projectId: f.project.id }) as Promise<{ queued: boolean; note?: string }>;
  const land = (key: string) => f.ctx.emit("llm/batchLanded", { key, purpose: "plugin:batch-draft:write", outcome: "succeeded" });
  const notes = (ticketId: string) => [...files.versions.values()].filter((v) => v.path === `work/${ticketId}/notes.md`).map((v) => v.body);
  return { f, llm, files, alerts, make, brief, jobs, queue, land, notes };
}

describe("queue_batch_draft", () => {
  it("refuses a coding ticket, an unreadable or oversized brief, a draft already out, and a worker that cannot batch, writing no job", async () => {
    const t = await boot();
    const ref = await t.brief();
    await expect(t.queue(t.make("coding").key, ref)).rejects.toThrow(/batch drafts are for general tickets/);
    const ticket = t.make();
    await expect(t.queue(ticket.key, { fileId: ref.fileId, versionId: "nope" })).rejects.toThrow(/cannot be read/);
    await expect(t.queue(ticket.key, await t.brief("x".repeat(60_001)))).rejects.toThrow(/tighten it to the facts with their sources, the structure, tone and acceptance criteria/);
    t.llm.batches = false;
    await expect(t.queue(ticket.key, ref)).rejects.toThrow(/Batch delivery is off for the worker profile, so write the document yourself/);
    expect(t.jobs()).toEqual([]);
    expect(t.llm.asked).toEqual([]);

    t.llm.batches = true;
    await t.queue(ticket.key, ref);
    await expect(t.queue(ticket.key, ref)).rejects.toThrow(/already on its way/);
    expect(t.jobs()).toHaveLength(1);
    await t.f.ctx.fiber.dispose();
  });

  it("without a proofread, queues a job, and its landing files the draft, submits it for review and ends the job", async () => {
    const t = await boot();
    const ref = await t.brief();
    const ticket = t.make();
    const out = await t.queue(ticket.key, ref, false);
    expect(out).toEqual({ queued: true, note: expect.stringContaining("End your session now") });
    const key = `batch-draft:${t.f.project.id}:${ticket.id}:1`;
    expect(t.jobs()).toEqual([{ key, stage: "writing", round: 1, error: null }]);
    expect(t.llm.batchesAsked).toEqual(["draft"]);
    expect(t.llm.asked[0]).toMatchObject({ key: `${key}:write`, delivery: "batch", role: "draft", user: expect.stringContaining("Write the release notes.\n\nBRIEF\nFacts: shipped X") });
    expect(t.f.ctx.batchDraft.pending(t.f.project.id, ticket.id)).toBe(true);

    t.llm.held.write = false;
    t.land(`${key}:write`);
    await vi.waitFor(() => expect(t.jobs()[0]!.stage).toBe("delivered"));
    expect(t.llm.asked.map((a) => a.key)).toEqual([`${key}:write`, `${key}:write`]);
    expect(t.notes(ticket.id)).toEqual(["# Release notes\n"]);
    const item = t.f.items.get(t.f.project.id, ticket.id)!;
    expect(item.status).toBe("verifying");
    expect(item.evidence.resources).toMatchObject([{ name: "notes.md", role: "output", createdBy: "ai:batch-draft" }]);
    expect(item.evidence.submissions.at(-1)).toMatchObject({ report: "Written from the brief brief.md through the Batch API (half price). Review it as any delivery.", artifactIds: [item.evidence.resources[0]!.id], submittedBy: "ai:batch-draft" });
    expect(t.f.ctx.batchDraft.pending(t.f.project.id, ticket.id)).toBe(false);

    // a second round, after changes are requested, goes out under its own key
    t.f.items.reviewDelivery(t.f.project.id, ticket.id, { submissionId: item.evidence.submissions.at(-1)!.id, decision: "changes-requested", comment: "Shorter" }, item.version);
    t.llm.held.write = true;
    await t.queue(ticket.key, ref, false);
    expect(t.llm.asked.at(-1)!.key).toBe(`batch-draft:${t.f.project.id}:${ticket.id}:2:write`);
    expect(t.jobs().map((j) => j.stage)).toEqual(["delivered", "writing"]);
    await t.f.ctx.fiber.dispose();
  });

  it("a landing whose re-ask fails marks the job failed and alerts the person", async () => {
    const t = await boot();
    const ticket = t.make();
    await t.queue(ticket.id, await t.brief());
    t.llm.failing.write = true;
    t.land(`batch-draft:${t.f.project.id}:${ticket.id}:1:write`);
    await vi.waitFor(() => expect(t.jobs()[0]).toMatchObject({ stage: "failed", error: "the model fell over" }));
    expect(t.alerts.notices).toEqual([{ title: `Batch draft for ${ticket.key} failed`, body: "the model fell over" }]);
    expect(t.f.ctx.batchDraft.pending(t.f.project.id, ticket.id)).toBe(false);
    await t.f.ctx.fiber.dispose();
  });

  it("by default files the landed draft without delivering, proofreads it in a second batch, and delivers the corrected version with its notes", async () => {
    const t = await boot();
    const ticket = t.make();
    await t.queue(ticket.key, await t.brief());
    const key = `batch-draft:${t.f.project.id}:${ticket.id}:1`;

    t.llm.held.write = false;
    t.land(`${key}:write`);
    await vi.waitFor(() => expect(t.jobs()[0]!.stage).toBe("proofreading"));
    expect(t.notes(ticket.id)).toEqual(["# Release notes\n"]);
    expect(t.llm.asked.at(-1)).toMatchObject({ key: `${key}:proof`, delivery: "batch", role: "draft", purpose: "plugin:batch-draft:proofread", user: "BRIEF\nFacts: shipped X (PR #1). Tone: plain.\n\nDRAFT\n# Release notes\n" });
    let item = t.f.items.get(t.f.project.id, ticket.id)!;
    expect(item.evidence.submissions).toEqual([]);
    expect(t.f.ctx.batchDraft.pending(t.f.project.id, ticket.id)).toBe(true);

    t.llm.held.proof = false;
    t.land(`${key}:proof`);
    await vi.waitFor(() => expect(t.jobs()[0]!.stage).toBe("delivered"));
    expect(t.llm.asked.at(-1)!.key).toBe(`${key}:proof`);
    expect(t.notes(ticket.id)).toEqual(["# Release notes\n", "# Release notes, checked\n"]);
    item = t.f.items.get(t.f.project.id, ticket.id)!;
    expect(item.evidence.resources).toHaveLength(1);
    expect(item.evidence.submissions.at(-1)).toMatchObject({
      report: "Written from the brief brief.md and proofread against it, both through the Batch API (half price). Changes and unverified claims:\n- Fixed a typo\n- Could not verify PR #2",
      artifactIds: [item.evidence.resources[0]!.id]
    });
    expect(t.f.ctx.batchDraft.pending(t.f.project.id, ticket.id)).toBe(false);
    await t.f.ctx.fiber.dispose();
  });

  it("a proofread that fails delivers the unproofread draft with a note saying so", async () => {
    const t = await boot();
    const ticket = t.make();
    await t.queue(ticket.key, await t.brief());
    const key = `batch-draft:${t.f.project.id}:${ticket.id}:1`;
    t.llm.held.write = false;
    t.land(`${key}:write`);
    await vi.waitFor(() => expect(t.jobs()[0]!.stage).toBe("proofreading"));

    t.llm.failing.proof = true;
    t.land(`${key}:proof`);
    await vi.waitFor(() => expect(t.jobs()[0]).toMatchObject({ stage: "delivered", error: null }));
    expect(t.notes(ticket.id).at(-1)).toBe("# Release notes\n");
    expect(t.f.items.get(t.f.project.id, ticket.id)!.evidence.submissions.at(-1)!.report).toBe(
      "Written from the brief brief.md through the Batch API (half price). Review it as any delivery. The proofread did not complete; this is the unproofread draft."
    );
    expect(t.alerts.notices).toEqual([]);
    await t.f.ctx.fiber.dispose();
  });

  it("offers its playbook", async () => {
    const t = await boot();
    expect(t.f.ctx.agent.playbookIndex().find((p) => p.id === "document.batch-draft")).toMatchObject({ title: "Draft a document through the Batch API" });
    await t.f.ctx.fiber.dispose();
  });
});
