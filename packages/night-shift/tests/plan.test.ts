import { describe, expect, it } from "vitest";
import type { Item } from "@tomradex/domain";
import { PlanReply, planSystem, planUser, readPlan } from "@tomradex/night-shift";

const item = (key: string, over: Partial<Item> = {}): Item =>
  ({ id: key, key, title: `Do ${key}`, body: null, kind: "ticket", workType: "coding", status: "todo", priority: 2, rank: 0, labels: [], blocks: [], blockedBy: [], ...over }) as Item;
const reply = (over: Partial<PlanReply>): PlanReply => ({ summary: "", suggested: [], excluded: [], dependencies: [], concurrency: null, concurrencyWhy: "", ...over });

describe("a plan with no model", () => {
  it("takes To Do's coding work, and leaves general work out as nothing judged it", () => {
    const plan = readPlan([item("A"), item("B", { status: "backlog" }), item("C", { workType: "general" })], null, "not judged");
    expect(plan.analyzed).toBe(false);
    expect(plan.nodes).toEqual([
      { itemId: "A", key: "A", suggested: true, why: null },
      { itemId: "B", key: "B", suggested: false, why: null },
      { itemId: "C", key: "C", suggested: false, why: "not judged" }
    ]);
    expect(plan.proposed).toEqual([]);
  });

  it("offers neither epics nor work under way", () => {
    const plan = readPlan([item("E", { kind: "epic" }), item("D", { status: "doing" }), item("V", { status: "verifying" })], null, "");
    expect(plan.nodes).toEqual([]);
  });
});

describe("a model's plan", () => {
  it("carries how many it would run at once, and drops a number outside the range", () => {
    const plan = readPlan([item("A")], reply({ concurrency: 3, concurrencyWhy: " Far apart. " }), "");
    expect(plan).toMatchObject({ concurrency: 3, concurrencyWhy: "Far apart." });
    const parsed = PlanReply.parse({ summary: "", suggested: [], excluded: [], dependencies: [], concurrency: 40 });
    expect(readPlan([item("A")], parsed, "")).toMatchObject({ concurrency: null, concurrencyWhy: null });
  });

  it("can suggest Backlog work and leave To Do work out, with its reason", () => {
    const plan = readPlan([item("A"), item("B", { status: "backlog" })], reply({ summary: " Ship it. ", suggested: ["B"], excluded: [{ key: "A", why: "needs a decision" }] }), "");
    expect(plan.summary).toBe("Ship it.");
    expect(plan.nodes.map((n) => [n.key, n.suggested, n.why])).toEqual([["A", false, "needs a decision"], ["B", true, null]]);
  });

  it("cannot name a ticket that is not there", () => {
    const plan = readPlan([item("A")], reply({ suggested: ["A", "NOPE"] }), "");
    expect(plan.nodes.map((n) => [n.key, n.suggested])).toEqual([["A", true]]);
  });

  it("puts general work an agent can finish on the run, and leaves out what a person must do, with its reason", () => {
    const items = [item("DOCS", { workType: "general" }), item("LEASE", { workType: "general" }), item("LATER", { workType: "general" })];
    const plan = readPlan(items, reply({ suggested: ["DOCS"], excluded: [{ key: "LEASE", why: "It needs your signature" }] }), "not judged");
    expect(plan.nodes).toEqual([
      { itemId: "DOCS", key: "DOCS", suggested: true, why: null },
      { itemId: "LEASE", key: "LEASE", suggested: false, why: "It needs your signature" },
      // looked at and simply not picked: the model judged it, so the fixed sentence does not apply
      { itemId: "LATER", key: "LATER", suggested: false, why: null }
    ]);
  });

  it("general work both suggested and excluded stays out", () => {
    const plan = readPlan([item("G", { workType: "general" })], reply({ suggested: ["G"], excluded: [{ key: "G", why: "needs an account" }] }), "not judged");
    expect(plan.nodes[0]).toMatchObject({ suggested: false, why: "needs an account" });
  });

  it("a ticket both suggested and excluded stays out", () => {
    const plan = readPlan([item("A")], reply({ suggested: ["A"], excluded: [{ key: "A", why: "too vague" }] }), "");
    expect(plan.nodes[0]).toMatchObject({ suggested: false, why: "too vague" });
  });

  it("offers a new dependency with both ends named", () => {
    const plan = readPlan([item("A"), item("B")], reply({ dependencies: [{ before: "A", after: "B", why: "B builds on A" }] }), "");
    expect(plan.proposed).toEqual([{ from: "A", to: "B", fromKey: "A", toKey: "B", why: "B builds on A" }]);
  });

  it("does not offer a dependency that repeats one, even along a chain", () => {
    const items = [item("A", { blocks: ["B"] }), item("B", { blocks: ["C"], blockedBy: ["A"] }), item("C", { blockedBy: ["B"] })];
    const plan = readPlan(items, reply({ dependencies: [{ before: "A", after: "B", why: "" }, { before: "A", after: "C", why: "" }] }), "");
    expect(plan.proposed).toEqual([]);
  });

  it("does not offer a loop: against the record, against itself, or onto one ticket", () => {
    const items = [item("A", { blocks: ["B"] }), item("B", { blockedBy: ["A"] }), item("C")];
    const plan = readPlan(items, reply({ dependencies: [{ before: "B", after: "A", why: "" }, { before: "C", after: "C", why: "" }, { before: "B", after: "C", why: "first" }, { before: "C", after: "A", why: "closes it" }] }), "");
    expect(plan.proposed.map((e) => [e.fromKey, e.toKey])).toEqual([["B", "C"]]);
  });

  it("a mangled reply costs only the part that was mangled", () => {
    const parsed = PlanReply.parse({ summary: 3, suggested: ["A"], excluded: "none", dependencies: [{ before: 1 }] });
    expect(parsed).toEqual({ summary: "", suggested: ["A"], excluded: [], dependencies: [], concurrency: null, concurrencyWhy: "", devices: [] });
  });
});

describe("what the planner is told", () => {
  it("to tell general work a person must do from work a person only has to accept", () => {
    const system = planSystem("English");
    expect(system).toContain("work a person must do, and work an agent can do that a person only has to accept");
    expect(system).toContain("no account, money, signature, decision or action outside the project");
    expect(system).not.toContain("Each ticket gets its own agent and pull request");
  });

  it("which tickets are general", () => {
    expect(planUser([item("G", { workType: "general" })], null)).toContain("- G (todo; general; priority 2)");
  });
});

describe("what the planner is shown", () => {
  it("lists open work, known dependencies and what is taken, To Do first", () => {
    const text = planUser([item("B", { status: "backlog", priority: 4 }), item("A", { blocks: ["B"], labels: ["docs"], body: "Some  words\nhere" }), item("D", { status: "doing" }), item("X", { status: "done" })], "It is an app.");
    expect(text).toContain("It is an app.");
    expect(text.indexOf("- A (")).toBeLessThan(text.indexOf("- B ("));
    expect(text).toContain("labels docs");
    expect(text).toContain("Some words here");
    expect(text).toContain("- A before B");
    expect(text).toContain("- D: Do D");
    expect(text).not.toContain("Do X");
  });
});
