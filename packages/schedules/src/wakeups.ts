import { randomUUID } from "node:crypto";
import type { Context } from "cordis";
import { z } from "zod";
import { ITEM_STATUSES, type ItemStatus, type LanguageTag } from "@tomradex/domain";
import { untilLabel } from "@tomradex/agent";
import { errorMessage } from "@tomradex/contracts";
import { defineTool, requireProjectId, type ToolInvocation } from "@tomradex/tools";
import { nextRun } from "./cadence.js";
import { SCHEDULE_WORDS } from "./words.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const GRACE = 24 * HOUR;
const HORIZON = 72 * HOUR;
const KEEP_FINISHED = 7 * 24 * HOUR;
const MAX_PER_THREAD = 3;
const MAX_PER_PROJECT = 20;
const MAX_SINCE_PERSON = 5;

export type WakeupTrigger = { kind: "time"; dueAt: number } | { kind: "status"; itemId: string; key: string; status: ItemStatus };
export type WakeupState = "pending" | "fired" | "expired" | "cancelled" | "failed";

export interface Wakeup {
  id: string;
  projectId: string;
  threadId: string;
  trigger: WakeupTrigger;
  note: string;
  state: WakeupState;
  dueAt: number | null;
  expiresAt: number;
  createdAt: number;
  firedRunId: string | null;
  endedAt: number | null;
  outcome: string | null;
}

interface Row {
  id: string;
  project_id: string;
  thread_id: string;
  trigger_json: string;
  note: string;
  due_at: number | null;
  expires_at: number;
  created_run_id: string | null;
  created_at: number;
  state: WakeupState;
  fired_run_id: string | null;
  ended_at: number | null;
  outcome: string | null;
}

const view = (r: Row): Wakeup => ({
  id: r.id,
  projectId: r.project_id,
  threadId: r.thread_id,
  trigger: JSON.parse(r.trigger_json) as WakeupTrigger,
  note: r.note,
  state: r.state,
  dueAt: r.due_at,
  expiresAt: r.expires_at,
  createdAt: r.created_at,
  firedRunId: r.fired_run_id,
  endedAt: r.ended_at,
  outcome: r.outcome
});

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;

export const WakeupWhen = z.union([
  z.strictObject({ afterMinutes: z.number().int().min(1).max(4320) }),
  z.strictObject({ at: z.string().min(1) }),
  z.strictObject({ onItemStatus: z.strictObject({ key: z.string().min(1), status: z.enum(ITEM_STATUSES as [ItemStatus, ...ItemStatus[]]) }) })
]);

const STATUS_WORD = { backlog: "statusBacklog", todo: "statusTodo", doing: "statusDoing", verifying: "statusVerifying", done: "statusDone", cancelled: "statusCancelled" } as const;
const STATE_WORD = { expired: "wakeupStateExpired", cancelled: "wakeupStateCancelled", failed: "wakeupStateFailed" } as const;
const statusName = (s: ItemStatus, locale: LanguageTag) => SCHEDULE_WORDS(locale)(STATUS_WORD[s]);

/** The one place a trigger kind is described and evaluated. */
function describe(t: WakeupTrigger, locale: LanguageTag, now: number): string {
  switch (t.kind) {
    case "time": return SCHEDULE_WORDS(locale)("wakeupAt", { time: untilLabel(t.dueAt, locale, now) });
    case "status": return SCHEDULE_WORDS(locale)("wakeupOnStatus", { key: t.key, status: statusName(t.status, locale) });
  }
}

/** Why it fired, in words that do not depend on when the tick ran: a re-send after a crash must be the same input. */
function evaluate(t: WakeupTrigger, locale: LanguageTag, now: number, item: () => { status: ItemStatus } | null, since: () => string[]): string | null {
  const w = SCHEDULE_WORDS(locale);
  switch (t.kind) {
    case "status": {
      const it = item();
      if (!it) return w("wakeupReasonDeleted", { key: t.key });
      // history, not the current status: it may have passed through the target and moved on
      const seen = since();
      if (it.status === t.status || seen.includes(t.status)) return w("wakeupReasonStatus", { key: t.key, status: statusName(t.status, locale) });
      const ended = [...seen].reverse().find((s) => s === "done" || s === "cancelled") as ItemStatus | undefined;
      if (ended || it.status === "done" || it.status === "cancelled") return w("wakeupReasonEnded", { key: t.key, status: statusName(ended ?? it.status, locale), target: statusName(t.status, locale) });
      return null;
    }
    case "time": return t.dueAt <= now ? SCHEDULE_WORDS(locale)("wakeupReasonTime", { time: untilLabel(t.dueAt, locale, t.dueAt) }) : null;
  }
}

/**
 * One-shot wake-ups: an agent asks for one more turn in its own conversation
 * later. Rows live on this machine, whose clock and tick fire them.
 */
export class Wakeups {
  constructor(
    private readonly ctx: Context,
    private readonly locale: () => LanguageTag,
    private readonly changed: (projectId: string) => void
  ) {}

  private db(projectId: string) {
    return this.ctx.db.for(projectId);
  }

  private resolveTime(at: string, now: number): number {
    let due: number;
    if (CLOCK.test(at)) due = nextRun({ kind: "daily", at }, now);
    else if (OFFSET.test(at) && /^\d{4}-\d{2}-\d{2}T/.test(at)) due = Date.parse(at);
    else throw new Error(`"at" must be a local HH:MM or an ISO 8601 datetime with an offset, like 2026-12-01T09:00:00+01:00`);
    if (Number.isNaN(due)) throw new Error(`"${at}" is not a valid time`);
    return due;
  }

  schedule(projectId: string, threadId: string, runId: string | null, when: z.output<typeof WakeupWhen>, note: string, now = Date.now(), expiresAfterMinutes?: number): Wakeup {
    const onStatus = "onItemStatus" in when ? when.onItemStatus : null;
    if (expiresAfterMinutes !== undefined && !onStatus) throw new Error("expiresAfterMinutes only goes with onItemStatus");
    let trigger: WakeupTrigger;
    let dueAt: number | null = null;
    let expiresAt: number;
    if (onStatus) {
      const item = this.ctx.items.getByKey(projectId, onStatus.key);
      if (!item) throw new Error(`No ticket ${onStatus.key}`);
      if (item.status === onStatus.status) throw new Error(SCHEDULE_WORDS(this.locale())("wakeupAlready", { key: item.key, status: statusName(item.status, this.locale()) }));
      trigger = { kind: "status", itemId: item.id, key: item.key, status: onStatus.status };
      expiresAt = now + (expiresAfterMinutes ?? 1440) * MINUTE;
    } else {
      dueAt = "afterMinutes" in when ? now + when.afterMinutes * MINUTE : this.resolveTime((when as { at: string }).at, now);
      if (dueAt < now + MINUTE) throw new Error("A wake-up must be at least 1 minute ahead");
      if (dueAt > now + HORIZON) throw new Error("A wake-up can be at most 72 hours ahead");
      trigger = { kind: "time", dueAt };
      expiresAt = dueAt + GRACE;
    }
    const db = this.db(projectId);
    const pending = db.prepare("SELECT id FROM plugin_schedules_wakeups WHERE thread_id = ? AND state = 'pending' ORDER BY created_at").all(threadId) as { id: string }[];
    if (pending.length >= MAX_PER_THREAD) throw new Error(`This conversation already has ${MAX_PER_THREAD} pending wake-ups (${pending.map((p) => p.id).join(", ")}). Cancel one with cancel_wakeup first.`);
    const inProject = db.prepare("SELECT COUNT(*) AS n FROM plugin_schedules_wakeups WHERE project_id = ? AND state = 'pending'").get(projectId) as { n: number };
    if (inProject.n >= MAX_PER_PROJECT) throw new Error(`This project already has ${MAX_PER_PROJECT} pending wake-ups; wait for some to come or ask the person to cancel some.`);
    // Counted from the person's composer sends only (source kind "person"); a thread they never wrote in counts from the start.
    const since = this.ctx.agent.lastPersonInputAt(projectId, threadId) ?? 0;
    const turns = db.prepare("SELECT COUNT(*) AS n FROM plugin_schedules_wakeups WHERE thread_id = ? AND (state = 'pending' OR (state = 'fired' AND ended_at > ?))").get(threadId, since) as { n: number };
    if (turns.n >= MAX_SINCE_PERSON) throw new Error(`This conversation already had ${MAX_SINCE_PERSON} wake-up turns since the person last wrote. Do not schedule another: ask the person how to go on.`);
    const id = randomUUID();
    db.prepare(
      "INSERT INTO plugin_schedules_wakeups (id, project_id, thread_id, trigger_json, note, due_at, expires_at, depth, created_run_id, created_at, state) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'pending')"
    ).run(id, projectId, threadId, JSON.stringify(trigger), note, dueAt, expiresAt, runId, now);
    this.changed(projectId);
    return this.get(projectId, id)!;
  }

  get(projectId: string, id: string): Wakeup | null {
    const row = this.db(projectId).prepare("SELECT * FROM plugin_schedules_wakeups WHERE id = ? AND project_id = ?").get(id, projectId) as Row | undefined;
    return row ? view(row) : null;
  }

  /** Pending first, then the last few finished. */
  list(projectId: string, threadId: string): Wakeup[] {
    const db = this.db(projectId);
    const pending = db.prepare("SELECT * FROM plugin_schedules_wakeups WHERE thread_id = ? AND state = 'pending' ORDER BY created_at").all(threadId) as Row[];
    const done = db.prepare("SELECT * FROM plugin_schedules_wakeups WHERE thread_id = ? AND state != 'pending' ORDER BY ended_at DESC LIMIT 5").all(threadId) as Row[];
    return [...pending, ...done].map(view);
  }

  hasPending(projectId: string, threadId: string): boolean {
    if (!this.ctx.db.has(projectId)) return false;
    return !!this.db(projectId).prepare("SELECT 1 FROM plugin_schedules_wakeups WHERE thread_id = ? AND state = 'pending' LIMIT 1").get(threadId);
  }

  hasPendingStatus(projectId: string): boolean {
    if (!this.ctx.db.has(projectId)) return false;
    return !!this.db(projectId).prepare("SELECT 1 FROM plugin_schedules_wakeups WHERE state = 'pending' AND trigger_json LIKE '%\"kind\":\"status\"%' LIMIT 1").get();
  }

  /** The card the conversation shows for a wake-up; one id, so every state change updates the same card. */
  card(w: Wakeup, now = Date.now()) {
    const locale = this.locale();
    return {
      id: `wakeup:${w.id}`,
      schema: "wakeup",
      title: SCHEDULE_WORDS(locale)("wakeupTitle"),
      data: { id: w.id, trigger: describe(w.trigger, locale, now), note: w.note, state: w.state, dueAt: w.dueAt, expiresAt: w.expiresAt, outcome: w.outcome }
    };
  }

  /** `threadId` null: the person cancelling from the card, who needs no thread to prove it is theirs. */
  cancel(projectId: string, threadId: string | null, id: string, now = Date.now()): void {
    const t = SCHEDULE_WORDS(this.locale());
    const w = this.get(projectId, id);
    if (!w || (threadId !== null && w.threadId !== threadId)) throw new Error(t("wakeupNoSuch"));
    if (w.state === "fired") throw new Error(t("wakeupAlreadyFired"));
    if (w.state !== "pending") throw new Error(t("wakeupAlreadyFinished", { state: t(STATE_WORD[w.state]) }));
    this.finish(projectId, id, "cancelled", t("wakeupCancelled"), now);
  }

  removeThread(projectId: string, threadId: string): void {
    if (!this.ctx.db.has(projectId)) return;
    this.db(projectId).prepare("DELETE FROM plugin_schedules_wakeups WHERE thread_id = ?").run(threadId);
    this.changed(projectId);
  }

  private finish(projectId: string, id: string, state: WakeupState, outcome: string, now: number, firedRunId: string | null = null): void {
    this.db(projectId).prepare("UPDATE plugin_schedules_wakeups SET state = ?, outcome = ?, ended_at = ?, fired_run_id = ? WHERE id = ?").run(state, outcome, now, firedRunId, id);
    const w = this.get(projectId, id);
    if (w) {
      try { this.ctx.agent.postCard(projectId, w.threadId, this.card(w, now), "ai:automation"); } catch { /* the thread is gone */ }
    }
    this.changed(projectId);
  }

  /** Fires what is due and gives up on what ran out, in every open project. Reads current state, so a missed event costs only time. */
  tick(now = Date.now()): void {
    const locale = this.locale();
    const w = SCHEDULE_WORDS(locale);
    for (const projectId of this.ctx.db.openIds()) {
      const db = this.db(projectId);
      db.prepare("DELETE FROM plugin_schedules_wakeups WHERE state != 'pending' AND ended_at < ?").run(now - KEEP_FINISHED);
      const rows = db.prepare("SELECT * FROM plugin_schedules_wakeups WHERE project_id = ? AND state = 'pending' ORDER BY created_at").all(projectId) as Row[];
      if (!rows.length) continue;
      const busy = new Set(this.ctx.agent.activeRuns().map((a) => a.thread.id));
      const fired = new Set<string>();
      for (const row of rows) {
        const wake = view(row);
        if (!this.ctx.agent.store.thread(projectId, wake.threadId)) {
          db.prepare("DELETE FROM plugin_schedules_wakeups WHERE id = ?").run(wake.id);
          continue;
        }
        const reason = evaluate(wake.trigger, locale, now, () => (wake.trigger.kind === "status" ? this.ctx.items.get(projectId, wake.trigger.itemId) : null), () => (wake.trigger.kind === "status" ? this.ctx.oplog.statusesSince(projectId, wake.trigger.itemId, wake.createdAt) : []));
        if (reason === null) {
          if (now >= wake.expiresAt) this.finish(projectId, wake.id, "expired", w("wakeupExpired", { trigger: describe(wake.trigger, locale, now), time: untilLabel(wake.expiresAt, locale, now) }), now);
          continue;
        }
        if (busy.has(wake.threadId) || fired.has(wake.threadId)) continue;
        // a time wake-up that came due while Tomrade was closed fires only within its grace
        if (now >= wake.expiresAt) {
          this.finish(projectId, wake.id, "expired", w("wakeupExpired", { trigger: describe(wake.trigger, locale, now), time: untilLabel(wake.expiresAt, locale, now) }), now);
          continue;
        }
        fired.add(wake.threadId);
        try {
          const text = w("wakeupTurn", { reason, note: wake.note });
          const { runId } = this.ctx.agent.send(projectId, wake.threadId, { kind: "text", text }, { requestId: `wakeup:${wake.id}`, source: { kind: "wakeup", wakeupId: wake.id } });
          this.finish(projectId, wake.id, "fired", w("wakeupFired", { time: untilLabel(now, locale, now), reason }), now, runId);
        } catch (err) {
          this.finish(projectId, wake.id, "failed", w("wakeupFailed", { error: errorMessage(err) }), now);
        }
      }
    }
  }

  registerTools(ctx: Context): void {
    ctx.tools.kit("wakeups", "come back to this conversation later: at a time, or when a ticket reaches a status");
    const json = (x: Wakeup) => ({ id: x.id, trigger: describe(x.trigger, this.locale(), Date.now()), note: x.note, state: x.state, dueAt: x.dueAt, expiresAt: x.expiresAt, createdAt: x.createdAt, endedAt: x.endedAt, outcome: x.outcome });
    const own = (tool: string, inv: ToolInvocation) => {
      if (!inv.run) throw new Error("only a conversation in Tomrade can schedule a wake-up");
      return { projectId: requireProjectId(tool, undefined, inv), run: inv.run };
    };
    ctx.tools.register(
      defineTool({
        name: "schedule_wakeup",
        kit: "wakeups",
        title: "Schedule a wake-up",
        mcp: "run",
        description:
          "Ask Tomrade to give this same conversation one more turn later, once, at a time: `{ afterMinutes }` (1-4320) or `{ at }` (a local HH:MM, its next occurrence, or an ISO 8601 datetime with an offset; 1 minute to 72 hours ahead). Or wait for a ticket: `{ onItemStatus: { key, status } }` wakes you when it reaches that status, even if it moved on between checks (Done covers \"merged\"); if it ends in Done or Cancelled without reaching it, you are woken anyway with that reason. `expiresAfterMinutes` (5-4320, only with `onItemStatus`; default 1440) is how long to wait before giving up quietly. `note` says what you will do when woken. At most 3 pending per conversation, and at most 5 wake-up turns in a conversation since the person last wrote: past that, ask the person instead. Tell the person when it will come.",
        input: z.object({ when: WakeupWhen, note: z.string().min(1).max(300), expiresAfterMinutes: z.number().int().min(5).max(4320).optional() }),
        execute: ({ when, note, expiresAfterMinutes }, inv) => {
          const { projectId, run } = own("schedule_wakeup", inv);
          const wake = this.schedule(projectId, run.threadId, run.id, when, note, Date.now(), expiresAfterMinutes);
          const w = SCHEDULE_WORDS(this.locale());
          // in the run's own turn, so the block sits where the agent said it; no active run (a bare call) still posts it
          try { this.ctx.agent.setCard(run.id, this.card(wake)); } catch { this.ctx.agent.postCard(projectId, run.threadId, this.card(wake), "ai:automation"); }
          return {
            id: wake.id,
            trigger: describe(wake.trigger, this.locale(), Date.now()),
            dueAt: wake.dueAt,
            expiresAt: wake.expiresAt,
            pendingInThisConversation: this.list(projectId, run.threadId).filter((x) => x.state === "pending").length,
            note: `Tell the person when this wake-up will come. ${w("wakeupOpenOnly")}`
          };
        }
      })
    );
    ctx.tools.register(
      defineTool({
        name: "list_wakeups",
        kit: "wakeups",
        title: "List wake-ups",
        mcp: "run",
        readOnly: true,
        description: "This conversation's wake-ups: the pending ones, then the last 5 finished.",
        input: z.object({}),
        execute: (_args, inv) => {
          const { projectId, run } = own("list_wakeups", inv);
          return this.list(projectId, run.threadId).map(json);
        }
      })
    );
    ctx.tools.register(
      defineTool({
        name: "cancel_wakeup",
        kit: "wakeups",
        title: "Cancel a wake-up",
        mcp: "run",
        description: "Cancel one of this conversation's pending wake-ups by id.",
        input: z.object({ id: z.string().min(1) }),
        execute: ({ id }, inv) => {
          const { projectId, run } = own("cancel_wakeup", inv);
          this.cancel(projectId, run.threadId, id);
          return { cancelled: true };
        }
      })
    );
  }
}
