import { Context, Service } from "cordis";
import { languageName } from "@tomradex/domain";
import type {} from "@tomradex/db";
import { ImSettings } from "@tomradex/im";
import type {} from "@tomradex/ipc";
import type {} from "@tomradex/llm";
import type {} from "@tomradex/projects";
import type {} from "@tomradex/items";
import type {} from "@tomradex/oplog";
import type {} from "@tomradex/settings";
import { nextRun } from "@tomradex/schedules";
import { WorkcheckConfig, WorkcheckPluginConfig } from "./config.js";
import { inQuiet } from "./quiet.js";
import { gather, hasNews } from "./digest.js";
import { WORKCHECK_SYSTEM, workcheckUser } from "./prompt.js";
import { countOf, render } from "./render.js";
import { WorkcheckResult, validate } from "./result.js";
import { WorkcheckState, type State } from "./state.js";
import { WORKCHECK_WORDS } from "./words.js";

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const LATE_MS = 5 * 60_000;
const PROPOSAL_MS = 30 * 60_000;
export type CheckTrigger = "schedule" | "catch-up" | "manual";

/** What the Routines card shows: a project's settings, how the last check went, and whether a roundup has anyone to go to. */
export interface WorkcheckView {
  config: WorkcheckConfig;
  lastCheckAt: State["lastCheckAt"];
  lastOutcome: State["lastOutcome"];
  lastDetail: State["lastDetail"];
  nextAt: State["nextAt"];
  imPaired: boolean;
}

declare module "cordis" {
  interface Context {
    workcheck: Workcheck;
  }
  interface Events {
    /** A project's workcheck was set, or a check finished. */
    "workcheck/changed"(projectId: string): void;
  }
}

declare module "@tomradex/ipc" {
  interface Channels {
    "workcheck.get": (projectId: string) => WorkcheckView;
    "workcheck.set": (projectId: string, input: WorkcheckConfig) => WorkcheckView;
    "workcheck.run": (projectId: string) => Promise<WorkcheckView>;
  }
  interface Broadcasts {
    "workcheck.changed": (projectId: string) => void;
  }
}

/** A workcheck per project: its state, its digest, the worker call and the roundup, run on its own timer (not a routine action) so quiet hours and catch-up stay its own. */
export class Workcheck extends Service {
  static provide = "workcheck";
  static inject = ["db", "items", "oplog", "settings", "llm"];
  static Config = WorkcheckPluginConfig;

  readonly store: WorkcheckState;
  private readonly running = new Set<string>();

  constructor(
    ctx: Context,
    public readonly config: WorkcheckPluginConfig = WorkcheckPluginConfig.parse({})
  ) {
    super(ctx, "workcheck");
    this.store = new WorkcheckState(ctx);
    ctx.on("im/proposalDeclined", (projectId, itemId) => {
      const item = ctx.items.get(projectId, itemId);
      if (item) this.store.snooze(projectId, itemId, item.version);
    });
  }

  view(projectId: string): WorkcheckView {
    const { config, lastCheckAt, lastOutcome, lastDetail, nextAt } = this.store.state(projectId);
    const imPaired = ImSettings.parse(this.ctx.settings.get().im ?? {}).identities.length > 0;
    return { config, lastCheckAt, lastOutcome, lastDetail, nextAt, imPaired };
  }

  set(projectId: string, input: unknown): WorkcheckView {
    this.store.setConfig(projectId, input);
    this.ctx.emit("workcheck/changed", projectId);
    return this.view(projectId);
  }

  async run(projectId: string): Promise<WorkcheckView> {
    await this.check(projectId, "manual");
    return this.view(projectId);
  }

  /** Runs what is due. A slot is moved on first; missed slots are never replayed, one check covers everything since the watermark. */
  async tick(now = Date.now()): Promise<void> {
    const checks: Promise<void>[] = [];
    for (const projectId of this.ctx.db.openIds()) {
      try {
        const { config, nextAt } = this.store.state(projectId);
        if (!config.enabled || nextAt === null || nextAt > now) continue;
        this.store.setNextAt(projectId, nextRun({ kind: "hourly", every: config.every }, now));
        if (inQuiet(config.quiet, now)) this.store.record(projectId, { at: now, outcome: "quiet", detail: null });
        // Started, not awaited in turn: one slow check must not hold up the next project's slot.
        else checks.push(this.check(projectId, now - nextAt > LATE_MS ? "catch-up" : "schedule", now).catch((error) => this.warn(projectId, error)));
      } catch (error) {
        this.warn(projectId, error);
      }
    }
    await Promise.all(checks);
  }

  private warn(projectId: string, error: unknown) {
    this.ctx.logger("workcheck").warn(`the tick for ${projectId} failed: ${errorMessage(error)}`);
  }

  /** One check: gather, and only when something is new ask the worker once, then tell IM. The only writes are workcheck's own tables. */
  async check(projectId: string, _trigger: CheckTrigger, now = Date.now()): Promise<void> {
    if (this.running.has(projectId)) return;
    this.running.add(projectId);
    try {
      const state = this.store.state(projectId);
      const digest = gather(this.ctx, projectId, state, state.config, now);
      if (!hasNews(digest)) return this.store.record(projectId, { at: now, outcome: "nothing-new", detail: null });
      const locale = this.ctx.settings.locale();
      let result: WorkcheckResult;
      try {
        result = await this.ctx.llm.completeJson(WorkcheckResult, { system: WORKCHECK_SYSTEM, user: workcheckUser(digest, state.config, languageName(locale)), purpose: "workcheck", maxTokens: 1500, timeoutMs: 120_000 });
      } catch (error) {
        this.store.record(projectId, { at: now, outcome: "failed", detail: errorMessage(error) });
        this.ctx.logger("workcheck").warn(`the check of ${projectId} failed: ${errorMessage(error)}`);
        return;
      }
      const settled = { seq: digest.seq, seen: digest.facts.map((f) => f.id), blocked: digest.blocked, at: now };
      const kept = validate(result, digest, state.config);
      if (result.silent || (!kept.sections.length && !kept.proposals.length)) return this.store.settle(projectId, { ...settled, outcome: "silent", detail: null });
      const { title, body } = render(kept, { ...digest, project: this.ctx.get("projects")?.get(projectId)?.name ?? projectId }, locale);
      const im = this.ctx.get("im");
      const key = `workcheck:${projectId}:${digest.asOf}`;
      if (kept.proposals.length) {
        const byId = new Map(digest.candidates.map((c) => [c.itemId, c]));
        const tickets = kept.proposals.map((p) => ({ itemId: p.itemId, key: byId.get(p.itemId)!.key, status: this.ctx.items.get(projectId, p.itemId)?.status ?? "todo" }));
        im?.propose({ key, projectId, kind: "workcheck", title, body, tickets, expiresAt: now + PROPOSAL_MS });
      } else im?.announce({ key, title, body, kind: "workcheck" });
      const n = countOf(kept);
      this.store.settle(projectId, { ...settled, outcome: "sent", detail: WORKCHECK_WORDS("en")(n === 1 ? "countOne" : "countMany", { n }) });
    } finally {
      this.running.delete(projectId);
      this.ctx.emit("workcheck/changed", projectId);
    }
  }

  [Service.init]() {
    this.ctx.db.migrate("workcheck", MIGRATIONS, { tables: TABLES });
    const run = () => this.tick().catch((error) => this.ctx.logger("workcheck").warn(`the tick failed: ${errorMessage(error)}`));
    const timer = setInterval(run, this.config.tickMs);
    this.ctx.effect(() => () => clearInterval(timer), "workcheck tick");
    this.ctx.on("db/opened", () => void run());
    this.ctx.inject(["ipc"], (ctx) => {
      ctx.ipc.handle("workcheck.get", (projectId) => ctx.workcheck.view(projectId));
      ctx.ipc.handle("workcheck.set", (projectId, input) => ctx.workcheck.set(projectId, input));
      ctx.ipc.handle("workcheck.run", (projectId) => ctx.workcheck.run(projectId));
      ctx.on("workcheck/changed", (projectId) => ctx.ipc.send("workcheck.changed", projectId));
    });
  }
}

const MIGRATIONS = [
  {
    version: 1,
    up: `
CREATE TABLE IF NOT EXISTS plugin_workcheck_state (
  project_id       TEXT PRIMARY KEY,
  config_json      TEXT NOT NULL,
  seq              INTEGER NOT NULL DEFAULT 0,
  seen_json        TEXT NOT NULL DEFAULT '[]',
  blocked_json     TEXT NOT NULL DEFAULT '[]',
  next_at          INTEGER,
  last_check_at    INTEGER,
  last_outcome     TEXT,
  last_detail      TEXT,
  outstanding_json TEXT
);
CREATE TABLE IF NOT EXISTS plugin_workcheck_snoozed (
  project_id TEXT NOT NULL,
  item_id    TEXT NOT NULL,
  version    INTEGER NOT NULL,
  at         INTEGER NOT NULL,
  PRIMARY KEY (project_id, item_id)
);
`
  }
];

/** Like a routine's schedules, this stays on this machine: a project open on two computers must not message twice. */
const TABLES = {
  plugin_workcheck_state: { project: "project_id", export: false },
  plugin_workcheck_snoozed: { project: "project_id", export: false }
} as const;
