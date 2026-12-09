/**
 * Night shift regression: the title bar and the palette open the dialog, To Do tickets are chosen
 * and a dependency is explained, terminal panes or sessions are picked, the shift
 * starts where it was told, progress shows in the dialog, the title bar and the status bar,
 * and Stop ends it. Start itself is a stand-in: real starts are covered by
 * packages/night-shift/tests/real-start.test.ts.
 *
 *   pnpm build:backend && pnpm dev:ui   then
 *   pnpm --filter @tomrade/desktop test:night-shift
 */
import { app, BrowserWindow } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { boot } from "../dist/boot.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const shots = process.env.TOMRADE_SHOTS ?? path.join(dir, "shots");
fs.mkdirSync(shots, { recursive: true });
const work = fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-night-shift-"));
app.setPath("userData", work);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, cond, detail) => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}`);
  if (!cond && detail !== undefined) console.log(`  saw ${JSON.stringify(detail)}`);
};

const run = async () => {
  const { ctx } = await boot({ configFile: path.join(dir, "../tomrade.yml"), vars: { userData: work, linkAgents: "false" }, patches: [[{ id: "mcp", config: { port: 0 } }, { id: "hub-cloud", disabled: true }]] });
  ctx.hub.configure(path.join(work, "hub"));
  await ctx.storage.ready;
  for (const seeded of ctx.projects.list()) ctx.projects.remove(seeded.id);
  const project = ctx.projects.create({ name: "Alpha", keyPrefix: "AL" });
  await ctx.storage.ready;
  const board = ctx.boards.list(project.id)[0];
  ctx.settings.set({ ...ctx.settings.get(), language: "en", onboarding: { seen: ["*"] } });

  ctx.agent.engine({ id: "standin", title: "Stand-in coder", author: "ai:standin", capabilities: ["backlog", "code", "general"], available: async () => ({ ok: true }), async turn() { return { stop: "end" }; } });
  const make = (title, status = "todo") => ctx.items.create({ projectId: project.id, boardId: board.id, title, status, workType: "coding", by: "human" });
  const first = make("Add the export button");
  const second = make("Write the export docs");
  ctx.items.update(project.id, second.id, { body: "Say how the **export** reads to someone new." }, "human");
  const later = make("A long one for a later night, whose title runs on well past the width of the dialog so that it has to wrap", "backlog");
  const general = ctx.items.create({ projectId: project.id, boardId: board.id, title: "Sign the lease", status: "todo", workType: "general", by: "human" });
  const keyOf = (item) => item.key;
  ctx.llm.worker = async () => ({ ok: true });
  ctx.llm.completeJson = async (_schema, opts) => {
    if (opts.system.startsWith("You decide")) return { decision: "now", why: "It stops the export working" };
    if (!opts.system.startsWith("You plan")) throw new Error("no judgement in this check");
    await planHeld;
    if (planRefusal) throw new Error(planRefusal);
    return { summary: "Ship the export.", concurrency: 3, concurrencyWhy: "They touch different code.", suggested: suggesting, excluded: [{ key: general.key, why: "It needs your signature" }], dependencies: [{ before: second.key, after: later.key, why: "It documents what the later one changes" }], devices: placing };
  };
  /** Tickets the planner would run on another computer. */
  let placing = [];
  let suggesting = [first.key, second.key];
  let planHeld = Promise.resolve();
  let planRefusal = "";
  ctx.items.update(project.id, first.id, { blocks: [second.id] }, "human");
  const starts = [];
  ctx.codeLink.start = async (_projectId, itemId, opts) => {
    starts.push({ itemId, mode: opts.mode, engine: opts.engine });
    return { ok: true, threadId: null, branch: `work/${itemId}` };
  };

  ctx.codeLink.prChecks = async () => "pending";
  // These tickets stand for coding work: a status set by hand has no branch behind it.
  ctx.codeLink.deliveredInGit = () => true;

  const win = new BrowserWindow({ width: 1500, height: 900, show: !!process.env.TOMRADE_SHOW, webPreferences: { preload: path.join(dir, "../preload.cjs"), contextIsolation: true } });
  const base = process.env.TOMRADE_DEV_URL ?? "http://127.0.0.1:5173/";
  await win.loadURL(`${base}#/p/${project.id}`);
  const $ = (js) => win.webContents.executeJavaScript(js, true);
  win.webContents.on("console-message", (e) => { if (e.level === "error") console.log(`RENDERER: ${String(e.message).slice(0, 400)}`); });
  const press = (expr) => $(`(() => { const n = ${expr}; if (!n) return false; for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) n.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true })); return true; })()`);
  const shot = async (name) => fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  const waitFor = async (expr, ms = 8000) => {
    const started = Date.now();
    while (Date.now() - started < ms) {
      if (await $(expr)) return true;
      await sleep(80);
    }
    return false;
  };
  const test = (id) => `document.querySelector('[data-testid="${id}"]')`;
  const text = (id) => `(${test(id)}?.textContent ?? '')`;
  const candidate = (title) => `[...document.querySelectorAll('[data-testid="night-shift-candidate"]')].find((r) => r.textContent.includes(${JSON.stringify(title)}))`;
  const status = () => `[...document.querySelectorAll('.statusbar .status-item')].map((n) => n.textContent).join(' | ')`;
  const closeDialog = `[...document.querySelectorAll('.dlg-foot .btn-secondary')].find((b) => /^(Cancel|Close)$/.test(b.textContent.trim()))`;
  await waitFor(`!!document.querySelector('.statusbar')`, 20000);

  // ── from the title bar ────────────────────────────────────────────────
  await sleep(600);
  check("a project with no repository has no door to a shift it could not run", !(await $(`!!${test("titlebar-night-shift")}`)));
  ctx.repos.create({ projectId: project.id, name: "alpha", remote: "https://example.com/alpha.git" });
  const reloaded = new Promise((resolve) => win.webContents.once("did-finish-load", resolve));
  win.webContents.reload();
  await reloaded;
  await waitFor(`!!document.querySelector('.statusbar')`, 20000);
  check("with a repository, the title bar offers a night shift", await waitFor(`!!${test("titlebar-night-shift")}`));
  await shot("night-shift-entry");
  await press(test("titlebar-night-shift"));
  check("the title bar opens the dialog", await waitFor(`!!${test("plan-view")}`));
  await press(closeDialog);
  await waitFor(`!${test("plan-view")}`);

  // ── from the sidebar ──────────────────────────────────────────────────
  check("the backlog's sidebar module ends with the way in", await waitFor(`document.querySelector('.side-backlog .side-module-body')?.lastElementChild === ${test("sidebar-auto-run")} && ${test("sidebar-auto-run")} !== null`));
  await press(test("sidebar-auto-run"));
  check("which opens the dialog", await waitFor(`!!${test("plan-view")}`));
  await press(closeDialog);
  await waitFor(`!${test("plan-view")}`);

  // ── from the palette ──────────────────────────────────────────────────
  await $(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));true`);
  check("the palette offers a night shift", await waitFor(`[...document.querySelectorAll('.palette-row')].some((r) => r.textContent.includes('Start an auto run'))`));
  await press(`[...document.querySelectorAll('.palette-row')].find((r) => r.textContent.includes('Start an auto run'))`);
  check("which opens the dialog", await waitFor(`!!${test("plan-view")}`));

  // ── the plan ──────────────────────────────────────────────────────────
  const nodeNamed = (key) => `document.querySelector('[data-testid="plan-node"][data-key="${key}"]')`;
  const nodeChosen = (key) => `${nodeNamed(key)}?.classList.contains('is-chosen')`;
  check("the dialog opens on the graph, with every open ticket", await waitFor(`document.querySelectorAll('[data-testid="plan-node"]').length === 4`), await $(`document.querySelectorAll('[data-testid="plan-node"]').length`));
  check("the plan says the agent ran", await waitFor(`${text("plan-summary")}.includes('Ship the export')`), await $(text("plan-summary")));
  check("the suggested ticket is chosen, the excluded one is not, and it says why", await $(`${nodeChosen(keyOf(first))} && ${nodeChosen(keyOf(second))} && !${nodeChosen(keyOf(later))} && !${nodeChosen(keyOf(general))} && ${nodeNamed(keyOf(general))}.textContent.includes('It needs your signature')`));
  await sleep(800);
  await shot("plan-graph");
  const size = await $(`(() => { const s = document.querySelector('.palette').getBoundingClientRect(); const g = ${test("plan-graph")}.getBoundingClientRect(); return { sheet: s.width, graph: g.height, bottom: g.bottom, foot: document.querySelector('.dlg-foot').getBoundingClientRect().top }; })()`);
  check("the sheet opens wide, with a tall graph", size.sheet >= 1200 && size.graph >= 400, size);
  check("and the graph ends above the buttons, unscrolled", size.bottom <= size.foot, size);
  const zoom = `Number(/scale\\(([\\d.]+)\\)/.exec(document.querySelector('.plan-graph .react-flow__viewport').style.transform)?.[1] ?? 0)`;
  check("the cards are drawn large enough to read", (await $(zoom)) >= 0.8, await $(zoom));
  check("Suggested says how many", (await $(text("plan-pick-suggested"))).endsWith("2"), await $(text("plan-pick-suggested")));
  await press(test("plan-pick-suggested"));
  check("pressing it with nothing to change still answers", await waitFor(`${text("plan-pick-note")}.includes('2 suggested')`), await $(text("plan-pick-note")));
  check("the plan draws the board's own cards", await $(`${nodeNamed(keyOf(first))}.querySelector('.card') !== null`));
  check("and the board's flowing arrows", await waitFor(`!!document.querySelector('.plan-graph .edge-flow')`));
  const hoverAt = await $(`(() => { const r = ${nodeNamed(keyOf(first))}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  win.webContents.sendInputEvent({ type: "mouseMove", x: hoverAt.x, y: hoverAt.y });
  const flowNode = (key) => `${nodeNamed(key)}.closest('.react-flow__node')`;
  check("pointing at a card lights what waits on it and dims the rest", await waitFor(`${flowNode(keyOf(first))}.classList.contains('is-focus') && ${flowNode(keyOf(second))}.classList.contains('is-down') && ${flowNode(keyOf(general))}.classList.contains('is-dim')`), await $(`${flowNode(keyOf(second))}.className`));
  await sleep(400);
  await shot("plan-graph-hover");
  win.webContents.sendInputEvent({ type: "mouseMove", x: 4, y: 4 });
  check("moving away brings them all back", await waitFor(`!document.querySelector('.plan-graph .react-flow__node.is-dim')`));

  // ── its size ──────────────────────────────────────────────────────────
  const sizes = () => $(`(() => { const sheet = document.querySelector('.sheet-plan').getBoundingClientRect(); const graph = document.querySelector('.plan-graph').getBoundingClientRect(); return { w: Math.round(sheet.width), h: Math.round(sheet.height), graph: Math.round(graph.height), kept: localStorage.getItem('tomrade.dialogSize.plan'), spill: document.querySelector('.sheet-plan .dlg-body').scrollWidth - document.querySelector('.sheet-plan .dlg-body').clientWidth }; })()`);
  const atFirst = await sizes();
  const grip = await $(`(() => { const r = document.querySelector('.sheet-plan .dlg-grip')?.getBoundingClientRect(); return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null; })()`);
  check("the sheet has a corner to drag", !!grip);
  win.webContents.sendInputEvent({ type: "mouseMove", x: grip.x, y: grip.y });
  win.webContents.sendInputEvent({ type: "mouseDown", x: grip.x, y: grip.y, button: "left", clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    win.webContents.sendInputEvent({ type: "mouseMove", x: grip.x - 12 * i, y: grip.y - 10 * i, modifiers: ["leftButtonDown"] });
    await sleep(16);
  }
  win.webContents.sendInputEvent({ type: "mouseUp", x: grip.x - 96, y: grip.y - 80, button: "left", clickCount: 1 });
  await sleep(200);
  const dragged = await sizes();
  check("dragging it makes the sheet smaller", dragged.w < atFirst.w && dragged.h < atFirst.h, { atFirst, dragged });
  check("the plan's graph follows the sheet", dragged.graph < atFirst.graph, { atFirst, dragged });
  check("nothing spills sideways", dragged.spill <= 0, dragged);
  check("the size is kept for the next opening", JSON.parse(dragged.kept ?? "null")?.w === dragged.w, dragged.kept);
  win.webContents.sendInputEvent({ type: "mouseMove", x: 4, y: 4 });
  await $(`document.querySelector('.sheet-plan .dlg-grip').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  check("a double click puts it back", await waitFor(`Math.round(document.querySelector('.sheet-plan').getBoundingClientRect().height) === ${atFirst.h}`));

  await press(`document.querySelector('[data-testid="plan-pick-none"]')`);
  check("None clears the choice", await waitFor(`!document.querySelector('.plan-node.is-chosen')`));
  check("and the answer goes with it", !(await $(text("plan-pick-note"))));
  await press(`document.querySelector('[data-testid="plan-pick-suggested"]')`);
  check("Suggested brings it back", await waitFor(`document.querySelectorAll('.plan-node.is-chosen').length === 2`));
  planRefusal = '400 {"type":"error","error":{"message":"Your credit balance is too low"}}';
  await press(test("plan-again"));
  check("a failed analysis says what stopped it", await waitFor(`(${text("plan-why")}).includes('Your credit balance is too low')`), await $(text("plan-summary")));
  planRefusal = "";
  await press(test("plan-again"));
  await waitFor(`${text("plan-summary")}.includes('Ship the export')`);
  suggesting = [];
  await press(test("plan-again"));
  check("a plan that suggests nothing says so, and the button is off", await waitFor(`${text("plan-pick-note")}.includes('suggests no tickets') && ${test("plan-pick-suggested")}.disabled`), await $(text("plan-pick-note")));
  await sleep(200);
  await shot("plan-none-suggested");
  suggesting = [first.key, second.key];
  let letPlanGo;
  planHeld = new Promise((resolve) => { letPlanGo = resolve; });
  await press(test("plan-again"));
  check("while it plans, Suggested waits", await waitFor(`${test("plan-pick-suggested")}.disabled && ${text("plan-summary")}.length > 0 && !${test("plan-again")}`));
  await press(nodeNamed(keyOf(later)));
  await waitFor(nodeChosen(keyOf(later)));
  letPlanGo();
  planHeld = Promise.resolve();
  check("a plan that lands after a click still ticks what it suggests", await waitFor(`${nodeChosen(keyOf(first))} && ${nodeChosen(keyOf(second))} && ${nodeChosen(keyOf(later))}`), await $(`document.querySelectorAll('.plan-node.is-chosen').length`));
  await press(nodeNamed(keyOf(later)));
  await waitFor(`!${nodeChosen(keyOf(later))}`);
  await press(nodeNamed(keyOf(later)));
  check("a click takes a ticket", await waitFor(nodeChosen(keyOf(later))));
  await press(nodeNamed(keyOf(later)));
  check("and leaves it", await waitFor(`!${nodeChosen(keyOf(later))}`));
  const box = await $(`(() => { const r = document.querySelector('.plan-graph .react-flow__pane').getBoundingClientRect(); return { left: r.left + 4, top: r.top + 4, right: r.right - 4, bottom: r.bottom - 4 }; })()`);
  win.webContents.sendInputEvent({ type: "mouseMove", x: box.left, y: box.top });
  win.webContents.sendInputEvent({ type: "mouseDown", x: box.left, y: box.top, button: "left", clickCount: 1 });
  for (let i = 1; i <= 8; i++) win.webContents.sendInputEvent({ type: "mouseMove", x: box.left + ((box.right - box.left) * i) / 8, y: box.top + ((box.bottom - box.top) * i) / 8, button: "left" });
  win.webContents.sendInputEvent({ type: "mouseUp", x: box.right, y: box.bottom, button: "left", clickCount: 1 });
  check("a drag across the canvas takes everything it touches", await waitFor(`document.querySelectorAll('.plan-node.is-chosen').length === 4`), await $(`document.querySelectorAll('.plan-node.is-chosen').length`));
  await press(`document.querySelector('[data-testid="plan-pick-suggested"]')`);
  await waitFor(`document.querySelectorAll('.plan-node.is-chosen').length === 2`);
  check("the agent's dependency is drawn dashed and offered", await waitFor(`!!${test("plan-proposed")} && !!document.querySelector('.plan-graph path[style*="dasharray"]')`));
  check("nothing is written while it is only offered", !ctx.items.get(project.id, later.id).blockedBy.length);
  await press(`document.querySelector('[data-testid="plan-proposed-edge"] input')`);
  check("taken, it is drawn solid", await waitFor(`!document.querySelector('.plan-graph path[style*="dasharray"]')`));
  // ── a node's own settings ─────────────────────────────────────────────
  // ── a ticket read beside the plan ─────────────────────────────────────
  const reading = `${test("plan-inspector")}?.dataset.key`;
  const inspect = (key) => press(`${nodeNamed(key)}.querySelector('[data-testid="plan-node-inspect"]')`);
  await inspect(keyOf(second));
  check("a card opens beside the graph to be read, and that does not choose it", (await waitFor(`${reading} === ${JSON.stringify(keyOf(second))}`)) && (await $(nodeChosen(keyOf(second)))), await $(reading));
  check("with what it says", await waitFor(`!!${test("plan-inspector")}.querySelector('.md-body strong') && ${text("plan-inspector")}.includes('reads to someone new')`), await $(text("plan-inspector")));
  check("beside the graph, not over or under it", await $(`(() => { const g = ${test("plan-graph")}.getBoundingClientRect(); const p = ${test("plan-inspector")}.getBoundingClientRect(); return p.left >= g.right && Math.abs(p.top - g.top) < 2 && p.bottom <= g.bottom + 2; })()`));
  check("the card being read holds the graph's focus", await waitFor(`${nodeNamed(keyOf(second))}.closest('.react-flow__node').classList.contains('is-focus') && ${nodeNamed(keyOf(first))}.closest('.react-flow__node').classList.contains('is-up')`));
  await sleep(300);
  await shot("plan-inspector");
  win.setSize(900, 900);
  check("in a narrow sheet it drops under the graph", await waitFor(`${test("plan-inspector")}.getBoundingClientRect().top >= ${test("plan-graph")}.getBoundingClientRect().bottom && ${test("plan-inspector")}.getBoundingClientRect().width > ${test("plan-graph")}.getBoundingClientRect().width - 2`), await $(`[${test("plan-inspector")}.getBoundingClientRect().top, ${test("plan-graph")}.getBoundingClientRect().bottom, document.querySelector('.sheet-plan').getBoundingClientRect().width]`));
  await shot("plan-inspector-narrow");
  win.setSize(1500, 900);
  await waitFor(`${test("plan-inspector")}.getBoundingClientRect().left >= ${test("plan-graph")}.getBoundingClientRect().right`);
  check("what it waits on is a click away", (await press(`[...document.querySelectorAll('[data-testid="plan-inspector-tie"]')].find((b) => b.textContent.includes(${JSON.stringify(keyOf(first))}))`)) && (await waitFor(`${reading} === ${JSON.stringify(keyOf(first))}`)), await $(reading));
  check("planning has no way out to the ticket, which would drop the plan", !(await $(`!!${test("plan-inspector-open")}`)));
  await press(test("plan-inspector-close"));
  check("it closes, and the plan is as it was", (await waitFor(`!${test("plan-inspector")}`)) && (await $(`document.querySelectorAll('.plan-node.is-chosen').length`)) === 2);
  await inspect(keyOf(second));
  check("its settings for the run are a line above that, until asked for", (await waitFor(`${test("plan-config")}?.dataset.key === ${JSON.stringify(keyOf(second))}`)) && !(await $(`!!${test("plan-config")}.querySelector('select')`)));
  await press(`${test("plan-config")}.querySelector('.fold-head')`);
  await waitFor(`!!${test("plan-config")}.querySelector('select')`);
  check("left alone, it goes as the run goes", (await $(text("plan-config-from"))) === "As the run goes", await $(text("plan-config-from")));
  await sleep(300);
  await shot("plan-config");
  const pick = (selector, value) => $(`(() => { const s = ${selector}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await pick(`${test("plan-config")}.querySelectorAll('select')[0]`, "terminal");
  check("a setting by hand says so, on the panel and on the node", (await waitFor(`${text("plan-config-from")} === 'Set by hand'`)) && (await waitFor(`${nodeNamed(keyOf(second))}.textContent.includes('Set by hand')`)));
  await press(`document.querySelector('[data-testid="plan-rules"]')?.closest('.fold')?.querySelector('.fold-head') ?? document.querySelector('[data-fold="plan-rules"] .fold-head')`);
  await waitFor(`!!${test("plan-rule-add")}`);
  await press(test("plan-rule-add"));
  check("a new rule says it matches nothing yet", await waitFor(`!!${test("plan-rule-empty")}`));
  await $(`(() => { const i = ${test("plan-rule-label")}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'docs'); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); return true; })()`);
  check("a condition saves it", await waitFor(`!${test("plan-rule-empty")}`) && (await (async () => { for (let i = 0; i < 40 && !ctx.nightShift.rules(project.id)[0]?.when.label; i++) await sleep(50); return ctx.nightShift.rules(project.id)[0]?.when.label === "docs"; })()), ctx.nightShift.rules(project.id));
  await press(test("plan-rule-delete"));
  check("and it can go again", await waitFor(`!${test("plan-rule")}`) && (await (async () => { for (let i = 0; i < 40 && ctx.nightShift.rules(project.id).length; i++) await sleep(50); return !ctx.nightShift.rules(project.id).length; })()));
  await press(`document.querySelector('[data-testid="plan-view"] [data-view="list"]')`);
  check("the list is a click away", await waitFor(`!!${test("night-shift-pick")} && !${test("plan-graph")}`));
  check("how long: until done has no hours to set, a night shift does", !(await $(`!!document.querySelector('#nsHours')`)));
  await press(`document.querySelector('[data-testid="night-shift-kind"] [data-kind="night"]')`);
  check("a night shift asks for its hours", await waitFor(`!!document.querySelector('#nsHours')`));
  await press(`document.querySelector('[data-testid="night-shift-kind"] [data-kind="done"]')`);

  // ── choosing ──────────────────────────────────────────────────────────
  check("To Do is chosen, Backlog is not", await $(`${candidate("Add the export button")}.querySelector('input').checked && ${candidate("Write the export docs")}.querySelector('input').checked && !${candidate("A long one")}.querySelector('input').checked`));
  check("automatic merging starts ticked, with no warning", await $(`${test("night-shift-auto-merge")}.checked && !${test("night-shift-no-merge-warning")}`));
  check("with it on, it says what it waits for", await waitFor(`${candidate("Write the export docs")}.textContent.includes('After AL-')  && !${candidate("Write the export docs")}.textContent.includes('only with')`));
  await press(test("night-shift-auto-merge"));
  check("turning it off warns what that does to the run", await waitFor(`${test("night-shift-no-merge-warning")}?.textContent.includes('stall')`));
  check("and a dependant says it needs automatic merging", await waitFor(`${candidate("Write the export docs")}.textContent.includes('starts only with automatic merging')`));
  check("the warning does not stop a start", await $(`!${test("night-shift-start")}.disabled`));
  await press(test("night-shift-auto-merge"));
  check("turning it back on takes the warning away", await waitFor(`!${test("night-shift-no-merge-warning")}`));

  // ── where it runs ─────────────────────────────────────────────────────
  const pressed = () => $(`${test("night-shift-mode")}.querySelector('[aria-pressed="true"]').dataset.mode`);
  await press(`${test("night-shift-mode")}.querySelector('[data-mode="run"]')`);
  check("sessions can be picked", await waitFor(`${test("night-shift-mode")}.querySelector('[data-mode="run"]').getAttribute('aria-pressed') === 'true'`));
  await press(`${test("night-shift-mode")}.querySelector('[data-mode="terminal"]')`);
  check("and terminal panes", await waitFor(`${test("night-shift-mode")}.querySelector('[data-mode="terminal"]').getAttribute('aria-pressed') === 'true'`), await pressed());
  check("in a terminal it says the agent's own permissions apply", await waitFor(`!!${test("night-shift-terminal-permissions")}`));
  await shot("night-shift-setup");

  // ── the number stepper ────────────────────────────────────────────────
  await $(`(() => { const n = document.querySelector('#nsInserts'); n.scrollIntoView({ block: 'center' }); n.focus(); return true; })()`);
  await sleep(200);
  const before = Number(await $(`document.querySelector('#nsInserts').value`));
  win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Up" });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Up" });
  await sleep(150);
  check("the arrow keys still step", Number(await $(`document.querySelector('#nsInserts').value`)) === before + 1, await $(`document.querySelector('#nsInserts').value`));
  await shot("number-stepper");

  // ── a narrow window, Glass ────────────────────────────────────────────
  const fits = () => $(`(() => { const s = document.querySelector('.palette'); return !!s && s.scrollWidth <= s.clientWidth + 1 && s.getBoundingClientRect().right <= innerWidth; })()`);
  win.setSize(760, 620);
  await sleep(400);
  check("nothing spills out of a narrow window", await fits());
  check("and its buttons stay on screen", await $(`document.querySelector('.dlg-foot').getBoundingClientRect().bottom <= innerHeight`));
  await shot("night-shift-narrow");
  await $(`document.documentElement.classList.add('glass');true`);
  await sleep(300);
  check("nor under Glass", await fits());
  await shot("night-shift-glass");
  await $(`document.documentElement.classList.remove('glass');true`);
  win.setSize(1500, 900);
  await sleep(300);

  // ── going ─────────────────────────────────────────────────────────────
  // finding the agents on this machine takes a moment, and the button waits for them
  await $(`(() => { const s = ${test("night-shift-notify")}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'stuck'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  check("deliveries with no pull request wait for the person unless they say otherwise", await $(`${test("night-shift-approver")}?.value === 'person'`));
  await $(`(() => { const s = ${test("night-shift-approver")}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'model'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  check("letting the run's model accept them says what it will and will not accept", await waitFor(`${test("night-shift-approver")}.parentElement.textContent.includes('Anything else waits for you')`), await $(`${test("night-shift-approver")}?.parentElement.textContent`));
  check("it says how many the agent will run at once, and why", await waitFor(`${text("plan-concurrency")}.includes('takes 3 at a time: They touch different code')`), await $(text("plan-concurrency")));
  check("the start button waits for an agent", await waitFor(`${test("night-shift-start")}?.disabled === false`, 30000));
  await press(test("night-shift-start"));
  check("it starts in the place chosen, upstream first", await waitFor(`!!${test("night-shift-going")}`) && (await (async () => { for (let i = 0; i < 50 && !starts.length; i++) await sleep(100); return starts[0]?.itemId === first.id && starts[0]?.mode === "terminal"; })()), starts);
  check("its dependant waits", starts.length === 1, starts);
  check("the dependency the person took is on the tickets", ctx.items.get(project.id, second.id).blocks.includes(later.id), ctx.items.get(project.id, second.id).blocks);
  check("that number reached the run", ctx.nightShift.current(project.id)?.settings.concurrency === 3, ctx.nightShift.current(project.id)?.settings.concurrency);
  check("until done runs for three days at most", ctx.nightShift.current(project.id)?.settings.maxMinutes === 72 * 60);
  check("what was set on the node reached the shift", ctx.nightShift.current(project.id)?.tickets.find((x) => x.itemId === second.id)?.config?.mode === "terminal");
  check("how to be told is kept on the run", ctx.nightShift.current(project.id)?.settings.notify === "stuck");
  check("who accepts a delivery with no pull request is kept on the run", ctx.nightShift.current(project.id)?.settings.approver === "model");
  check("the running dialog shows the plan graph", await waitFor(`!!${test("plan-graph")} && !!${nodeNamed(keyOf(first))}`));
  check("what waits on the run stands beside it, faded and not for taking", await waitFor(`${nodeNamed(keyOf(later))}?.dataset.draft === 'ghost' && ${nodeNamed(keyOf(later))}.textContent.includes('Not in this run') && getComputedStyle(${nodeNamed(keyOf(later))}.querySelector('.plan-node-check')).display === 'none'`), await $(`${nodeNamed(keyOf(later))}?.outerHTML.slice(0, 300) ?? null`));
  check("so the lines stay, and flow", await waitFor(`document.querySelectorAll('.plan-graph .react-flow__edge').length === 2 && document.querySelectorAll('.plan-graph .edge-flow').length === 2`), await $(`[document.querySelectorAll('.plan-graph .react-flow__edge').length, document.querySelectorAll('.plan-graph .edge-flow').length]`));
  await press(nodeNamed(keyOf(first)));
  check("a click reads the ticket where it stands, with the run still in view", (await waitFor(`${test("plan-inspector")}?.dataset.key === ${JSON.stringify(keyOf(first))}`)) && (await $(`!!${test("night-shift-going")} && !${test("plan-config")}`)));
  check("and says where it stands", await waitFor(`${text("plan-inspector-note")}.includes('At work')`), await $(text("plan-inspector-note")));
  check("the way to the ticket itself is there", await $(`!!${test("plan-inspector-open")}`));
  await sleep(300);
  await shot("night-shift-going-read");
  await press(test("plan-inspector-close"));
  await waitFor(`!${test("plan-inspector")}`);
  check("a node shows where it stands", await waitFor(`${nodeNamed(keyOf(first))}?.dataset.state === 'running' && ${nodeNamed(keyOf(second))}?.dataset.state === 'queued'`), await $(`${nodeNamed(keyOf(first))}?.dataset.state`));
  check("the timeline says it started", await waitFor(`[...document.querySelectorAll('[data-testid="plan-step"]')].some((s) => s.dataset.kind === 'started' && s.textContent.includes(${JSON.stringify(keyOf(first))}))`));
  check("the setting is kept on the shift", ctx.nightShift.current(project.id)?.settings.mode === "terminal" && ctx.nightShift.current(project.id)?.settings.autoMerge === true);
  check("the dialog says where it runs", await waitFor(`${text("night-shift-going")}.includes('In terminal panes')`));
  check("the status bar shows it", await waitFor(`(${status()}).includes('Auto run 0/2')`), await $(status()));
  check("the title bar says how far along it is", await waitFor(`${text("titlebar-night-shift")}.includes('0/2')`), await $(text("titlebar-night-shift")));

  ctx.items.update(project.id, first.id, { status: "verifying" }, "human");
  await ctx.nightShift.tick();
  check("a delivery moves the count, in the dialog and on the status bar", (await waitFor(`${text("night-shift-going")}.includes('1 of 2 delivered')`)) && (await waitFor(`(${status()}).includes('Auto run 1/2')`)), await $(text("night-shift-going")));
  check("a delivery moves the node and the timeline", (await waitFor(`${nodeNamed(keyOf(first))}?.dataset.state === 'delivered'`)) && (await waitFor(`[...document.querySelectorAll('[data-testid="plan-step"]')].some((s) => s.dataset.kind === 'delivered')`)));
  const reported = await ctx.nightShift.report(project.id, first.key, { title: "Saving crashes on empty names", body: "src/save.ts throws" });
  await ctx.nightShift.tick();
  check("a problem an agent found joins the run", reported.outcome === "inserted", reported);
  check("the graph marks it, with where it came from and why", await waitFor(`${nodeNamed(reported.key)}?.dataset.added === 'true' && ${nodeNamed(reported.key)}.textContent.includes('Added') && ${nodeNamed(reported.key)}.textContent.includes('It stops the export working')`, 12000), await $(`${nodeNamed(reported.key)}?.outerHTML?.slice(0, 300) ?? null`));
  check("a dashed line runs to it from where it was found", await waitFor(`!!document.querySelector('.plan-graph path[style*="dasharray"]')`));
  check("the timeline says so", await waitFor(`[...document.querySelectorAll('[data-testid="plan-step"]')].some((s) => s.dataset.kind === 'inserted' && s.textContent.includes(${JSON.stringify(reported.key)}))`));
  check("the summary counts it", await waitFor(`${text("night-shift-going")}.includes('1 added')`), await $(text("night-shift-going")));
  await sleep(800);
  await shot("night-shift-going");
  check("the agent for it was started", await (async () => { for (let i = 0; i < 40 && starts.length < 2; i++) await sleep(50); return starts.length === 2; })(), starts);
  ctx.items.update(project.id, ctx.nightShift.current(project.id).tickets.find((x) => x.origin).itemId, { status: "verifying" }, "human");
  await ctx.nightShift.tick();
  const current = ctx.nightShift.current.bind(ctx.nightShift);
  ctx.nightShift.current = (id) => { const shift = current(id); return shift && { ...shift, counts: { ...shift.counts, "needs-you": 1 } }; };
  ctx.ipc.send("nightShift.changed", project.id);
  check("the title bar shows a ticket waiting for you", await waitFor(`${test("titlebar-night-shift")}.title.includes('1 need you') && !!${test("titlebar-night-shift")}.querySelector('.titlebar-night-shift-waiting')`), await $(`${test("titlebar-night-shift")}.title`));
  await press(closeDialog);
  check("the dialog closes", await waitFor(`!${test("night-shift-going")}`));
  await sleep(300);
  await shot("night-shift-entry-waiting");
  const barFits = () => $(`(() => { const bar = document.querySelector('.titlebar').getBoundingClientRect(); const last = document.querySelector('.titlebar > :last-child').getBoundingClientRect(); return last.right <= bar.right; })()`);
  for (const width of [1500, 1280, 1100]) {
    win.setSize(width, 900);
    await sleep(300);
    check(`at ${width} wide, with a shift going, settings stay on the bar`, await barFits(), await $(`document.querySelector('.titlebar').clientWidth`));
    check(`and the waiting count shows`, await $(`${test("titlebar-night-shift")}.querySelector('.titlebar-night-shift-waiting').getBoundingClientRect().width > 0`));
  }
  await shot("night-shift-entry-tight");
  win.setSize(1500, 900);
  await sleep(300);
  await press(test("titlebar-night-shift"));
  await waitFor(`!!${test("night-shift-going")}`);
  ctx.nightShift.current = current;
  ctx.ipc.send("nightShift.changed", project.id);

  // ── changing the plan while it goes ───────────────────────────────────
  const inRun = (id) => ctx.nightShift.current(project.id).tickets.some((x) => x.itemId === id);
  const draft = (key) => `${nodeNamed(key)}?.dataset.draft`;
  // tied to nothing the run holds, so off the run it has nowhere to stand
  const apart = ctx.items.create({ projectId: project.id, boardId: board.id, title: "Tidy the changelog", status: "backlog", workType: "coding", by: "human" });
  ctx.items.update(project.id, general.id, { blocks: [apart.id] }, "human");
  await press(test("plan-edit"));
  check("editing stands what could join around the plan, faded", await waitFor(`${draft(keyOf(apart))} === 'ghost' && ${draft(keyOf(later))} === 'ghost'`), await $(draft(keyOf(apart))));
  await sleep(500);
  await shot("plan-edit");
  await press(nodeNamed(keyOf(later)));
  check("a click drafts it in", await waitFor(`${draft(keyOf(later))} === 'add' && ${text("plan-diff-added")} === '+1'`), await $(text("plan-diff")));
  check("nothing reaches the run until it is applied", !inRun(later.id));
  await press(nodeNamed(keyOf(first)));
  check("what is finished stays, and says why", await waitFor(`${text("plan-diff-note")}.includes('history')`), await $(text("plan-diff")));
  await press(nodeNamed(keyOf(second)));
  check("a ticket not begun drafts out", await waitFor(`${draft(keyOf(second))} === 'remove' && ${text("plan-diff-removed")} === '−1'`), await $(text("plan-diff")));
  check("what that leaves waiting is said before it happens", await waitFor(`[...document.querySelectorAll('[data-testid="plan-impact"]')].some((p) => p.dataset.kind === 'orphaned' && p.textContent.includes(${JSON.stringify(keyOf(later))}))`), await $(text("plan-diff")));
  await sleep(300);
  await shot("plan-edit-draft");
  await press(test("plan-diff-discard"));
  check("Discard leaves the run as it was", (await waitFor(`!${test("plan-diff")} && !${nodeNamed(keyOf(apart))} && ${draft(keyOf(later))} === 'ghost'`)) && inRun(second.id) && !inRun(later.id));
  await press(test("plan-edit"));
  await waitFor(`${draft(keyOf(later))} === 'ghost'`);
  await press(nodeNamed(keyOf(later)));
  await waitFor(`!${test("plan-diff-apply")}.disabled`);
  await press(test("plan-diff-apply"));
  check("applied, it joins the run", await (async () => { for (let i = 0; i < 40 && !inRun(later.id); i++) await sleep(50); return inRun(later.id); })());
  check("it arrives marked as yours, with a flourish", await waitFor(`!!${nodeNamed(keyOf(later))}?.dataset.fresh && !!${nodeNamed(keyOf(later))}.dataset.added`), await $(`${nodeNamed(keyOf(later))}?.outerHTML.slice(0, 200)`));
  await sleep(250);
  await shot("plan-joined");
  check("the timeline says you did it", await waitFor(`[...document.querySelectorAll('[data-testid="plan-step"]')].some((s) => s.dataset.kind === 'joined')`));
  await press(test("plan-edit"));
  await waitFor(`!!${test("plan-diff")}`);
  await press(nodeNamed(keyOf(later)));
  await waitFor(`!${test("plan-diff-apply")}.disabled`);
  await press(test("plan-diff-apply"));
  check("taken off again, it steps back beside the run", await waitFor(`${draft(keyOf(later))} === 'ghost' && ${nodeNamed(keyOf(later))}.textContent.includes('Not in this run')`, 2000), await $(draft(keyOf(later))));
  for (const step of ["on", "off"]) {
    await press(test("plan-edit"));
    await waitFor(`!!${test("plan-diff")}`);
    await press(nodeNamed(keyOf(apart)));
    await waitFor(`!${test("plan-diff-apply")}.disabled`);
    await press(test("plan-diff-apply"));
    if (step === "on") await waitFor(`!${test("plan-diff")} && ${nodeNamed(keyOf(apart))}?.dataset.state === 'queued'`);
  }
  check("a ticket tied to nothing in the run fades out", await waitFor(`${draft(keyOf(apart))} === 'leaving'`, 2000), await $(draft(keyOf(apart))));
  check("and is gone", await waitFor(`!${nodeNamed(keyOf(apart))}`));
  check("off the run too, with nothing else started", !inRun(later.id) && !inRun(apart.id) && starts.length === 2, starts);

  // ── stopping ──────────────────────────────────────────────────────────
  await press(test("night-shift-stop"));
  check("Stop halts it", await waitFor(`${text("night-shift-going")}.includes('Stopping') || !!${test("plan-view")}`));
  check("a run that is finishing takes no change", await waitFor(`!${test("night-shift-going")} || ${test("plan-edit")}?.disabled === true`));
  await ctx.nightShift.tick();
  await sleep(200);
  check("no new ticket started", starts.length === 2, starts);
  check("the status bar lets go once it ends", await waitFor(`!(${status()}).includes('Auto run')`), await $(status()));
  check("the title bar goes back to offering one", await waitFor(`${test("titlebar-night-shift")}.title === 'Start the auto run'`), await $(`${test("titlebar-night-shift")}.title`));
  check("the dialog says how the last one went", await waitFor(`${text("night-shift-last")}.includes('Stopped: 2 of 3 delivered')`), await $(text("night-shift-last")));
  check("the morning report lands in Files, with a way to it from the dialog", await waitFor(`!!${test("night-shift-brief")}`), ctx.nightShift.list(project.id, 1)[0]?.briefPath);
  const brief = ctx.nightShift.list(project.id, 1)[0]?.briefPath;
  const written = brief ? (await ctx.files.read(project.id, brief)) : null;
  check("and it says what happened", !!written && String(written.body ?? written).includes("It was stopped before it finished."), written);
  await shot("night-shift-stopped");
  await press(test("night-shift-brief"));
  check("the link opens the report", await waitFor(`location.hash.includes('/f/')`), await $(`location.hash`));

  // ── an agent asks ─────────────────────────────────────────────────────
  const wanted = make("Polish the export");
  const agentAsks = () => ctx.tools.execute("start_night_shift", { keys: [keyOf(wanted)], where: "terminal", autoMerge: true }, { by: "ai:mcp", projectId: project.id });
  const asked = await agentAsks();
  check("an agent's call starts nothing", asked.started === false && !ctx.nightShift.current(project.id), asked);
  check("the person is told, in the title bar and with a way to it", await waitFor(`!!${test("titlebar-night-shift-waiting")} && [...document.querySelectorAll('.toast')].some((n) => n.textContent.includes('An agent asks'))`));
  await press(test("sidebar-auto-run"));
  check("the dialog shows every ticket and setting", await waitFor(`${text("plan-asked")}.includes(${JSON.stringify(keyOf(wanted))}) && ${text("plan-asked-config")}.includes('terminal panes') && ${text("plan-asked-config")}.includes('merges each one')`), await $(text("plan-asked")));
  await sleep(300);
  await shot("plan-asked");
  await press(test("plan-asked-decline"));
  check("Don't start starts nothing, and goes back to planning", (await waitFor(`!${test("plan-asked")} && !!${test("plan-view")}`)) && !ctx.nightShift.current(project.id) && !ctx.nightShift.proposal(project.id));
  await agentAsks();
  check("asked again, it is back", await waitFor(`!!${test("plan-asked")}`));
  await press(test("plan-asked-start"));
  check("Start starts exactly what was shown", await (async () => { for (let i = 0; i < 40 && !ctx.nightShift.current(project.id); i++) await sleep(50); return ctx.nightShift.current(project.id)?.tickets[0]?.itemId === wanted.id && ctx.nightShift.current(project.id)?.settings.autoMerge === true; })());
  check("and the dialog follows it", await waitFor(`!!${test("night-shift-going")}`));
  ctx.nightShift.stop(project.id, ctx.nightShift.current(project.id).id);

  // ── where a ticket would run ──────────────────────────────────────────
  // The run that was just stopped ends once its one ticket is through.
  ctx.items.update(project.id, wanted.id, { status: "done" }, "human");
  for (let i = 0; i < 40 && ctx.nightShift.current(project.id); i++) {
    await ctx.nightShift.tick();
    await sleep(100);
  }
  await press(closeDialog);
  await sleep(400);
  // The account has another computer, which accepts work; this one is a Mac.
  const accept = { on: true, projects: "all", ceiling: "edits", concurrent: 1 };
  // This check runs without the account service: a stand-in says what it would.
  ctx.provide("cloudHub", { info: () => ({ user: null }), devices: () => [
    { id: "mac", name: "Studio", self: true, online: true, platform: "darwin", agents: [{ id: "standin", title: "Stand-in coder", ready: true }], repos: [], sessions: [] },
    { id: "win", name: "Windows tower", self: false, online: true, platform: "win32", agents: [{ id: "claude-code", title: "Claude Code", ready: true }], repos: [], sessions: [], accept }
  ] });
  const sentAway = [];
  ctx.dispatch.queue.send = async (input) => { sentAway.push(input); return { id: "sent", ...input }; };
  const labelled = (title, labels) => ctx.items.create({ projectId: project.id, boardId: board.id, title, labels, status: "todo", workType: "coding", by: "human" });
  const forWindows = labelled("Faster on Windows", ["windows"]);
  const idea = labelled("The installer leaves a stale registry key", []);
  const forLinux = labelled("Package for Linux", ["linux"]);
  suggesting = [forWindows.key, idea.key, forLinux.key];
  placing = [{ key: idea.key, device: "Windows tower", why: "It is about the Windows installer." }];
  starts.length = 0;
  await press(test("sidebar-auto-run"));
  await waitFor(`!!${test("plan-view")}`);
  const row = (key) => `[...document.querySelectorAll('[data-testid="plan-elsewhere-row"]')].find((r) => r.textContent.includes(${JSON.stringify(key)}))`;
  check("a ticket labelled windows, planned on a Mac, is offered to the Windows computer and ticked", await waitFor(`!!${row(forWindows.key)} && ${row(forWindows.key)}.textContent.includes('→ Windows tower') && ${row(forWindows.key)}.dataset.source === 'rule' && ${row(forWindows.key)}.querySelector('input').checked`), await $(`${test("plan-elsewhere")}?.textContent`));
  check("the planner's idea is shown as one, with its reason, and waits for a tick", await $(`${row(idea.key)}?.dataset.source === 'model' && ${row(idea.key)}.textContent.includes("The planner's idea: It is about the Windows installer.") && !${row(idea.key)}.querySelector('input').checked`), await $(`${row(idea.key)}?.textContent`));
  check("a label no computer answers to says why the ticket stays here", await $(`[...document.querySelectorAll('[data-testid="plan-elsewhere-stays"]')].some((r) => r.textContent.includes(${JSON.stringify(forLinux.key)}) && r.textContent.includes('none of your computers is one'))`), await $(`${test("plan-elsewhere")}?.textContent`));
  await sleep(300);
  await shot("plan-elsewhere");
  await press(test("night-shift-start"));
  check("starting sends what was ticked to the other computer, and only that", await (async () => { for (let i = 0; i < 40 && !ctx.nightShift.current(project.id); i++) await sleep(100); return sentAway.length === 1 && sentAway[0].itemId === forWindows.id && sentAway[0].to === "win" && sentAway[0].projectId === project.id; })(), sentAway);
  const going = ctx.nightShift.current(project.id)?.tickets.map((t) => t.itemId) ?? [];
  check("the rest runs here, without the one that was sent", going.includes(idea.id) && going.includes(forLinux.id) && !going.includes(forWindows.id), going);
  check("and the person is told what went", await waitFor(`[...document.querySelectorAll('.toast')].some((n) => n.textContent.includes('Sent to another computer: ${forWindows.key}'))`));
  ctx.nightShift.stop(project.id, ctx.nightShift.current(project.id).id);
  check("harness reached the end", true);
};

app.whenReady().then(async () => {
  try {
    await run();
  } catch (err) {
    console.log("HARNESS ERROR: " + (err && err.stack ? err.stack : String(err)));
    check("harness ran to completion", false);
  }
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) console.log("failed: " + failed.map((f) => f.name).join(" | "));
  app.exit(failed.length ? 1 : 0);
});
