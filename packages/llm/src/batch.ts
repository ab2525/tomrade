import { createHash } from "node:crypto";
import { errorMessage } from "@tomradex/contracts";
import type { ProjectDb } from "@tomradex/db";
import { LlmError } from "./errors.js";
import type { ChatCapabilities, ChatEvent, ChatModel, ChatRequest } from "./model.js";
import type { BatchApi, BatchOutcome } from "./provider.js";
import type { WorkerCallLog } from "./worker-usage.js";

/** Requests asked within this long of each other, on one profile, go in one batch. */
export const BATCH_GATHER_MS = 2_000;
/** How often open batches are asked whether they ended. */
export const BATCH_POLL_MS = 60_000;
const BATCH_MAX = 1_000;
/** The API expires a batch after 24 hours; an hour more covers polling and clocks. */
const ANSWER_WITHIN_MS = 25 * 3_600_000;
const KEEP_MS = 7 * 86_400_000;
const DAY_MS = 86_400_000;

const TABLE = "plugin_llm_batches";

// Machine-local, like the worker calls. `collected_at` tells a landed answer someone took from one nobody has yet.
export const BATCHES_MIGRATION = {
  version: 5,
  up: `CREATE TABLE ${TABLE} (key TEXT PRIMARY KEY, custom_id TEXT NOT NULL, request_hash TEXT NOT NULL, profile_id TEXT NOT NULL, source TEXT NOT NULL, title TEXT NOT NULL, purpose TEXT, batch_id TEXT, status TEXT NOT NULL, result_json TEXT, created_at INTEGER NOT NULL, landed_at INTEGER, collected_at INTEGER);
       CREATE INDEX ${TABLE}_status ON ${TABLE} (status)`
};
/** The request as it was queued, so a landed answer is collected, repaired and fallen back on whatever the caller asks next. */
export const BATCHES_REQUEST_MIGRATION = { version: 6, up: `ALTER TABLE ${TABLE} ADD COLUMN request_json TEXT` };
export const BATCHES_TABLES = { [TABLE]: { export: false as const } };

/** What a batch row keeps of its request. */
export type BatchRequest = Pick<ChatRequest, "system" | "systemTail" | "messages" | "maxTokens">;

/** A batched request's answer landed with nobody in this process waiting: ask again with the same key to collect it. */
export interface BatchLanded {
  key: string;
  purpose: string | null;
  outcome: BatchOutcome;
}

/** The batch did not answer this request; the row is gone, so asking again sends it anew. `request` is what was queued. */
export class BatchFailed extends LlmError {
  constructor(message: string, readonly outcome: Exclude<BatchOutcome, "succeeded">, readonly request?: BatchRequest) {
    super(message);
    this.name = "BatchFailed";
  }
}

interface Row {
  key: string;
  custom_id: string;
  request_hash: string;
  profile_id: string;
  source: string;
  title: string;
  purpose: string | null;
  batch_id: string | null;
  status: "gathering" | "submitted" | BatchOutcome;
  result_json: string | null;
  request_json: string | null;
  created_at: number;
  landed_at: number | null;
}

interface Entry {
  key: string;
  customId: string;
  request: ChatRequest;
}

export interface BatchStoreDeps {
  calls: WorkerCallLog;
  /** The profile's batch API as it is configured now; undefined when the profile is gone. */
  apiOf(profileId: string): BatchApi | undefined;
  emit(landed: BatchLanded): void;
  warn(message: string): void;
}

/** The hub table of batched requests, with the gatherer that sends them and the poller that collects them. */
export class BatchStore {
  private waiters = new Map<string, Set<(row: Row) => void>>();
  private gatherers = new Map<string, { api: BatchApi; entries: Entry[]; timer: ReturnType<typeof setTimeout> }>();
  /** Keys this process is gathering or submitting; any other `gathering` row was left by an app that closed. */
  private mine = new Set<string>();
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private cleanTimer: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  constructor(private readonly db: ProjectDb, private readonly deps: BatchStoreDeps) {}

  row(key: string): Row | undefined {
    return this.db.prepare(`SELECT * FROM ${TABLE} WHERE key = ?`).get(key) as Row | undefined;
  }

  /** Adds a request to its profile's next batch. */
  add(profileId: string, api: BatchApi, request: ChatRequest & { batch: NonNullable<ChatRequest["batch"]> }, hash: string): void {
    const { key, purpose, source, title } = request.batch;
    const { system, systemTail, messages, maxTokens } = request;
    const customId = createHash("sha256").update(key).digest("base64url");
    this.db
      .prepare(`INSERT INTO ${TABLE} (key, custom_id, request_hash, profile_id, source, title, purpose, status, request_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'gathering', ?, ?)`)
      .run(key, customId, hash, profileId, source, title, purpose, JSON.stringify({ system, systemTail, messages, maxTokens } satisfies BatchRequest), Date.now());
    this.mine.add(key);
    // the same key asked again with another prompt, or on another profile, replaces its entry
    for (const g of this.gatherers.values()) g.entries = g.entries.filter((e) => e.key !== key);
    let gatherer = this.gatherers.get(profileId);
    if (!gatherer) {
      gatherer = { api, entries: [], timer: setTimeout(() => void this.submit(profileId), BATCH_GATHER_MS) };
      this.gatherers.set(profileId, gatherer);
    }
    gatherer.entries.push({ key, customId, request });
    if (gatherer.entries.length >= BATCH_MAX) void this.submit(profileId);
  }

  /** The request `key` was queued with; undefined for a row from before it was kept. */
  request(key: string): BatchRequest | undefined {
    return requestOf(this.row(key));
  }

  delete(key: string): void {
    this.db.prepare(`DELETE FROM ${TABLE} WHERE key = ?`).run(key);
  }

  /** A landed row's events, marked collected; a failed one is deleted and thrown. */
  take(row: Row): ChatEvent[] {
    if (row.status === "succeeded") {
      this.db.prepare(`UPDATE ${TABLE} SET collected_at = ? WHERE key = ?`).run(Date.now(), row.key);
      return JSON.parse(row.result_json ?? "[]") as ChatEvent[];
    }
    if (row.status === "gathering" || row.status === "submitted") throw new LlmError(`The batch request ${row.key} has not landed`);
    this.delete(row.key);
    throw new BatchFailed(`The batch request ${row.status === "errored" ? "failed" : `was ${row.status}`}: ${row.result_json ?? row.status}`, row.status, requestOf(row));
  }

  /** The row once it lands. Rejects on abort (the row stays) or after `ms`. */
  wait(key: string, signal: AbortSignal | undefined, ms: number): Promise<Row> {
    return new Promise((resolve, reject) => {
      const set = this.waiters.get(key) ?? new Set();
      this.waiters.set(key, set);
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        set.delete(landed);
        if (!set.size && this.waiters.get(key) === set) this.waiters.delete(key);
      };
      const landed = (row: Row) => {
        done();
        resolve(row);
      };
      const stop = () => {
        done();
        reject(signal?.reason ?? new LlmError("The batch request was cancelled"));
      };
      const timer = setTimeout(() => {
        done();
        reject(new LlmError(`The batch did not answer within ${ms / 3_600_000} hours`));
      }, ms);
      timer.unref?.();
      if (signal?.aborted) return stop();
      set.add(landed);
      signal?.addEventListener("abort", stop, { once: true });
    });
  }

  /** After the app started: what a closed app left behind is settled and told, open batches are polled again. */
  start(): void {
    this.clean();
    const untold = this.db.prepare(`SELECT key, purpose, status FROM ${TABLE} WHERE landed_at IS NOT NULL AND collected_at IS NULL`).all() as Pick<Row, "key" | "purpose" | "status">[];
    for (const row of untold) this.deps.emit({ key: row.key, purpose: row.purpose, outcome: row.status as BatchOutcome });
    for (const row of this.db.prepare(`SELECT * FROM ${TABLE} WHERE status = 'gathering'`).all() as Row[]) {
      if (!this.mine.has(row.key)) this.land(row, "canceled", "The app closed before the request was sent");
    }
    this.expire();
    this.schedulePoll();
    this.cleanTimer = setInterval(() => this.clean(), DAY_MS);
    this.cleanTimer.unref?.();
  }

  dispose(): void {
    this.closed = true;
    clearTimeout(this.pollTimer);
    clearInterval(this.cleanTimer);
    for (const gatherer of this.gatherers.values()) clearTimeout(gatherer.timer);
    this.gatherers.clear();
  }

  private async submit(profileId: string): Promise<void> {
    const gatherer = this.gatherers.get(profileId);
    if (!gatherer) return;
    this.gatherers.delete(profileId);
    clearTimeout(gatherer.timer);
    const { entries } = gatherer;
    if (!entries.length) return;
    try {
      const batchId = await gatherer.api.submit(entries.map(({ customId, request }) => ({ customId, request })));
      if (this.closed) return;
      const mark = this.db.prepare(`UPDATE ${TABLE} SET status = 'submitted', batch_id = ? WHERE key = ? AND status = 'gathering'`);
      this.db.transaction(() => {
        for (const e of entries) mark.run(batchId, e.key);
      });
      this.schedulePoll();
    } catch (err) {
      if (this.closed) return;
      for (const e of entries) {
        const row = this.row(e.key);
        if (row?.status === "gathering") this.land(row, "errored", errorMessage(err));
      }
    } finally {
      for (const e of entries) this.mine.delete(e.key);
    }
  }

  private schedulePoll(): void {
    if (this.pollTimer || this.closed) return;
    if (!this.db.prepare(`SELECT 1 FROM ${TABLE} WHERE status = 'submitted' LIMIT 1`).get()) return;
    this.pollTimer = setTimeout(() => {
      void this.poll().finally(() => {
        this.pollTimer = undefined;
        this.schedulePoll();
      });
    }, BATCH_POLL_MS);
    this.pollTimer.unref?.();
  }

  private async poll(): Promise<void> {
    this.expire();
    const open = this.db.prepare(`SELECT DISTINCT batch_id AS batchId, profile_id AS profileId FROM ${TABLE} WHERE status = 'submitted'`).all() as { batchId: string; profileId: string }[];
    for (const { batchId, profileId } of open) {
      // a profile that is gone leaves its rows to expire
      const api = this.deps.apiOf(profileId);
      if (!api || this.closed) continue;
      try {
        if ((await api.status(batchId)) !== "ended") continue;
        const find = this.db.prepare(`SELECT * FROM ${TABLE} WHERE custom_id = ? AND batch_id = ? AND status = 'submitted'`);
        for await (const result of api.results(batchId)) {
          if (this.closed) return;
          const row = find.get(result.customId, batchId) as Row | undefined;
          if (row) this.land(row, result.outcome, result.outcome === "succeeded" ? result.events : (result.error ?? result.outcome));
        }
      } catch (err) {
        this.deps.warn(`batch ${batchId} not collected: ${errorMessage(err)}`);
      }
    }
  }

  private expire(): void {
    const old = this.db.prepare(`SELECT * FROM ${TABLE} WHERE status = 'submitted' AND created_at < ?`).all(Date.now() - ANSWER_WITHIN_MS) as Row[];
    for (const row of old) this.land(row, "expired", "No answer within 25 hours");
  }

  private clean(): void {
    this.db.prepare(`DELETE FROM ${TABLE} WHERE landed_at < ?`).run(Date.now() - KEEP_MS);
  }

  /** Keeps the outcome, counts the call, and hands it to whoever waits, else tells everyone. */
  private land(row: Row, outcome: BatchOutcome, result: ChatEvent[] | string): void {
    const at = Date.now();
    const json = typeof result === "string" ? result : JSON.stringify(result);
    this.db.prepare(`UPDATE ${TABLE} SET status = ?, result_json = ?, landed_at = ? WHERE key = ?`).run(outcome, json, at, row.key);
    const spent = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
    if (typeof result !== "string") {
      for (const event of result) {
        if (event.type !== "usage") continue;
        spent.inputTokens += event.inputTokens ?? 0;
        spent.cacheReadTokens += event.cacheReadTokens ?? 0;
        spent.outputTokens += event.outputTokens ?? 0;
      }
    }
    try {
      this.deps.calls.record({ at, source: row.source, title: row.title, purpose: row.purpose, ...spent, ok: outcome === "succeeded", delivery: "batch", durationMs: at - row.created_at });
    } catch (err) {
      this.deps.warn(`worker usage not recorded: ${errorMessage(err)}`);
    }
    const landed: Row = { ...row, status: outcome, result_json: json, landed_at: at };
    const waiting = [...(this.waiters.get(row.key) ?? [])];
    for (const hand of waiting) hand(landed);
    if (!waiting.length) this.deps.emit({ key: row.key, purpose: row.purpose, outcome });
  }
}

const requestOf = (row: Row | undefined): BatchRequest | undefined => (row?.request_json ? (JSON.parse(row.request_json) as BatchRequest) : undefined);

/**
 * A profile's model answered through its batch API: half price, minutes to a
 * day later. Each request names a key; asking again with the same key waits on,
 * or collects, the one answer whatever the prompt is now: only one not yet sent
 * is replaced by a changed prompt. A fresh answer needs a new key.
 */
export class BatchedModel implements ChatModel {
  readonly capabilities: ChatCapabilities = { streaming: false, tools: true, json: false, answerWithinMs: ANSWER_WITHIN_MS };

  /** `model` is the profile's model, so a request not yet sent goes to the one switched to. */
  constructor(
    private readonly api: BatchApi,
    private readonly profileId: string,
    private readonly store: BatchStore,
    private readonly model = ""
  ) {}

  async *chat(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatEvent> {
    const batch = request.batch;
    if (!batch) throw new LlmError("A batched request needs a key");
    if (request.webSearch) throw new LlmError("Web search cannot run in a batch");
    const { system, systemTail, messages, maxTokens } = request;
    const hash = createHash("sha256").update(JSON.stringify({ model: this.model, system, systemTail, messages, maxTokens })).digest("hex");
    let row = this.store.row(batch.key);
    if (row?.status === "gathering" && row.request_hash !== hash) {
      this.store.delete(batch.key);
      row = undefined;
    }
    if (!row) this.store.add(this.profileId, this.api, { ...request, batch }, hash);
    const landed = row && row.status !== "gathering" && row.status !== "submitted" ? row : await this.store.wait(batch.key, signal, ANSWER_WITHIN_MS);
    yield* this.store.take(landed);
  }
}
