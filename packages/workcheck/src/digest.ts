import type { Context } from "cordis";
import type { Item } from "@tomradex/domain";
import type {} from "@tomradex/agent";
import type {} from "@tomradex/change-review";
import type {} from "@tomradex/db";
import type {} from "@tomradex/dispatch";
import type {} from "@tomradex/inbox";
import type {} from "@tomradex/items";
import type {} from "@tomradex/oplog";
import type {} from "@tomradex/pr-feedback";
import type {} from "@tomradex/settings";
import type {} from "@tomradex/watchdog";
import { askLineIn } from "@tomradex/code-link";
import { ruleFor } from "@tomradex/night-shift";
import type { WorkcheckConfig } from "./config.js";
import type { State } from "./state.js";
import type {} from "./service.js";

export interface Fact {
  id: string;
  section: "moved" | "created" | "needs-you" | "failed" | "unblocked" | "stale" | "inbox" | "candidate";
  new: boolean;
  itemId?: string;
  key?: string;
  title?: string;
  data: Record<string, unknown>;
}

export interface Candidate {
  itemId: string;
  key: string;
  title: string;
  priority: number;
  labels: string[];
  workType: string;
  body: string | null;
}

export interface Digest {
  project: string;
  asOf: number;
  /** The highest oplog seq seen: what `settle` writes as the watermark. */
  seq: number;
  facts: Fact[];
  candidates: Candidate[];
  /** Ids of the tickets that have an open blocker now. */
  blocked: string[];
}

const MAX_FACTS = 40;
const MAX_CANDIDATES = 15;
const DAY = 86_400_000;

const clip = (text: string | null | undefined, max: number): string => {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

export const hasNews = (digest: Digest): boolean => digest.facts.some((f) => f.new);

/** What changed in a project since the last settled check, with no model: every fact has an id that changes only when what it describes does. */
export function gather(home: Context, projectId: string, state: State, config: WorkcheckConfig, now: number): Digest {
  const items = home.items.listAll(projectId);
  const byId = new Map(items.map((i) => [i.id, i]));
  const closed = (i: Item) => i.status === "done" || i.status === "cancelled";
  const openBlockers = (i: Item) => i.blockedBy.filter((id) => id !== i.id && byId.has(id) && !closed(byId.get(id)!));
  const codeLink = home.get("codeLink");
  const live = codeLink?.sessionsOf(projectId, undefined, { live: true }) ?? [];

  const sections: Omit<Fact, "new">[][] = [];
  const add = (facts: Omit<Fact, "new">[]) => sections.push(facts);
  const about = (item: Item) => ({ itemId: item.id, key: item.key, title: clip(item.title, 120) });

  // moved and created, newest first
  const entries = home.oplog.since(projectId, state.seq).filter((e) => e.entity === "item");
  const seq = entries.reduce((m, e) => Math.max(m, e.seq), state.seq);
  const lastMove = new Map<string, (typeof entries)[number]>();
  for (const e of entries) if (e.op === "update" && e.patch && typeof e.patch.status === "string") lastMove.set(e.entityId, e);
  add(
    [...lastMove.values()]
      .sort((a, b) => b.seq - a.seq)
      .flatMap((e) => {
        const item = byId.get(e.entityId);
        if (!item) return [];
        const to = e.patch!.status as string;
        const from = (e.before as { status?: string } | null)?.status ?? null;
        const merged = to === "done" && codeLink?.summary(projectId, item.id).links.some((l) => l.prState === "merged");
        return [{ id: `moved:${item.id}:${e.seq}`, section: "moved" as const, ...about(item), data: { from, to, by: e.by, at: e.at, ...(merged ? { merged: true } : {}) } }];
      })
  );
  add(
    entries
      .filter((e) => e.op === "create" && e.by.startsWith("ai:"))
      .reverse()
      .flatMap((e) => {
        const item = byId.get(e.entityId);
        return item ? [{ id: `created:${item.id}`, section: "created" as const, ...about(item), data: { by: e.by, at: e.at } }] : [];
      })
  );

  // ponytail: duplicates the source list of apps/desktop/src/attention.ts; if a third consumer appears, move the gathering into a package both read.
  const wait: Omit<Fact, "new">[] = [];
  const itemFact = (itemId: string | null | undefined) => {
    const item = itemId ? byId.get(itemId) : undefined;
    return item ? about(item) : {};
  };
  const pendingThreads = new Set<string>();
  const agent = home.get("agent");
  for (const a of agent?.activities() ?? []) {
    if (a.projectId !== projectId || !a.pending) continue;
    pendingThreads.add(a.threadId);
    const itemId = agent!.store.thread(projectId, a.threadId)?.itemId;
    wait.push({ id: `wait:agent:${a.threadId}`, section: "needs-you", ...itemFact(itemId), data: { text: clip(a.pending.question.text, 200) } });
  }
  for (const s of live) {
    if (!s.ask || (s.threadId && pendingThreads.has(s.threadId))) continue;
    wait.push({ id: `wait:session:${s.id}`, section: "needs-you", ...itemFact(s.itemIds[0]), data: { text: clip(askLineIn(s.ask, home.settings.locale()), 200) } });
  }
  const notice = (source: string, n: { key: string; projectId: string; itemId?: string | null; text: string }) => {
    if (n.projectId === projectId) wait.push({ id: `wait:${source}:${n.key}`, section: "needs-you", ...itemFact(n.itemId), data: { text: clip(n.text, 200) } });
  };
  for (const n of home.get("prFeedback")?.notices() ?? []) notice("pr", n);
  for (const n of home.get("changeReview")?.notices() ?? []) notice("review", n);
  for (const n of home.get("dispatch")?.notices() ?? []) notice("ask", n);
  for (const n of codeLink?.mergeNotices() ?? []) notice("merge", n);
  for (const n of home.get("watchdog")?.notices() ?? []) notice("watchdog", { ...n, key: n.threadId });
  for (const item of items) {
    const sub = item.status === "verifying" ? item.evidence.submissions.at(-1) : undefined;
    if (sub && !item.evidence.reviews.some((r) => r.submissionId === sub.id)) {
      wait.push({ id: `review:${item.id}:${sub.id}`, section: "needs-you", ...about(item), data: { text: clip(sub.report, 200), at: sub.submittedAt } });
    }
  }
  add(wait);

  add(
    live
      .filter((s) => s.state === "error" || s.state === "lost")
      .map((s) => ({ id: `failed:${s.id}:${s.state}`, section: "failed" as const, ...itemFact(s.itemIds[0]), data: { state: s.state, summary: clip(s.summary, 200) } }))
  );

  const blocked = items.filter((i) => !closed(i) && openBlockers(i).length > 0).map((i) => i.id);
  add(
    state.blocked.flatMap((id) => {
      const item = byId.get(id);
      if (!item || closed(item) || openBlockers(item).length > 0) return [];
      return [{ id: `unblocked:${id}`, section: "unblocked" as const, ...about(item), data: { blockers: item.blockedBy.flatMap((b) => byId.get(b)?.key ?? []) } }];
    })
  );

  const cutoff = now - config.staleDays * DAY;
  const lastEvent = new Map<string, number>();
  for (const s of codeLink?.sessionsOf(projectId) ?? []) for (const id of s.itemIds) lastEvent.set(id, Math.max(lastEvent.get(id) ?? 0, s.lastEventAt ?? 0));
  add(
    items
      .filter((i) => (i.status === "doing" || i.status === "verifying") && i.updatedAt < cutoff && (lastEvent.get(i.id) ?? 0) < cutoff)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((i) => ({ id: `stale:${i.id}:${i.updatedAt}`, section: "stale" as const, ...about(i), data: { status: i.status, idleDays: Math.floor((now - i.updatedAt) / DAY) } }))
  );

  const inbox = home.get("inbox");
  const waiting = inbox?.count(projectId) ?? 0;
  if (inbox && waiting > 0) add([{ id: `inbox:${inbox.list(projectId)[0]?.id ?? waiting}`, section: "inbox", data: { count: waiting } }]);

  const candidates: Candidate[] = [];
  if (config.propose) {
    const skip = (home.get("nightShift")?.rules(projectId) ?? []).filter((r) => r.then.skip);
    const busy = new Set(live.flatMap((s) => s.itemIds));
    const hidden = home.workcheck.store.snoozed(projectId);
    const labels = config.labels.map((l) => l.toLowerCase());
    items
      .filter(
        (i) =>
          i.kind === "ticket" &&
          (config.statuses as string[]).includes(i.status) &&
          openBlockers(i).length === 0 &&
          !busy.has(i.id) &&
          i.priority >= config.minPriority &&
          (labels.length === 0 || i.labels.some((l) => labels.includes(l.toLowerCase()))) &&
          !ruleFor(skip, i) &&
          !hidden.has(i.id)
      )
      .sort((a, b) => b.priority - a.priority || a.rank - b.rank)
      .slice(0, MAX_CANDIDATES)
      .forEach((i) => candidates.push({ itemId: i.id, key: i.key, title: clip(i.title, 120), priority: i.priority, labels: i.labels, workType: i.workType, body: clip(i.body, 300) || null }));
    add(candidates.map((c) => ({ id: `candidate:${c.itemId}`, section: "candidate" as const, itemId: c.itemId, key: c.key, title: c.title, data: { priority: c.priority, labels: c.labels, workType: c.workType, body: c.body } })));
  }

  // Round-robin so a busy section cannot push the others out of the cap; each section is already newest first.
  const keep = new Set<Omit<Fact, "new">>();
  for (let r = 0; keep.size < MAX_FACTS && sections.some((s) => r < s.length); r++) {
    for (const s of sections) if (r < s.length && keep.size < MAX_FACTS) keep.add(s[r]!);
  }
  const facts = sections
    .flat()
    .filter((f) => keep.has(f))
    .map((f) => ({ ...f, new: !state.seen.includes(f.id) }));
  const shown = new Set(facts.map((f) => f.id));
  return { project: projectId, asOf: now, seq, facts, candidates: candidates.filter((c) => shown.has(`candidate:${c.itemId}`)), blocked };
}
