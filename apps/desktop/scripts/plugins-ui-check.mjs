/**
 * The Plugins screens against the real shell: a store package and a local one
 * installed, an agent's build waiting in Plugin Studio and loaded only once a
 * person confirms it in the dialog, a plugin built for another SDK let in by
 * the person for this version and taken back, and the four tabs, in both languages.
 *
 *   pnpm --filter @tomrade/desktop test:plugins-ui      (needs the dev server up)
 */
import { app, BrowserWindow } from "electron";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scaffold } from "@tomradex/plugin-cli";
import { ATTESTATION_FILE, attest, generateSigningKey, packPlugin, packageDigest } from "@tomradex/plugin-kit";
import { build } from "@tomradex/plugin-cli";
import { boot } from "../dist/boot.js";
import { registerExtensionResolution } from "../dist/extension-resolve.js";
import { oneFocusRing } from "./focus-ring.mjs";
import { seedDesignProject } from "./seed.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_URL = process.env.TOMRADE_DEV_URL || "http://127.0.0.1:5173/";
const SHOTS = path.join(__dirname, "shots");
const WORK = "/tmp/tomrade-plugins-ui-check";
fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
app.setPath("userData", path.join(WORK, "userData"));
registerExtensionResolution([path.resolve(__dirname, "../../..")]);

const results = [];
const check = (name, cond, extra = "") => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}${cond || !extra ? "" : ` — ${extra}`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = generateSigningKey();

async function extension(name, { official, permissions, publisher = "someone" }) {
  const dir = path.join(WORK, "src", name);
  scaffold(dir, { id: `${publisher}/${name}`, title: name[0].toUpperCase() + name.slice(1), description: `The ${name} plugin.` });
  const file = path.join(dir, "tomrade-plugin.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), permissions, inject: ["items", "tools", "contributions"] }, null, 2));
  const built = await build(dir);
  if (!built.ok) throw new Error(built.errors.join("\n"));
  if (official) {
    const m = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(path.join(dir, ATTESTATION_FILE), JSON.stringify(attest({ v: 1, id: m.id, version: m.version, digest: packageDigest(dir), tier: "official", risk: "elevated", issuedAt: Date.now() }, key.privateKey)));
  }
  return packPlugin(dir, path.join(WORK, `${name}.tomrade-plugin`));
}

/** Tomrade's plugins repository, as its release serves it: a catalog and the signed packages next to it. */
async function officialCatalog() {
  const memo = await extension("memo", { official: true, publisher: "tomrade", permissions: { network: [], fs: "none", exec: false } });
  const manifest = JSON.parse(fs.readFileSync(path.join(WORK, "src", "memo", "tomrade-plugin.json"), "utf8"));
  const attestation = JSON.parse(fs.readFileSync(path.join(WORK, "src", "memo", ATTESTATION_FILE), "utf8"));
  const catalog = {
    v: 1,
    generatedAt: new Date().toISOString(),
    plugins: [
      {
        id: "tomrade/memo",
        title: "Memo",
        description: "Quick notes, from Tomrade's plugins repository.",
        license: "MIT",
        repository: "https://github.com/haoyuant/tomrade-plugins",
        versions: [{ version: manifest.version, sdkRange: manifest.engines.sdk, commit: "f".repeat(40), manifest, risk: attestation.risk, riskReasons: [], digest: memo.digest, size: fs.statSync(memo.file).size, url: "memo.tomrade-plugin", releasedAt: new Date().toISOString(), attestation }]
      }
    ],
    revoked: []
  };
  const server = http.createServer((req, res) => {
    if (req.url === "/catalog.json") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(catalog));
    if (req.url === "/memo.tomrade-plugin") return res.writeHead(200).end(fs.readFileSync(memo.file));
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${server.address().port}/catalog.json`;
}

const run = async () => {
  const catalogUrl = await officialCatalog();
  const { ctx } = await boot({
    configFile: path.join(__dirname, "../tomrade.yml"),
    vars: { userData: path.join(WORK, "userData"), pluginsRoot: path.join(WORK, "plugins"), pluginsDevRoot: path.join(WORK, "plugins-dev") },
    patches: [
      [
        { id: "mcp", config: { port: 0 } },
        { id: "hub-cloud", disabled: true },
        { id: "community", config: { nodeBinary: "${nodeRuntime}", officialCatalog: { url: catalogUrl, cacheFile: path.join(WORK, "userData", "official-catalog.json") } } }
      ]
    ],
    extensions: { root: path.join(WORK, "plugins"), trustedKeys: { [key.keyId]: key.publicKey } }
  });
  ctx.hub.configure(path.join(WORK, "hub"));
  for (const seeded of ctx.projects.list()) ctx.projects.remove(seeded.id);
  const { project } = seedDesignProject({ dbFor: (id) => ctx.db.for(id), items: ctx.items, projects: ctx.projects, boards: ctx.boards, views: ctx.views, fields: ctx.fields, gitRepos: ctx.repos });

  const counter = await extension("counter", { permissions: { network: ["api.example.com"], fs: "none", exec: false } });
  await ctx.plugins.installFile(counter.file, { source: "store", digest: counter.digest });
  const keeper = await extension("keeper", { official: true, permissions: { network: [], fs: "none", exec: false } });
  await ctx.plugins.installFile(keeper.file, { source: "store", digest: keeper.digest });
  await ctx.plugins.installFile((await extension("runner", { permissions: { network: [], fs: "none", exec: true } })).file);
  // built for an SDK this Tomrade does not have
  await extension("later", { permissions: { network: [], fs: "none", exec: false } });
  const laterManifest = path.join(WORK, "src", "later", "tomrade-plugin.json");
  fs.writeFileSync(laterManifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(laterManifest, "utf8")), engines: { sdk: "^9.0.0" } }, null, 2));
  await ctx.plugins.installFile((await packPlugin(path.join(WORK, "src", "later"), path.join(WORK, "later-9.tomrade-plugin"))).file);
  const view = (id) => ctx.plugins.list().find((p) => p.id === id);
  check("a store package installs as Community", view("someone/counter")?.extension?.tier === "community" && view("someone/counter")?.state === "active");
  check("one Tomrade signed installs as Official", view("someone/keeper")?.extension?.tier === "official");
  check("a file without an attestation installs as local", view("someone/runner")?.extension?.tier === "local");

  // The agent's side, through the same tools any engine calls.
  const tool = (name, args) => ctx.tools.execute(name, args, { by: "ai:assistant", projectId: project.id });
  await tool("plugin_create", { name: "notes", title: "Notes", description: "Counts open issues and shows the count." });
  const tried = await tool("plugin_try", { plugin: "notes" });
  check("the agent's build waits for a person, checked in the sandbox under Electron", tried.waiting === true, JSON.stringify(tried));
  check("and nothing of it runs yet", !ctx.tools.has("notes_count_open"));

  const win = new BrowserWindow({ width: 1560, height: 940, show: !!process.env.TOMRADE_SHOW, webPreferences: { preload: path.join(__dirname, "../preload.cjs"), contextIsolation: true } });
  win.webContents.on("console-message", (event) => {
    if (event.level === "error") console.log(`[renderer] ${event.message}`);
  });
  await win.loadURL(`${DEV_URL}#/p/${project.id}`);
  await sleep(3500);
  const $ = (js) => win.webContents.executeJavaScript(js, true);
  const press = (selector) =>
    $(`(() => {
      const n = ${selector};
      if (!n) return false;
      for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) n.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, button: 0, detail: 1 }));
      return true;
    })()`);
  const shot = async (name) => fs.writeFileSync(path.join(SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  const openPane = async () => {
    await $(`document.dispatchEvent(new KeyboardEvent('keydown',{key:',',metaKey:true,bubbles:true}));true`);
    await sleep(800);
    await press(`[...document.querySelectorAll('.dlg-nav .side-row')].find(r => /Manage plugins|管理插件/.test(r.textContent))`);
    await sleep(700);
  };
  const tab = (id) => press(`document.querySelector('.plug-tabs [data-tab="${id}"]')`);

  await openPane();
  check("the pane opens on its tabs", (await $(`document.querySelectorAll('.plug-tabs [role="tab"]').length`)) === 5);
  const ext = (id) => `document.querySelector('[data-testid="extensions"] .plug-ext[data-id="${id}"]')`;
  check("each extension is listed with where it came from", (await $(`${ext("someone/counter")}?.textContent.includes('Community')`)) === true && (await $(`${ext("someone/keeper")}?.textContent.includes('Official')`)) === true);
  check("a hand-installed package is listed as Local", (await $(`${ext("someone/runner")}?.textContent.includes('Local')`)) === true);
  check("high risk is labelled on the row", (await $(`!!${ext("someone/runner")}?.querySelector('.tag.risk-high')`)) === true);
  check("and what it can reach is spelled out", (await $(`${ext("someone/runner")}?.textContent.includes('Starts other programs')`)) === true);
  check("the agent's build asks to be reviewed", (await $(`!!${ext("local/notes")}?.querySelector('[data-testid="review-build"]')`)) === true);
  await shot("30-plugins-installed");

  await press(`${ext("local/notes")}.querySelector('[data-testid="review-build"]')`);
  await sleep(1200);
  check("the review names the build and what it can reach", (await $(`document.querySelector('[data-testid="confirm-build"]')?.textContent.includes('local/notes')`)) === true);
  check("and says it is the first one asked for", (await $(`document.querySelector('[data-testid="confirm-build"]')?.textContent.includes('first build')`)) === true);
  await shot("31-plugins-confirm-build");
  await press(`document.querySelector('[data-testid="confirm-load"]')`);
  await sleep(2500);
  check("confirming loads exactly that build", view("local/notes")?.state === "active" && ctx.tools.has("notes_count_open"), JSON.stringify(view("local/notes")));
  check("and the dialog closes", (await $(`!!document.querySelector('[data-testid="confirm-build"]')`)) === false);

  // A plugin built for another SDK: refused, let in for this version with a warning, taken back.
  check("a plugin built for another SDK is refused and says which", view("someone/later")?.state === "failed" && (await $(`${ext("someone/later")}?.querySelector('[data-testid="version-range"]')?.textContent.includes('Built for plugin SDK ^9.0.0')`)) === true);
  await press(`${ext("someone/later")}.querySelector('[data-testid="allow-version"]')`);
  await sleep(600);
  check("running it anyway warns what may happen first", (await $(`document.querySelector('.dlg-body, [role="dialog"]') && [...document.querySelectorAll('[role="dialog"]')].some((d) => d.textContent.includes('crash Tomrade'))`)) === true);
  await shot("31b-plugins-run-anyway");
  await press(`document.querySelector('[data-testid="allow-version-confirm"]')`);
  await sleep(2000);
  check("and once confirmed it runs, saying why", view("someone/later")?.state === "active" && (await $(`${ext("someone/later")}?.textContent.includes('because you let 0.1.0 in')`)) === true, JSON.stringify(view("someone/later")));
  await press(`${ext("someone/later")}.querySelector('[data-testid="withdraw-version"]')`);
  await sleep(2000);
  check("taking it back refuses it again", view("someone/later")?.state === "failed" && (await $(`!!${ext("someone/later")}?.querySelector('[data-testid="allow-version"]')`)) === true);

  // Rows sit under the contract they fill; a search narrows rows and extensions alike.
  const search = (text) =>
    $(`(() => {
      const input = document.querySelector('[data-testid="plugins-search"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
  check("the search shows one focus ring, on the field — none on the input inside it", await oneFocusRing(win, '[data-testid="plugins-search"]', ".plug-search"));
  await $(`document.activeElement?.blur(); true`);
  const rowIds = (scope = ".dlg-body") => $(`[...document.querySelectorAll('${scope} .cfg-row[data-id]')].map(r => r.dataset.id).join()`);
  check("engines are grouped under their contract, the switched-off one too", (await rowIds('.plug-group[data-contract="engine"]')) === "engine-tomrade,engine-loop,engine-pi-builtin,engine-scripted,engine-claude-code,engine-codex,engine-pi,doctor");
  check("destinations under theirs", (await rowIds('.plug-group[data-contract="storage"]')) === "storage-git,storage-github");
  check("and every other row under one heading", (await rowIds('.plug-group[data-contract=""]')).split(",").includes("db"));
  await $(`document.querySelector('.plug-group[data-contract="engine"]').scrollIntoView({ block: 'start' });true`);
  await sleep(300);
  await shot("30-plugins-groups");
  await search("github");
  await sleep(300);
  check("a search narrows the list to the rows that match", (await rowIds()) === "storage-github,files-github,inbox-github,github", await rowIds());
  check("and leaves the module table out of the way", (await $(`!!document.querySelector('.dlg-body .tok-table')`)) === false);
  await search("counter");
  await sleep(300);
  check("it finds an extension by its title", (await $(`[...document.querySelectorAll('[data-testid="extensions"] .plug-ext[data-id]')].map(r => r.dataset.id).join()`)) === "someone/counter");
  await search("nothing-called-this");
  await sleep(300);
  check("and says so when nothing matches", /No plugin matches “nothing-called-this”/.test(await $(`document.querySelector('.dlg-body').textContent`)));

  // Assistant lists only the engines that are running, and says where the rest are.
  await press(`document.querySelector('.dlg-nav .side-row[data-pane="assistant"]')`);
  await sleep(700);
  const moreEngines = await $(`document.querySelector('[data-testid="more-engines"]')?.textContent ?? ''`);
  check("the Assistant pane names the engine that is switched off, by name rather than row id", moreEngines.includes("Scripted (no model)") && !moreEngines.includes("engine-scripted"), moreEngines);
  await $(`document.querySelector('[data-testid="more-engines"]').scrollIntoView({ block: 'center' });true`);
  await sleep(300);
  await shot("30-assistant-more-engines");
  await press(`document.querySelector('[data-testid="more-engines"] .link-btn')`);
  await sleep(700);
  check("its link opens Plugins already searching for engines", (await $(`document.querySelector('[data-testid="plugins-search"]')?.value`)) === "engine" && (await $(`document.querySelector('.dlg-nav .side-row[aria-current="true"]')?.textContent.trim()`)) === "Manage plugins");
  check("opened at the top, where the search box is", (await $(`document.querySelector('.dlg-body').scrollTop`)) === 0);
  // local-agents is the conductor of the engines plugins describe (@tomradex/engine-acp).
  check("which shows the engines and nothing else", (await rowIds()) === "engine-tomrade,engine-loop,engine-pi-builtin,engine-scripted,engine-claude-code,engine-codex,engine-pi,doctor,local-agents", await rowIds());
  await shot("30-plugins-engines");
  await press(`document.querySelector('.dlg-nav .side-row[data-pane="assistant"]')`);
  await sleep(400);
  await press(`[...document.querySelectorAll('.dlg-nav .side-row')].find(r => r.textContent.trim() === 'Manage plugins')`);
  await sleep(500);
  check("coming back by the menu opens it unfiltered", (await $(`document.querySelector('[data-testid="plugins-search"]')?.value`)) === "");

  // Extensions and Installed fold from their titles; a search holds them open.
  const foldHead = (id) => `document.querySelector('.plug-fold[data-fold="${id}"] .plug-fold-head')`;
  await press(foldHead("extensions"));
  await sleep(300);
  check("Extensions folds from its title", (await $(`!document.querySelector('[data-testid="extensions"]') && ${foldHead("extensions")}.getAttribute('aria-expanded') === 'false'`)) === true);
  await search("counter");
  await sleep(300);
  check("a search opens a folded section", (await $(`!!document.querySelector('[data-testid="extensions"] .plug-ext[data-id="someone/counter"]')`)) === true);
  await search("");
  await sleep(300);
  check("and clearing it folds it again", (await $(`!document.querySelector('[data-testid="extensions"]')`)) === true);
  await press(foldHead("extensions"));
  await sleep(300);

  await tab("modules");
  await sleep(500);
  check("Modules is a tab of its own, with the module table", (await $(`!!document.querySelector('.dlg-body .tok-table')`)) === true);
  await shot("30-plugins-modules");
  await tab("installed");
  await sleep(500);
  check("and Installed no longer carries it", (await $(`!!document.querySelector('.dlg-body .tok-table')`)) === false);

  await tab("mine");
  await sleep(900);
  check("My plugins lists the studio workspace", (await $(`!!document.querySelector('[data-testid="workspaces"] [data-id="local/notes"]')`)) === true);
  check("with a way to start another with the agent", (await $(`!!document.querySelector('[data-testid="new-plugin"]:not([disabled])')`)) === true);
  await shot("32-plugins-mine");
  await press(`document.querySelector('[data-testid="new-plugin"]')`);
  await sleep(700);
  check("a new plugin starts from a description", (await $(`!!document.querySelector('[data-testid="new-plugin-dialog"] textarea')`)) === true);
  await shot("33-plugins-new");
  await $(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`);
  await sleep(500);

  await tab("browse");
  await sleep(1500);
  const memoRow = `document.querySelector('[data-testid="official-results"] [data-id="tomrade/memo"]')`;
  check("Browse lists the official plugins with nothing typed", (await $(`!!${memoRow}`)) === true);
  check("marked Official and from Tomrade's plugins repository", (await $(`${memoRow}?.textContent ?? ''`)).includes("Official") && (await $(`${memoRow}?.textContent ?? ''`)).includes("plugins repository"));
  check("and says plainly that Community cannot be reached, while official plugins still show", /only official plugins are shown/.test(await $(`document.querySelector('[data-testid="community-unavailable"]')?.textContent ?? ''`)));
  await shot("34-plugins-browse");
  await press(`document.querySelector('[data-testid="browse-filter"] [data-filter="official"]')`);
  await sleep(900);
  check("Official only leaves Community out, its notice too", (await $(`!!document.querySelector('[data-testid="community-unavailable"]')`)) === false && (await $(`!!${memoRow}`)) === true);
  const browseFor = (text) =>
    $(`(() => {
      const input = document.querySelector('[data-testid="community-search"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.form.requestSubmit();
      return true;
    })()`);
  await browseFor("nothing-called-this");
  await sleep(900);
  check("a search with no match says so", /Nothing matches/.test(await $(`document.querySelector('.dlg-body')?.textContent`)) && (await $(`!!${memoRow}`)) === false);
  await browseFor("quick notes");
  await sleep(900);
  check("a search finds an official plugin by its description", (await $(`!!${memoRow}`)) === true);
  await press(memoRow);
  await sleep(1200);
  check("its details carry no unreviewed warning", (await $(`!!document.querySelector('[data-testid="plugin-detail"]')`)) === true && !/Nobody at Tomrade reviewed/.test(await $(`document.querySelector('[data-testid="plugin-detail"]')?.textContent ?? ''`)));
  await press(`document.querySelector('[data-testid="store-install"]')`);
  await sleep(2500);
  check("installing reads the package here first", (await $(`!!document.querySelector('[data-testid="store-install-confirm"]:not([disabled])')`)) === true);
  await shot("34-plugins-official-install");
  await press(`document.querySelector('[data-testid="store-install-confirm"]')`);
  await sleep(3000);
  check("an official plugin installs from Browse, signed and running", view("tomrade/memo")?.extension?.tier === "official" && view("tomrade/memo")?.state === "active", JSON.stringify(view("tomrade/memo")?.extension));
  check("and Browse then shows it installed", /Installed/.test(await $(`${memoRow}?.textContent ?? ''`)));
  await tab("updates");
  await sleep(900);
  await shot("35-plugins-updates");

  // The same pane in Chinese.
  ctx.settings.set({ ...ctx.settings.get(), language: "zh" });
  win.webContents.reload();
  await sleep(3500);
  await openPane();
  const zh = await $(`document.querySelector('.dlg-body')?.textContent ?? ''`);
  check("在中文界面中显示信任标识与风险", zh.includes("社区") && zh.includes("官方") && zh.includes("高风险") && zh.includes("本地"), zh.slice(0, 200));
  await shot("36-plugins-installed-zh");
  await tab("browse");
  await sleep(1500);
  const zhBrowse = await $(`document.querySelector('.dlg-body')?.textContent ?? ''`);
  check("浏览页分出官方插件，并说明社区商店连不上", zhBrowse.includes("官方插件") && zhBrowse.includes("只显示官方插件") && !zhBrowse.includes("Community needs"), zhBrowse.slice(0, 200));
  await shot("37-plugins-browse-zh");
};

app.whenReady().then(async () => {
  try {
    await run();
  } catch (error) {
    console.error(error);
    results.push({ name: "run", pass: false });
  }
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  app.exit(passed === results.length ? 0 : 1);
});
