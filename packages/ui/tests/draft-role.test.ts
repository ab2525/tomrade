import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ModelsSettings } from "@tomradex/llm";
import { DraftRole, withRole, withoutProfile } from "../src/components/dialogs/settings/DraftRole";

vi.mock("~/lib/i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const models: ModelsSettings = {
  profiles: [
    { id: "cheap", title: "Cheap", provider: "deepseek", apiKey: "k", model: "c" },
    { id: "strong", title: "", provider: "anthropic", apiKey: "k", model: "claude-strong", batch: true }
  ],
  roles: { worker: "cheap", draft: "strong" }
};
const draft = (m: ModelsSettings) => renderToStaticMarkup(createElement(DraftRole, { models: m, onSave: () => {} }));

it("offers the worker and the batch-enabled profiles only, and nothing when no profile batches", () => {
  const html = draft(models);
  expect([...html.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]])).toEqual([["", "settingsDialog.draftSame"], ["strong", "claude-strong"]]);
  expect(html).toContain("settingsDialog.draftRoleHelp");
  expect(draft({ ...models, profiles: [models.profiles[0]!] })).toBe("");
});

it("keeps both roles when one is picked, and resets the role that named a removed profile", () => {
  expect(withRole(models, "worker", "").roles).toEqual({ worker: "", draft: "strong" });
  expect(withRole(models, "draft", "").roles).toEqual({ worker: "cheap", draft: "" });
  expect(withoutProfile(models, "strong")).toEqual({ profiles: [models.profiles[0]], roles: { worker: "cheap", draft: "" } });
  expect(withoutProfile(models, "cheap").roles).toEqual({ worker: "", draft: "strong" });
});
