import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Service, type Context } from "cordis";
import { expect, it } from "vitest";
import { Settings } from "@tomradex/settings";
import { fresh, settle as ready } from "@tomradex/testkit";
import { Workcheck } from "@tomradex/workcheck";

class StubLlm extends Service {
  static provide = "llm";
  constructor(ctx: Context) { super(ctx, "llm"); }
}

async function boot() {
  const f = await fresh({ plugins: [[Settings, { path: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tomrade-workcheck-")), "settings.json") }], StubLlm, Workcheck] });
  await ready();
  return { p: f.project.id, wc: f.ctx.workcheck, ctx: f.ctx };
}

it("set returns the saved view, announces the change, and a rejected input changes nothing", async () => {
  const { p, wc, ctx } = await boot();
  const changed: string[] = [];
  ctx.on("workcheck/changed", (id) => void changed.push(id));
  const before = wc.view(p);
  expect(before).toMatchObject({ lastOutcome: null, nextAt: null, imPaired: false });
  const view = wc.set(p, { ...before.config, enabled: true, every: 3, propose: false, quiet: null, labels: ["a"] });
  expect(view.config).toMatchObject({ enabled: true, every: 3, propose: false, quiet: null, labels: ["a"] });
  expect(view.nextAt).toBeGreaterThan(Date.now());
  expect(changed).toEqual([p]);
  expect(() => wc.set(p, { ...before.config, every: 25 })).toThrow();
  expect(wc.view(p).config.every).toBe(3);
  expect(wc.set(p, { ...view.config, enabled: false }).nextAt).toBeNull();
});

it("run checks once now and returns how it went", async () => {
  const { p, wc } = await boot();
  const view = await wc.run(p);
  expect(view.lastOutcome).toBe("nothing-new");
});
