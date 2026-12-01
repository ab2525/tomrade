import type { Context } from "cordis";
import { nextRun } from "@tomradex/schedules";
import { WorkcheckConfig } from "./config.js";
import type { Candidate, Fact } from "./digest.js";

export type CheckOutcome = "sent" | "nothing-new" | "silent" | "quiet" | "failed" | "dropped" | "pending";

export interface State {
  config: WorkcheckConfig;
  /** Oplog watermark of the last settled check. */
  seq: number;
  /** Fact ids settled at the last check. */
  seen: string[];
  /** Item ids blocked at the last check. */
  blocked: string[];
  nextAt: number | null;
  lastCheckAt: number | null;
  lastOutcome: CheckOutcome | null;
  lastDetail: string | null;
}

interface Row {
  config_json: string;
  seq: number;
  seen_json: string;
  blocked_json: string;
  next_at: number | null;
  last_check_at: number | null;
  last_outcome: CheckOutcome | null;
  last_detail: string | null;
}

/** A batched check waiting for its answer. `user` is kept verbatim: asking again must reproduce the same request hash. */
export interface Outstanding {
  key: string;
  gatheredAt: number;
  user: string;
  seq: number;
  seen: string[];
  blocked: string[];
  /** What the answer is validated against, as gathered. */
  facts: Fact[];
  candidates: Candidate[];
}

export interface Last {
  at: number;
  outcome: CheckOutcome;
  detail: string | null;
}

export class WorkcheckState {
  constructor(private readonly home: Context) {}

  private db(projectId: string) {
    if (!this.home.db.has(projectId)) throw new Error("That project is not open on this machine");
    return this.home.db.for(projectId);
  }

  /** What a project has, or the defaults when it has never been set. */
  state(projectId: string): State {
    const row = this.db(projectId).prepare("SELECT * FROM plugin_workcheck_state WHERE project_id = ?").get(projectId) as Row | undefined;
    if (!row) return { config: WorkcheckConfig.parse({}), seq: 0, seen: [], blocked: [], nextAt: null, lastCheckAt: null, lastOutcome: null, lastDetail: null };
    return {
      config: WorkcheckConfig.parse(JSON.parse(row.config_json)),
      seq: row.seq,
      seen: JSON.parse(row.seen_json) as string[],
      blocked: JSON.parse(row.blocked_json) as string[],
      nextAt: row.next_at,
      lastCheckAt: row.last_check_at,
      lastOutcome: row.last_outcome,
      lastDetail: row.last_detail
    };
  }

  /** Turning it on, or changing `every`, sets the next slot from now (never now itself); turning it off clears it. */
  setConfig(projectId: string, input: unknown, now = Date.now()): WorkcheckConfig {
    const config = WorkcheckConfig.parse(input);
    const before = this.state(projectId);
    const nextAt = !config.enabled ? null : before.config.enabled && before.config.every === config.every ? before.nextAt : nextRun({ kind: "hourly", every: config.every }, now);
    this.db(projectId)
      .prepare("INSERT INTO plugin_workcheck_state (project_id, config_json, next_at) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET config_json = excluded.config_json, next_at = excluded.next_at")
      .run(projectId, JSON.stringify(config), nextAt);
    return config;
  }

  /** Moves the slot on before a check runs, so a slow or failed check is not run again by the next tick. */
  setNextAt(projectId: string, nextAt: number | null): void {
    this.ensure(projectId);
    this.db(projectId).prepare("UPDATE plugin_workcheck_state SET next_at = ? WHERE project_id = ?").run(nextAt, projectId);
  }

  /** A check that is done with these facts: the watermark moves and they count as seen. */
  settle(projectId: string, done: Last & { seq: number; seen: string[]; blocked: string[] }): void {
    this.ensure(projectId);
    this.db(projectId)
      .prepare("UPDATE plugin_workcheck_state SET seq = ?, seen_json = ?, blocked_json = ?, last_check_at = ?, last_outcome = ?, last_detail = ? WHERE project_id = ?")
      .run(done.seq, JSON.stringify(done.seen), JSON.stringify(done.blocked), done.at, done.outcome, done.detail, projectId);
  }

  /** What happened, without settling: the next check gathers again from the same watermark. */
  record(projectId: string, last: Last): void {
    this.ensure(projectId);
    this.db(projectId)
      .prepare("UPDATE plugin_workcheck_state SET last_check_at = ?, last_outcome = ?, last_detail = ? WHERE project_id = ?")
      .run(last.at, last.outcome, last.detail, projectId);
  }

  outstanding(projectId: string): Outstanding | null {
    const row = this.db(projectId).prepare("SELECT outstanding_json FROM plugin_workcheck_state WHERE project_id = ?").get(projectId) as { outstanding_json: string | null } | undefined;
    return row?.outstanding_json ? (JSON.parse(row.outstanding_json) as Outstanding) : null;
  }

  setOutstanding(projectId: string, outstanding: Outstanding | null): void {
    this.ensure(projectId);
    this.db(projectId).prepare("UPDATE plugin_workcheck_state SET outstanding_json = ? WHERE project_id = ?").run(outstanding && JSON.stringify(outstanding), projectId);
  }

  snooze(projectId: string, itemId: string, version: number, at = Date.now()): void {
    this.db(projectId)
      .prepare("INSERT INTO plugin_workcheck_snoozed (project_id, item_id, version, at) VALUES (?, ?, ?, ?) ON CONFLICT(project_id, item_id) DO UPDATE SET version = excluded.version, at = excluded.at")
      .run(projectId, itemId, version, at);
  }

  /** The tickets Not now hides, at the version it was pressed on; a row whose ticket has moved on is deleted. */
  snoozed(projectId: string): Set<string> {
    const db = this.db(projectId);
    const rows = db.prepare("SELECT item_id, version FROM plugin_workcheck_snoozed WHERE project_id = ?").all(projectId) as { item_id: string; version: number }[];
    const hidden = new Set<string>();
    for (const r of rows) {
      const item = this.home.items.get(projectId, r.item_id);
      if (item && item.version <= r.version) hidden.add(r.item_id);
      else db.prepare("DELETE FROM plugin_workcheck_snoozed WHERE project_id = ? AND item_id = ?").run(projectId, r.item_id);
    }
    return hidden;
  }

  private ensure(projectId: string): void {
    this.db(projectId).prepare("INSERT OR IGNORE INTO plugin_workcheck_state (project_id, config_json) VALUES (?, ?)").run(projectId, JSON.stringify(WorkcheckConfig.parse({})));
  }
}
