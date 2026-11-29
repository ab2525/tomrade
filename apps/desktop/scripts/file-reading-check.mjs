/**
 * Reading a file: the minimap beside a long text, a note's contents list, and
 * the right-click menus of the tree, a folder's rows and the file itself — in
 * the real renderer over a throwaway userData.
 *
 *   pnpm build:backend && pnpm dev:ui   then
 *   pnpm --filter @tomrade/desktop test:file-reading
 */
import { app, BrowserWindow, clipboard } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { boot } from "../dist/boot.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-file-reading-"));
const shots = process.env.TOMRADE_SHOTS || path.join(work, "shots");
fs.mkdirSync(shots, { recursive: true });
app.setPath("userData", work);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, cond) => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}`);
};
const same = (name, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(name, a === e);
  const short = (s) => (s.length > 400 ? `${s.slice(0, 200)} … ${s.slice(-200)}` : s);
  if (a !== e) console.log(`  expected ${short(e)}\n  received ${short(a)}`);
};

const SECTIONS = 12;
const longNote = () => {
  const lines = ["# Long note", "", "Opening words.", ""];
  for (let n = 1; n <= SECTIONS; n++) {
    lines.push(`## Section ${n}`, "");
    for (let p = 0; p < 10; p++) lines.push(`Paragraph ${p + 1} of section ${n}, long enough to be a line of its own in the picture.`, "");
    lines.push(`### Detail ${n}.1`, "", "```sh", "# not a heading", "```", "");
  }
  return lines.join("\n");
};
const plainText = Array.from({ length: 120 }, (_, i) => `line ${i + 1} of the plain text`).join("\n") + "\n";

const run = async () => {
  const { ctx } = await boot({ configFile: path.join(dir, "../tomrade.yml"), vars: { userData: work }, patches: [[{ id: "mcp", config: { port: 0 } }, { id: "hub-cloud", disabled: true }]] });
  ctx.hub.configure(path.join(work, "hub"));
  await ctx.storage.ready;
  for (const seeded of ctx.projects.list()) ctx.projects.remove(seeded.id);
  ctx.settings.set({ ...ctx.settings.get(), onboarding: { seen: ["*"] } });
  const project = ctx.projects.create({ name: "Reading regression", keyPrefix: "REA" });
  await ctx.storage.ready;
  const id = project.id;
  const read = async (p) => (await ctx.files.read(id, p))?.body ?? null;

  await ctx.files.write(id, "docs/long.md", longNote());
  await ctx.files.write(id, "docs/short.md", "# Short\n\nOne line.\n");
  await ctx.files.write(id, "docs/checklist.md", "- QA on staging\n");
  await ctx.files.write(id, "notes/plain.txt", plainText);
  await ctx.files.write(id, "img/pixel.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));

  // Wide enough that the file keeps its rail beside the assistant; the narrow layout is checked at the end.
  const win = new BrowserWindow({ width: 2200, height: 940, enableLargerThanScreen: true, show: !!process.env.TOMRADE_SHOW, webPreferences: { preload: path.join(dir, "../preload.cjs"), contextIsolation: true } });
  win.webContents.on("console-message", (event) => {
    if (event.level === "error" || String(event.level) === "3") console.log(`[renderer] ${event.message} (${event.sourceId}:${event.lineNumber})`);
  });
  await win.loadURL(process.env.TOMRADE_DEV_URL ?? "http://127.0.0.1:5173/");
  // The clipboard answers only a document that has the focus, shown or not.
  win.webContents.focus();
  const $ = (js) => win.webContents.executeJavaScript(js, true);
  const has = (selector) => $(`!!document.querySelector(${JSON.stringify(selector)})`);
  const count = (selector) => $(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  const click = (selector) => $(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return false; n.click(); return true; })()`);
  const wait = async (cond, what = "condition", tries = 120) => {
    for (let i = 0; i < tries; i++) {
      if (await cond()) return true;
      await sleep(100);
    }
    console.log(`timed out waiting for ${what}`);
    return false;
  };
  const shot = async (name) => fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  const rightClick = (selector) =>
    $(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return false; const r = n.getBoundingClientRect(); n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 4, clientY: r.y + 4 })); return true; })()`);
  const menuNames = () => $(`[...document.querySelectorAll('.menu.is-floating .menu-row .m-name')].map((n) => n.textContent)`);
  const menuOf = async (selector) => {
    await rightClick(selector);
    await wait(() => has(".menu.is-floating .menu-row"), `menu of ${selector}`);
    return menuNames();
  };
  const closeMenu = async () => {
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await wait(async () => !(await has(".menu.is-floating")), "menu closed");
  };
  const clickMenuItem = async (name) => {
    const hit = await $(`(() => { const row = [...document.querySelectorAll('.menu.is-floating .menu-row')].find((r) => r.querySelector('.m-name')?.textContent === ${JSON.stringify(name)}); if (!row) return false; row.click(); return true; })()`);
    await wait(async () => !(await has(".menu.is-floating")), "menu closed");
    return hit;
  };
  const choose = async (selector, name) => {
    await menuOf(selector);
    return clickMenuItem(name);
  };
  const lastToast = () => $(`[...document.querySelectorAll('.toast .toast-body')].at(-1)?.textContent ?? null`);
  const typeInto = (selector, value) =>
    $(`(() => {
      const i = document.querySelector(${JSON.stringify(selector)});
      if (!i) return false;
      i.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)});
      i.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
  const key = async (keyCode, modifiers = []) => {
    win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    await sleep(80);
  };
  const mouse = async (type, x, y, button = "left") => {
    win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button, clickCount: 1 });
    await sleep(60);
  };
  /** A right-click as the mouse makes it, focus and all. */
  const realMenuOf = async (selector) => {
    const at = await $(`(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r ? { x: r.x + 30, y: r.y + r.height / 2 } : null; })()`);
    await mouse("mouseDown", at.x, at.y, "right");
    await mouse("mouseUp", at.x, at.y, "right");
    await wait(() => has(".menu.is-floating .menu-row"), `menu of ${selector}`);
    return menuNames();
  };
  const openFile = async (p) => {
    await $(`location.hash = '#/p/${id}/f/${p.split("/").map(encodeURIComponent).join("/")}'; true`);
    await wait(() => has(`[data-testid="files-region"][data-path="${p}"]`), `file ${p}`);
  };
  const MAP = '[data-testid="files-minimap"]';
  const mapShown = () => has(`${MAP}:not([data-fits])`);
  const slider = () => $(`(() => { const m = document.querySelector('${MAP}'); const s = m?.querySelector('.files-minimap-slider'); return m && s ? { top: s.offsetTop, height: s.offsetHeight, strip: m.clientHeight, x: m.getBoundingClientRect().x, y: m.getBoundingClientRect().y, width: m.clientWidth } : null; })()`);
  const scrolled = (selector = ".files-main") => $(`(() => { const m = document.querySelector('${selector}'); return m ? m.scrollTop / Math.max(1, m.scrollHeight - m.clientHeight) : -1; })()`);
  const outline = () => $(`[...document.querySelectorAll('[data-testid="files-outline"] .outline-row')].map((r) => r.textContent)`);
  const currentHeading = () => $(`document.querySelector('.outline-row[aria-current]')?.textContent ?? null`);
  const clickOutline = async (name) => {
    await $(`[...document.querySelectorAll('.outline-row')].find((r) => r.textContent === ${JSON.stringify(name)})?.click()`);
    await sleep(350);
  };
  /** How far under the top of its scroller (or the bar pinned there) an element sits. */
  const below = (scroller, pick) =>
    $(`(() => { const m = document.querySelector('${scroller}'); const el = (${pick})(m); if (!m || !el) return null; const bar = m.querySelector(':scope > .files-mode-bar'); return Math.round(el.getBoundingClientRect().top - (bar ? bar.getBoundingClientRect().bottom : m.getBoundingClientRect().top)); })()`);
  const editorLine = (textOf) => `(m) => [...m.querySelectorAll('.cm-line')].find((l) => l.textContent === ${JSON.stringify(textOf)})`;
  const heading = (textOf) => `(m) => [...m.querySelectorAll('.md-view h2')].find((h) => h.textContent === ${JSON.stringify(textOf)})`;
  const near = (value, max = 40) => value !== null && value >= -4 && value <= max;

  await wait(() => has(".proj"), "projects home");
  await $(`location.hash = '#/p/${id}'; true`);
  await wait(() => has(".side-files"), "sidebar");

  // ── a long note, read: the picture beside it and its contents ───────────
  await openFile("docs/long.md");
  await wait(() => has(".md-view h2"), "rendered note");
  check("the window is wide enough for the rail", await $(`document.querySelector('.files-rail').offsetWidth > 0`));
  check("a note longer than the screen gets a minimap", await wait(mapShown, "minimap"));
  check("the contents are in the rail, not behind a button", await $(`document.querySelector('[data-testid="files-outline"]').offsetWidth > 0 && document.querySelector('.files-outline-toggle').offsetWidth === 0`));
  const rows = await outline();
  same("its headings are listed, the fenced '# not a heading' left out", rows.length, 1 + SECTIONS * 2);
  same("the list reads in order", rows.slice(0, 4), ["Long note", "Section 1", "Detail 1.1", "Section 2"]);
  same("deeper headings sit deeper", await $(`[...document.querySelectorAll('.outline-row')].slice(0, 3).map((r) => r.style.getPropertyValue('--depth'))`), ["0", "1", "2"]);
  same("at the top, the first heading is the one being read", await currentHeading(), "Long note");
  await wait(async () => (await slider())?.height > 0, "slider drawn", 30);
  const atTop = await slider();
  check("the slider starts at the top of the strip", atTop && atTop.top === 0 && atTop.height > 10);
  await shot("reading-01-note");

  await clickOutline("Section 8");
  check("a click in the contents brings that heading to the top", near(await below(".files-main", heading("Section 8"))));
  same("and marks it as the one being read", await currentHeading(), "Section 8");
  const mid = await slider();
  check("the slider followed", mid && mid.top > atTop.top + 20);
  await shot("reading-02-jumped");

  await $(`(() => { const m = document.querySelector('.files-main'); m.scrollTop = m.scrollHeight; return true; })()`);
  await sleep(300);
  const atEnd = await slider();
  check("at the end of the note the slider rests on the end of the strip", atEnd && Math.abs(atEnd.top + atEnd.height - atEnd.strip) <= 2);
  same("and the last heading is marked", await currentHeading(), `Detail ${SECTIONS}.1`);

  await mouse("mouseDown", atEnd.x + atEnd.width / 2, atEnd.y + atEnd.strip / 2);
  await mouse("mouseUp", atEnd.x + atEnd.width / 2, atEnd.y + atEnd.strip / 2);
  await sleep(300);
  const half = await scrolled();
  check("a click halfway down the minimap shows the middle of the note", half > 0.35 && half < 0.65);
  const held = await slider();
  await mouse("mouseDown", held.x + held.width / 2, held.y + held.top + held.height / 2);
  await mouse("mouseMove", held.x + held.width / 2, held.y + held.top + held.height / 2 + 60);
  await mouse("mouseMove", held.x + held.width / 2, held.y + held.top + held.height / 2 + 120);
  await mouse("mouseUp", held.x + held.width / 2, held.y + held.top + held.height / 2 + 120);
  await sleep(300);
  const dragged = await slider();
  check("dragging the slider scrolls the note with it", (await scrolled()) > half + 0.1 && Math.abs(dragged.top - held.top - 120) <= 6);

  // ── a short note, plain text ────────────────────────────────────────────
  await openFile("docs/short.md");
  await wait(() => has(".md-view h1"), "short note");
  await sleep(300);
  check("a note that fits the screen has no minimap", !(await mapShown()));
  same("but still lists its heading", await outline(), ["Short"]);

  await openFile("notes/plain.txt");
  await wait(() => has(".text-view"), "plain text");
  check("plain text longer than the screen gets a minimap too", await wait(mapShown, "text minimap"));
  check("and no contents list", !(await has('[data-testid="files-outline"]')));
  same("the text is whole", await $(`document.querySelector('.text-view').textContent`), plainText);
  const text = await slider();
  // 121 lines at 3px: the picture is shorter than the strip, so a point in it is a line of the text
  await mouse("mouseDown", text.x + text.width / 2, text.y + 180);
  await mouse("mouseUp", text.x + text.width / 2, text.y + 180);
  await sleep(300);
  const shown = await $(`(() => { const m = document.querySelector('.files-main').getBoundingClientRect(); const lh = parseFloat(getComputedStyle(document.querySelector('.text-view')).lineHeight); const pre = document.querySelector('.text-view').getBoundingClientRect(); return { first: (m.top - pre.top) / lh, last: (m.bottom - pre.top) / lh }; })()`);
  check("a click on line 60 of the picture puts line 60 in the middle of the screen", shown.first < 60 && shown.last > 60 && Math.abs((shown.first + shown.last) / 2 - 60) < 8);
  await shot("reading-03-text");

  // ── the file's own right-click: copy, and putting the minimap away ──────
  const textMenu = await menuOf(".text-view");
  same("a text file's menu: the clipboard, editing, the minimap, where it is", textMenu, ["Copy", "Select all", "Edit", "Hide minimap", "Copy path", "Copy relative path", "Reveal in Finder", "Open with default app"]);
  await clickMenuItem("Select all");
  await choose(".text-view", "Copy");
  await wait(() => clipboard.readText() === plainText.trimEnd(), "copied text", 20);
  same("Select all, then Copy, copies the text", clipboard.readText(), plainText.trimEnd());
  await choose(".text-view", "Hide minimap");
  check("Hide minimap puts it away", !(await has(MAP)));
  await openFile("docs/long.md");
  await wait(() => has(".md-view h2"), "note again");
  await sleep(300);
  check("and it stays away on another file", !(await has(MAP)) && (await $(`localStorage.getItem('tomrade.files.minimap')`)) === "off");
  const noteMenu = await menuOf(".md-view");
  check("the menu then offers it back", noteMenu.includes("Show minimap") && !noteMenu.includes("Hide minimap"));
  await clickMenuItem("Show minimap");
  check("Show minimap brings it back", await wait(mapShown, "minimap back"));
  await choose(".md-view", "Copy relative path");
  await wait(() => clipboard.readText() === "docs/long.md", "copied path", 20);
  same("Copy relative path copies the path in the project's files", clipboard.readText(), "docs/long.md");
  await choose(".md-view", "Copy path");
  await wait(() => clipboard.readText().endsWith("/docs/long.md") && path.isAbsolute(clipboard.readText()), "copied full path", 20);
  check("Copy path copies where it is on this machine", path.isAbsolute(clipboard.readText()) && fs.existsSync(clipboard.readText()));

  // ── writing: the same picture and list, steering the editor ─────────────
  await choose(".md-view", "Edit");
  await wait(() => has('[data-testid="note-editor"] .cm-content'), "editor");
  check("Edit in the menu opens the note to write", (await $(`document.querySelector('.files-mode')?.dataset.mode`)) === "edit");
  check("the editor has the minimap", await wait(mapShown, "editor minimap"));
  same("and the same contents", (await outline()).length, 1 + SECTIONS * 2);
  await clickOutline("Section 8");
  check("a click in the contents scrolls the editor to that heading", near(await below(".files-main", editorLine("## Section 8"))));
  same("and marks it", await currentHeading(), "Section 8");
  const editing = await slider();
  await mouse("mouseDown", editing.x + editing.width / 2, editing.y + 4);
  await mouse("mouseUp", editing.x + editing.width / 2, editing.y + 4);
  await sleep(300);
  check("a click at the top of the minimap scrolls the editor back up", (await scrolled()) < 0.05);
  await $(`(() => { const c = document.querySelector('[data-testid="note-editor"] .cm-content'); c.focus(); return true; })()`);
  await key("Up", [process.platform === "darwin" ? "meta" : "control"]);
  win.webContents.insertText("## Fresh heading\n\n");
  check("a heading typed in shows up in the contents", await wait(async () => (await outline())[0] === "Fresh heading", "typed heading", 40));
  await shot("reading-04-edit");

  const editMenu = await menuOf(".note-editor-host");
  same("the editor's menu: its clipboard, then the file's rows", editMenu, ["Cut", "Copy", "Paste", "Select all", "Read", "Hide minimap", "Copy path", "Copy relative path", "Reveal in Finder", "Open with default app"]);
  await clickMenuItem("Select all");
  await choose(".note-editor-host", "Copy");
  await wait(() => clipboard.readText().startsWith("## Fresh heading\n\n# Long note"), "copied note", 20);
  check("Select all, then Copy, copies what is written", clipboard.readText().startsWith("## Fresh heading\n\n# Long note"));
  clipboard.writeText("PASTED OVER");
  await choose(".note-editor-host", "Paste");
  check("Paste replaces the selection with the clipboard", await wait(async () => (await $(`document.querySelector('.cm-content').textContent`)) === "PASTED OVER", "pasted", 30));
  await key("Z", [process.platform === "darwin" ? "meta" : "control"]);
  await wait(async () => (await outline()).length === 2 + SECTIONS * 2, "undo", 40);

  await click(".files-mode button:nth-child(3)");
  await wait(() => has('[data-testid="note-preview"] .md-view h2'), "split");
  check("side by side keeps the minimap", await wait(mapShown, "split minimap"));
  await clickOutline("Section 5");
  check("a click in the contents scrolls the editor", near(await below(".note-pane-edit", editorLine("## Section 5"))));
  check("and the preview beside it follows", near(await below(".note-pane-preview", heading("Section 5")), 80));
  await shot("reading-05-split");
  await click(".files-mode button:nth-child(1)");
  await wait(() => has(".files-content .md-view"), "reading again");
  await wait(async () => (await read("docs/long.md"))?.startsWith("## Fresh heading"), "saved");

  // ── the tree's right-click, by kind ─────────────────────────────────────
  const row = (p) => `.side-file-row-container[data-file="${p}"]`;
  const noteRow = await menuOf(row("docs/long.md"));
  same("a note in the tree: open and edit, rename and copy, its path and link, where it is, a ticket", noteRow.slice(0, 12), ["Open", "Edit", "Rename…", "Duplicate", "Cut", "Copy", "Copy path", "Copy relative path", "Copy wiki link", "Reveal in Finder", "Open with default app", "Add to a ticket…"]);
  same("and deleting last", noteRow.at(-1), "Delete…");
  await clickMenuItem("Copy wiki link");
  await wait(() => clipboard.readText() === "[[long]]", "copied link", 20);
  same("Copy wiki link copies the link a note would write", clipboard.readText(), "[[long]]");
  await choose(row("docs/long.md"), "Edit");
  check("Edit from the tree opens the file already showing to write, the way it was last written", await wait(async () => (await $(`document.querySelector('.files-mode')?.dataset.mode`)) === "split", "edit from tree", 30));
  await click(".files-mode button:nth-child(1)");

  await openFile("img/pixel.png");
  await wait(() => has(".image-view"), "picture");
  check("a picture has no minimap and no contents", !(await has(MAP)) && !(await has('[data-testid="files-outline"]')));
  same("a picture's own menu: copy it, and where it is", await menuOf(".image-view"), ["Copy image", "Copy path", "Copy relative path", "Reveal in Finder", "Open with default app"]);
  await closeMenu();

  const pictureRow = await menuOf(row("img/pixel.png"));
  check("a picture offers Copy image and no Edit or link", pictureRow.includes("Copy image") && !pictureRow.includes("Edit") && !pictureRow.includes("Copy wiki link"));
  clipboard.clear();
  await clickMenuItem("Copy image");
  check("Copy image puts the picture on the clipboard", await wait(() => !clipboard.readImage().isEmpty(), "copied image", 40));
  same("and says so", await lastToast(), "Image copied");

  const folderRow = await realMenuOf(row("docs"));
  same("a folder: what goes into it, then the rest", folderRow.slice(0, 10), ["Open", "New note", "New folder", "Add files…", "Rename…", "Duplicate", "Cut", "Copy", "Copy path", "Copy relative path"]);
  await shot("reading-06-folder-menu");
  check("a folder is not opened with an app or added to a ticket", !folderRow.includes("Open with default app") && !folderRow.includes("Add to a ticket…") && folderRow.includes("Reveal in Finder"));
  await clickMenuItem("New folder");
  const NEW_FOLDER = '.side-files-list input[aria-label="New folder name"]';
  await wait(() => has(NEW_FOLDER), "new folder field");
  await sleep(400);
  check("New folder opens a name field that keeps the focus", await $(`document.activeElement === document.querySelector('${NEW_FOLDER}')`));
  check("inside that folder's rows", await $(`!!document.querySelector('${row("docs")}')?.nextElementSibling?.querySelector('${NEW_FOLDER.replace(".side-files-list ", "")}')`));
  await typeInto(NEW_FOLDER, "drafts");
  await key("Return");
  check("and the folder is made there", await wait(() => has(row("docs/drafts")), "docs/drafts"));

  await choose(row("docs/short.md"), "Duplicate");
  check("Duplicate makes a copy beside the file", await wait(async () => (await read("docs/short (copy).md")) === "# Short\n\nOne line.\n", "duplicate"));

  await realMenuOf(row("docs/short.md"));
  await clickMenuItem("Rename…");
  const RENAME = '.side-files-list input[aria-label="New name"]';
  await wait(() => has(RENAME), "rename field");
  await sleep(400);
  check("Rename… turns the row into a field holding its name, with the focus", await $(`(() => { const i = document.querySelector('${RENAME}'); return !!i && i.value === 'short.md' && document.activeElement === i; })()`));
  await shot("reading-07-rename");
  await typeInto(RENAME, "brief.md");
  await key("Return");
  check("and Enter renames the file", await wait(async () => (await read("docs/brief.md")) !== null && (await read("docs/short.md")) === null, "renamed"));
  await wait(() => has(row("docs/brief.md")), "renamed row");
  await choose(row("docs/brief.md"), "Rename…");
  await wait(() => has(RENAME), "rename field again");
  await typeInto(RENAME, "other.md");
  await key("Escape");
  await sleep(400);
  check("Escape leaves the name alone", !(await has(RENAME)) && (await read("docs/brief.md")) !== null && (await read("docs/other.md")) === null);

  // ── a folder's rows ─────────────────────────────────────────────────────
  await openFile("docs");
  await wait(() => has('[data-testid="file-table"]'), "folder table");
  const tableRow = (p) => `tr.file-row[data-file="${p}"]`;
  const listed = await menuOf(tableRow("docs/checklist.md"));
  same("a row of a folder's list has the tree's menu", listed.slice(0, 6), ["Open", "Edit", "Rename…", "Duplicate", "Cut", "Copy"]);
  await clickMenuItem("Rename…");
  await wait(() => has(".files-prompt input"), "rename prompt");
  same("Rename… there asks under the head, with the name filled in", await $(`document.querySelector('.files-prompt input').value`), "checklist.md");
  await typeInto(".files-prompt input", "todo.md");
  await click(".files-prompt .btn-secondary");
  check("and saving renames the file", await wait(async () => (await read("docs/todo.md")) !== null && (await read("docs/checklist.md")) === null, "renamed in list"));
  await choose(tableRow("docs/drafts"), "New note");
  await wait(() => has(".files-prompt input"), "note prompt");
  await typeInto(".files-prompt input", "idea");
  await click(".files-prompt .btn-secondary");
  check("New note on a listed folder makes the note inside it, and opens it", await wait(() => has('[data-testid="files-region"][data-path="docs/drafts/idea.md"]'), "note in folder") && (await read("docs/drafts/idea.md")) !== null);
  await shot("reading-08-list");

  // ── beside the assistant on a laptop: no rail, so the contents open from a button ──
  win.setContentSize(1560, 940);
  await openFile("docs/long.md");
  await wait(() => has(".md-view h2"), "note, narrow");
  check("a narrow screen drops the rail", await wait(() => $(`document.querySelector('.files-rail').offsetWidth === 0`), "rail gone", 30));
  check("but keeps the minimap", await wait(() => $(`document.querySelector('${MAP}').offsetWidth > 0`), "narrow minimap", 30));
  check("and offers the contents from a button", await $(`document.querySelector('.files-outline-toggle').offsetWidth > 0`));
  await $(`(() => { const b = document.querySelector('.files-outline-toggle'); for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) b.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, button: 0, detail: 1 })); return true; })()`);
  await wait(() => has(".menu.is-floating .menu-row.is-outline"), "contents menu");
  same("the button lists the headings", (await menuNames()).slice(0, 3), ["Fresh heading", "Long note", "Section 1"]);
  await shot("reading-09-narrow");
  await clickMenuItem("Section 8");
  await sleep(350);
  check("and a heading chosen there comes to the top", near(await below(".files-main", heading("Section 8"))));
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
  console.log(`\n${results.length - failed.length}/${results.length} checks passed · screenshots in ${shots}`);
  if (failed.length) console.log("failed: " + failed.map((f) => f.name).join(" | "));
  app.exit(failed.length ? 1 : 0);
});
