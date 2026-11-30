import path from "node:path";
import { fileURLToPath } from "node:url";
import { Service, type Context } from "cordis";
import { z } from "zod";
import { NotFoundError, languageTag, type Author, type Item } from "@tomradex/domain";
import { errorMessage, localeOf } from "@tomradex/contracts";
import { loadPlaybookDir } from "@tomradex/agent";
import type {} from "@tomradex/alerts";
import type {} from "@tomradex/db";
import type {} from "@tomradex/files";
import type {} from "@tomradex/items";
import { BatchPending } from "@tomradex/llm";
import { defineTool, requireProjectId } from "@tomradex/tools";
import { BATCH_DRAFT_WORDS } from "./words.js";

declare module "cordis" {
  interface Context {
    batchDraft: BatchDraft;
  }
}

const TABLE = "plugin_batch_draft_jobs";
const MIGRATIONS = [
  {
    version: 1,
    up: `CREATE TABLE ${TABLE} (key TEXT PRIMARY KEY, project_id TEXT NOT NULL, item_id TEXT NOT NULL, round INTEGER NOT NULL, stage TEXT NOT NULL, brief_file_id TEXT NOT NULL, brief_version_id TEXT NOT NULL, instructions TEXT NOT NULL, output_path TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
         CREATE INDEX ${TABLE}_item ON ${TABLE} (project_id, item_id)`
  }
];

/** A fresh batch request pays half on its whole input; past this the agent writing in its own warm session is cheaper. */
const BRIEF_MAX = 60_000;
const AUTHOR: Author = "ai:batch-draft";
const DRAFT_SYSTEM =
  "Write the requested document in Markdown from the brief alone. Do not invent facts the brief does not support. Follow the structure, tone and language the brief asks for. " +
  'Return JSON only: {"markdown": "<the whole document>"}';
const answer = z.object({ markdown: z.string().min(1) });

interface Job {
  key: string;
  project_id: string;
  item_id: string;
  round: number;
  stage: "writing" | "delivered" | "failed";
  brief_file_id: string;
  brief_version_id: string;
  instructions: string;
  output_path: string;
}

export class BatchDraft extends Service {
  static provide = "batchDraft";
  static inject = ["db", "llm", "items", "files", "tools", "agent"];

  private readonly home: Context;

  constructor(ctx: Context) {
    super(ctx, "batchDraft");
    this.home = ctx;
  }

  [Service.init]() {
    const ctx = this.home;
    ctx.db.migrate("batch_draft", MIGRATIONS, { scope: "hub", tables: { [TABLE]: { export: false } } });
    ctx.on("llm/batchLanded", ({ key }) => {
      if (key.startsWith("batch-draft:") && key.endsWith(":write")) void this.landed(key.slice(0, -":write".length)).catch((err) => ctx.logger.warn(`batch draft ${key}: ${errorMessage(err)}`));
    });
    ctx.tools.register(
      defineTool({
        name: "queue_batch_draft",
        title: "Draft a document through the Batch API",
        description:
          "For a general ticket's clerical document (release notes, changelog, summary): Tomrade writes it from a compact brief you saved with write_file, through the Batch API at half price, and submits it for review when it lands. " +
          "Refuses when batch delivery is off; then write the document yourself.",
        input: z.object({
          projectId: z.string().optional(),
          id: z.string().describe("The ticket's id, or its key such as TOM-12"),
          brief: z.object({ fileId: z.string(), versionId: z.string() }).describe("The brief, as write_file returned it"),
          instructions: z.string().min(1).max(4000).describe("Which document to write from the brief"),
          outputPath: z.string().describe("Where the document goes inside the ticket's workstream folder, e.g. release-notes.md")
        }),
        execute: (args, inv) => this.queue(requireProjectId("queue_batch_draft", args.projectId, inv), args.id, args.brief, args.instructions, args.outputPath)
      })
    );
    for (const playbook of loadPlaybookDir(fileURLToPath(new URL("../playbooks", import.meta.url)), (file, err) => ctx.logger.warn(`${file}: ${errorMessage(err)}`))) ctx.agent.playbook(playbook);
  }

  /** A draft for this ticket is out and has not landed. */
  pending(projectId: string, itemId: string): boolean {
    return !!this.home.db.hub.prepare(`SELECT 1 FROM ${TABLE} WHERE project_id = ? AND item_id = ? AND stage = 'writing'`).get(projectId, itemId);
  }

  async queue(projectId: string, id: string, brief: { fileId: string; versionId: string }, instructions: string, outputPath: string): Promise<{ queued: boolean; note?: string; delivered?: boolean }> {
    const item = this.ticket(projectId, id);
    if (item.workType !== "general") throw new Error(`${item.key} is a ${item.workType} ticket; batch drafts are for general tickets`);
    await this.brief(projectId, brief);
    if (this.pending(projectId, item.id)) throw new Error(`A batch draft for ${item.key} is already on its way; wait for it to land`);
    if (!(await this.home.llm.workerBatches("draft"))) throw new Error("Batch delivery is off for the worker profile, so write the document yourself in this session; that is cheaper than a fresh standard request");
    this.home.files.pathFor(projectId, item.id, outputPath);
    const db = this.home.db.hub;
    const round = ((db.prepare(`SELECT MAX(round) AS n FROM ${TABLE} WHERE project_id = ? AND item_id = ?`).get(projectId, item.id) as { n: number | null }).n ?? 0) + 1;
    const now = Date.now();
    const job: Job = { key: `batch-draft:${projectId}:${item.id}:${round}`, project_id: projectId, item_id: item.id, round, stage: "writing", brief_file_id: brief.fileId, brief_version_id: brief.versionId, instructions, output_path: outputPath };
    db.prepare(`INSERT INTO ${TABLE} (key, project_id, item_id, round, stage, brief_file_id, brief_version_id, instructions, output_path, created_at, updated_at) VALUES (?, ?, ?, ?, 'writing', ?, ?, ?, ?, ?, ?)`).run(job.key, projectId, item.id, round, brief.fileId, brief.versionId, instructions, outputPath, now, now);
    try {
      await this.deliver(job);
      return { queued: false, delivered: true };
    } catch (err) {
      if (err instanceof BatchPending) return { queued: true, note: this.words()("queuedNote") };
      this.stage(job.key, "failed", errorMessage(err));
      throw err;
    }
  }

  private words() {
    return BATCH_DRAFT_WORDS(languageTag(localeOf(this.home)));
  }

  private ticket(projectId: string, id: string): Item {
    const items = this.home.items;
    const byKey = /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(id.trim()) ? items.getByKey(projectId, id.trim()) : null;
    const item = items.get(projectId, id) ?? (byKey && byKey.key.toUpperCase() === id.trim().toUpperCase() ? byKey : null);
    if (!item) throw new NotFoundError(id);
    return item;
  }

  private async brief(projectId: string, ref: { fileId: string; versionId: string }) {
    const version = await this.home.files.readVersion(projectId, ref).catch(() => null);
    if (!version || version.encoding !== "utf8") throw new Error(`Version ${ref.versionId} of file ${ref.fileId} cannot be read; save the brief with write_file and pass the fileId and versionId it returns`);
    if (version.truncated || version.body.length > BRIEF_MAX) throw new Error(`The brief is over ${BRIEF_MAX} characters; tighten it to the facts with their sources, the structure, tone and acceptance criteria, save it again and queue that version`);
    return version;
  }

  private stage(key: string, stage: Job["stage"], error: string | null = null): void {
    this.home.db.hub.prepare(`UPDATE ${TABLE} SET stage = ?, error = ?, updated_at = ? WHERE key = ?`).run(stage, error, Date.now(), key);
  }

  /** Asks for the draft with the job's key (a landed answer comes back without a new request), then files and submits it. */
  private async deliver(job: Job): Promise<void> {
    const { files, items, llm } = this.home;
    const brief = await this.brief(job.project_id, { fileId: job.brief_file_id, versionId: job.brief_version_id });
    const { markdown } = await llm.completeJson(answer, {
      system: DRAFT_SYSTEM,
      user: `${job.instructions}\n\nBRIEF\n${brief.body}`,
      maxTokens: 32_000,
      delivery: "batch",
      key: `${job.key}:write`,
      timeoutMs: 0,
      role: "draft",
      purpose: "plugin:batch-draft:write"
    });
    const saved = await files.write(job.project_id, files.pathFor(job.project_id, job.item_id, job.output_path), markdown);
    if (!saved.fileId || !saved.versionId) throw new Error(`Files kept no version of ${saved.path}`);
    const withResource = await items.addResource(job.project_id, job.item_id, { name: path.posix.basename(saved.path), role: "output", file: { fileId: saved.fileId, versionId: saved.versionId } }, AUTHOR);
    items.submitDelivery(job.project_id, job.item_id, { report: this.words()("deliveredReport", { brief: brief.path }), artifactIds: [withResource.evidence.resources.at(-1)!.id] }, AUTHOR);
    this.stage(job.key, "delivered");
  }

  private readonly landing = new Set<string>();

  private async landed(key: string): Promise<void> {
    const job = this.home.db.hub.prepare(`SELECT * FROM ${TABLE} WHERE key = ?`).get(key) as Job | undefined;
    if (!job || job.stage !== "writing" || this.landing.has(key)) return;
    this.landing.add(key);
    try {
      await this.deliver(job);
    } catch (err) {
      if (err instanceof BatchPending) return;
      this.stage(key, "failed", errorMessage(err));
      const ticket = this.home.items.get(job.project_id, job.item_id)?.key ?? job.item_id;
      this.home.get("alerts")?.notify({ title: this.words()("failedTitle", { key: ticket }), body: errorMessage(err) });
    } finally {
      this.landing.delete(key);
    }
  }
}

export default BatchDraft;
