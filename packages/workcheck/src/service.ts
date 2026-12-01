import { Context, Service } from "cordis";
import type {} from "@tomradex/db";
import type {} from "@tomradex/items";
import type {} from "@tomradex/oplog";
import type {} from "@tomradex/settings";
import { WorkcheckState } from "./state.js";

declare module "cordis" {
  interface Context {
    workcheck: Workcheck;
  }
}

/** The part of a workcheck that needs no model: its state and the digest. Nothing here runs on its own yet. */
export class Workcheck extends Service {
  static provide = "workcheck";
  static inject = ["db", "items", "oplog", "settings"];

  readonly store: WorkcheckState;

  constructor(ctx: Context) {
    super(ctx, "workcheck");
    this.store = new WorkcheckState(ctx);
  }

  [Service.init]() {
    this.ctx.db.migrate("workcheck", MIGRATIONS, { tables: TABLES });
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
