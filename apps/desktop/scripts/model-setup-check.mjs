/**
 * Model setup regression: a wrong API key shows when the profile is saved,
 * not in the first conversation, and a model error in the conversation says
 * what to do about it. A local stand-in for an OpenAI-compatible endpoint
 * refuses any key but "good", and answers the message "second" with a 503
 * three times running, so it outlasts the adapter's retries. A plugin that
 * adds a model provider offers its preset and sign-in like the app's own.
 * Batch delivery is offered, and saved, only on Anthropic's own endpoint.
 *
 *   pnpm build:backend && pnpm dev:ui   then
 *   pnpm --filter @tomrade/desktop test:model-setup
 */
import { app, BrowserWindow } from "electron";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { boot } from "../dist/boot.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-model-setup-"));
app.setPath("userData", work);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, cond, detail) => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}`);
  if (!cond && detail !== undefined) console.log(`  saw ${JSON.stringify(detail)}`);
};

// the "second" message fails three times running — the first try and both retries — then answers
let failures = 0;
// Only the person's last message decides: the tools' own descriptions say "second" too.
const lastUserText = (body) => {
  try {
    const last = (JSON.parse(body).messages ?? []).findLast((m) => m.role === "user");
    return typeof last?.content === "string" ? last.content : (last?.content ?? []).map((part) => part.text ?? "").join("");
  } catch {
    return "";
  }
};
const endpoint = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.headers.authorization !== "Bearer good") return res.writeHead(401, { "content-type": "application/json" }).end('{"error":{"message":"Authentication Fails, Your api key is invalid"}}');
    // lists its one model the way DeepSeek does, modalities included
    if (req.url.endsWith("/models")) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "flaky", input_modalities: ["text", "image"], output_modalities: ["text"] }] }));
    if (lastUserText(body).includes("second") && failures < 3 && ++failures) return res.writeHead(503, { "content-type": "application/json" }).end('{"error":{"message":"Service Unavailable"}}');
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end('data: {"choices":[{"delta":{"content":"pong"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
});

const run = async () => {
  await new Promise((r) => endpoint.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${endpoint.address().port}/v1`;
  const { ctx } = await boot({
    configFile: path.join(dir, "../tomrade.yml"),
    vars: { userData: work },
    // the store stays off: nothing here installs from the network. The conversation is the loop's, whose
    // errors and retries this checks — with the built-in pi present, Tomrade would hand it to pi instead.
    patches: [[{ id: "mcp", config: { port: 0 } }, { id: "hub-cloud", disabled: true }, { id: "attention", config: { notify: false } }, { id: "community", disabled: true }, { id: "engine-tomrade", config: { backlog: "loop" } }]],
    extensions: { root: path.join(work, "plugins"), trustedKeys: {} }
  });
  ctx.hub.configure(path.join(work, "hub"));
  await ctx.storage.ready;
  for (const seeded of ctx.projects.list()) ctx.projects.remove(seeded.id);
  const project = ctx.projects.create({ name: "Alpha", keyPrefix: "AL" });
  const settings = ctx.settings.get();
  ctx.settings.set({ ...settings, language: "en", onboarding: { seen: ["*"] }, agent: { ...settings.agent, defaultEngine: "loop" } });

  const win = new BrowserWindow({ width: 1500, height: 900, show: !!process.env.TOMRADE_SHOW, webPreferences: { preload: path.join(dir, "../preload.cjs"), contextIsolation: true } });
  await win.loadURL(`${process.env.TOMRADE_DEV_URL ?? "http://127.0.0.1:5173/"}#/p/${project.id}`);
  const $ = (js) => win.webContents.executeJavaScript(js, true);
  const press = (expr) =>
    $(`(() => { const n = ${expr}; if (!n) return false; for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) n.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, button: 0, detail: 1 })); return true; })()`);
  const fill = (selector, text) =>
    $(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); if (!i) return false; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const button = (text) => `[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === ${JSON.stringify(text)})`;
  const profiles = () => ctx.settings.get().models?.profiles ?? [];
  await sleep(2000);

  // ── a wrong key is caught at save ────────────────────────────────────
  await $(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true, bubbles: true }));true`);
  await sleep(800);
  await press(`[...document.querySelectorAll('.dlg-nav .side-row')].find((r) => r.textContent?.trim() === 'Assistant')`);
  await sleep(500);
  await press(button("+ Custom"));
  await sleep(400);
  await fill("#pfBase", base);
  await fill("#pfModel", "flaky");
  await fill("#pfKey", "sk-wrong");
  await press(button("Save profile"));
  await sleep(1500);
  check("saving a profile with a refused key says so", (await $(`document.querySelector('.profile-problem')?.textContent ?? ''`)).includes("refused this API key"));
  check("and keeps it out of the settings", profiles().length === 0, profiles());
  await fill("#pfKey", "good");
  await sleep(100);
  check("editing the key clears the complaint", (await $(`!document.querySelector('.profile-problem')`)) === true);
  await sleep(1500);
  check("the form shows what the listing says the model reads, with no boxes to tick", (await $(`document.querySelector('#pfMedia')?.textContent ?? ''`)) === "Reads text and images." && (await $(`!document.querySelector('.panel input[type=checkbox]')`)) === true, await $(`document.querySelector('#pfMedia')?.textContent ?? ''`));
  await press(button("Save profile"));
  await sleep(1500);
  check("a key the endpoint accepts saves the profile", profiles().length === 1 && profiles()[0].apiKey === "good", profiles());
  check("with the detected media", JSON.stringify(profiles()[0]?.inputModalities) === '["image"]' && JSON.stringify(profiles()[0]?.outputModalities) === "[]", profiles()[0]);
  const file = fs.readFileSync(path.join(work, "settings.json"), "utf8");
  check("settings.json keeps the key sealed by the keychain, not in plain text", JSON.parse(file).models.profiles[0].apiKey.startsWith("tomrade-encrypted:v1:") && !file.includes('"good"'), JSON.parse(file).models.profiles[0].apiKey.slice(0, 24));
  check("and only this user can read the file", (fs.statSync(path.join(work, "settings.json")).mode & 0o777) === 0o600);
  // a local stand-in neither searches on its own nor brings a search service
  const route = await $(`document.querySelector('[data-testid="search-route"]')?.textContent ?? ''`);
  check("Settings says which way web search goes, and how to set it up when nothing searches", route.startsWith("Web search: no model here can search the web yet") && route.includes("Set up web search"), route);

  // ── a model error in the conversation says what to do ────────────────
  await $(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));true`);
  await sleep(500);
  const send = async (text) => {
    await fill(".ai-input", text);
    await sleep(100);
    await $(`document.querySelector('.ai-send').click();true`);
  };
  await send("first");
  await sleep(2000);
  check("a working profile answers", (await $(`document.querySelector('.ai-scroll')?.textContent ?? ''`)).includes("pong"));
  await send("second");
  // the adapter waits 1 s and then 3 s between its tries before the error surfaces
  await sleep(6500);
  check("a 503 reads as the service's own error, not raw JSON", (await $(`document.querySelector('.ai-error p')?.textContent ?? ''`)) === "The model service had an error of its own.");
  check("with the raw message kept under Details", (await $(`document.querySelector('.ai-error details pre')?.textContent ?? ''`)).includes("503"));
  await press(`document.querySelector('.ai-error') && ${button("Try again")}`);
  await sleep(2500);
  check("Try again sends the message again, and it answers", (await $(`[...document.querySelectorAll('.ai-scroll .turn-ai')].pop()?.textContent ?? ''`)).includes("pong"));

  // the key goes bad later: the conversation points at the settings
  ctx.settings.set({ ...ctx.settings.get(), models: { ...ctx.settings.get().models, profiles: profiles().map((p) => ({ ...p, apiKey: "revoked" })) } });
  await sleep(300);
  await send("third");
  await sleep(2500);
  check("a refused key reads as such", (await $(`[...document.querySelectorAll('.ai-error p')].pop()?.textContent ?? ''`)) === "The model service refused the API key.");
  await press(`[...document.querySelectorAll('.ai-error button')].find((b) => b.textContent?.trim() === 'Open model settings')`);
  await sleep(800);
  check("and opens the model settings", (await $(`[...document.querySelectorAll('.dlg-body .sec-title')].some((n) => n.textContent === 'Models')`)) === true);
  await press(`[...document.querySelectorAll('.profile-row button')].find((b) => b.textContent?.trim() === 'Remove')`);
  await sleep(300);
  check("removing a profile asks first, naming what goes with it", (await $(`document.querySelector('.profile-remove')?.textContent ?? ''`)).includes("API key is deleted") && profiles().length === 1);
  await press(`document.querySelector('.profile-remove .btn-danger')`);
  await sleep(600);
  check("and removes it once confirmed", profiles().length === 0);

  // ── OpenRouter offers its own sign-in beside the key (not clicked: it opens openrouter.ai) ──
  await press(button("+ OpenRouter"));
  await sleep(400);
  const signIn = await $(`document.querySelector('[data-testid="profile-sign-in"]')?.textContent ?? ''`);
  check("OpenRouter's profile form offers its own sign-in", signIn === "Sign in with OpenRouter", signIn);
  await press(button("Cancel"));
  await sleep(300);

  // ── a plugin adds a model provider ───────────────────────────────────
  const acme = path.join(work, "acme");
  fs.mkdirSync(path.join(acme, "dist"), { recursive: true });
  fs.writeFileSync(path.join(acme, "tomrade-plugin.json"), JSON.stringify({ id: "someone/acme", version: "1.0.0", title: "Acme AI", license: "MIT", engines: { sdk: "^0.2.16" }, inject: ["models"] }));
  fs.writeFileSync(
    path.join(acme, "dist/index.js"),
    `export default { [Symbol.for("tomrade.sdk-plugin")]: 1, inject: ["models"], async apply(ctx) {
      await ctx.models.registerProvider({
        id: "acme", title: "Acme AI", baseURL: { default: "https://api.acme.example/v1", editable: false },
        presets: [{ id: "acme", title: "Acme AI", prefer: [/^acme-/] }],
        list: ({ apiKey }) => (apiKey === "acme-key" ? { ok: true, models: ["acme-large"] } : { ok: false, status: 401, detail: "401 invalid api key" }),
        signIn: { title: "Sign in with Acme", run: async () => ({ apiKey: "acme-key" }) },
        build: () => ({ capabilities: { tools: true, streaming: true, json: false }, async *chat() { yield { type: "text", delta: "acme pong" }; yield { type: "stop", reason: "end" }; } })
      });
    } };`
  );
  await ctx.plugins.addFolder(acme);
  await sleep(1500);
  check("a plugin's model provider offers its preset in Settings, with no reload", (await $(`!!${button("+ Acme AI")}`)) === true);
  await press(button("+ Acme AI"));
  await sleep(500);
  await press(`document.querySelector('[data-testid="profile-sign-in"]')`);
  await sleep(800);
  check("its sign-in fills the key", (await $(`document.querySelector('#pfKey')?.value ?? ''`)) === "acme-key");
  await sleep(1500);
  await $(`(() => { const s = document.querySelector('select#pfModel'); if (!s) return false; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'acme-large'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await sleep(1500);
  await press(button("Save profile"));
  await sleep(1500);
  check("its listing picks the model and the save check answers through the plugin", profiles().length === 1 && profiles()[0].provider === "acme" && profiles()[0].model === "acme-large", profiles());
  await $(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));true`);
  await sleep(500);
  await send("fourth");
  await sleep(2000);
  const answered = await $(`[...document.querySelectorAll('.ai-scroll .turn-ai')].pop()?.textContent ?? ''`);
  check("and the conversation answers through it", answered.includes("acme pong"), answered);

  // ── batch delivery is offered on Anthropic's own endpoint only ───────
  // api.anthropic.com answered here: it lists one model and refuses the key, so the save goes through "Save anyway"
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://api.anthropic.com/")) return realFetch(input, init);
    if (url.includes("/models")) return new Response(JSON.stringify({ data: [{ id: "claude-sonnet-4-5", type: "model" }], has_more: false }), { headers: { "content-type": "application/json" } });
    return new Response('{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', { status: 401, headers: { "content-type": "application/json" } });
  };
  const saveAnyway = async () => {
    await press(button("Save profile"));
    await sleep(1500);
    await press(button("Save anyway"));
    await sleep(800);
  };
  const anthropic = () => profiles().find((p) => p.provider === "anthropic");
  const editAnthropic = async () => {
    await press(`[...document.querySelectorAll('.profile-row')].find((r) => r.textContent?.includes('claude-sonnet-4-5'))?.querySelector('button.btn-ghost')`);
    await sleep(500);
  };
  await $(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true, bubbles: true }));true`);
  await sleep(800);
  await press(`[...document.querySelectorAll('.dlg-nav .side-row')].find((r) => r.textContent?.trim() === 'Assistant')`);
  await sleep(500);
  await press(button("+ Anthropic"));
  await sleep(400);
  check("an Anthropic profile on api.anthropic.com offers the Batch API, with its trade-offs", (await $(`document.querySelector('#pfBatch')?.closest('.field')?.textContent ?? ''`)).includes("Half price"));
  await fill("#pfKey", "sk-ant-fake");
  await sleep(1500);
  await $(`(() => { const s = document.querySelector('select#pfModel'); if (!s) return false; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'claude-sonnet-4-5'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await sleep(800);
  await press(`document.querySelector('#pfBatch')`);
  await sleep(100);
  await saveAnyway();
  check("ticking it and saving stores batch: true", anthropic()?.batch === true, anthropic());
  await editAnthropic();
  check("and the form shows it ticked", (await $(`document.querySelector('#pfBatch')?.checked`)) === true);
  await press(`document.querySelector('#pfBatch')`);
  await sleep(100);
  await saveAnyway();
  check("unticking it and saving drops it", !!anthropic() && anthropic().batch !== true, anthropic());
  await editAnthropic();
  await $(`(() => { const s = document.querySelector('#pfProvider'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'openai-compatible'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await sleep(200);
  check("another provider does not offer it", (await $(`!document.querySelector('#pfBatch')`)) === true);
  await press(button("Cancel"));
  await sleep(300);
  ctx.settings.set({ ...ctx.settings.get(), models: { ...ctx.settings.get().models, profiles: profiles().map((p) => (p.provider === "anthropic" ? { ...p, baseURL: "https://proxy.example/anthropic" } : p)) } });
  await sleep(500);
  await editAnthropic();
  check("nor does an Anthropic profile behind a proxy base URL", (await $(`!!document.querySelector('#pfProvider') && !document.querySelector('#pfBatch')`)) === true);
  await press(button("Cancel"));
  globalThis.fetch = realFetch;
  check("harness reached the end", true);
};

app.whenReady().then(async () => {
  try {
    await run();
  } catch (err) {
    console.log("HARNESS ERROR: " + (err && err.stack ? err.stack : String(err)));
    check("harness ran to completion", false);
  }
  endpoint.close();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) console.log("failed: " + failed.map((f) => f.name).join(" | "));
  app.exit(failed.length ? 1 : 0);
});
