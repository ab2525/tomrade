import { expect, it } from "vitest";
import { entryActions, type EntryMenuEnv } from "../src/lib/fileMenu";

const env = (over: Partial<EntryMenuEnv> = {}): EntryMenuEnv => ({ many: false, clipboard: false, local: true, notes: true, attachable: true, ...over });
const file = (path: string) => ({ kind: "file" as const, path });
const folder = (path: string) => ({ kind: "dir" as const, path });

it("offers a note its editing and its link beside what every file gets", () => {
  expect(entryActions(file("docs/plan.md"), env())).toEqual([
    ["open", "edit"],
    ["rename", "duplicate", "cut", "copy"],
    ["copyPath", "copyRelativePath", "copyLink"],
    ["reveal", "openDefault", "attach"],
    ["policy"],
    ["delete"]
  ]);
});

it("offers a picture to copy as one, and any other file neither that nor editing", () => {
  expect(entryActions(file("img/logo.PNG"), env())[2]).toEqual(["copyPath", "copyRelativePath", "copyImage"]);
  expect(entryActions(file("data/report.pdf"), env()).slice(0, 3)).toEqual([["open"], ["rename", "duplicate", "cut", "copy"], ["copyPath", "copyRelativePath"]]);
});

it("offers a folder what goes into it, and pasting only when something waits", () => {
  expect(entryActions(folder("docs"), env())).toEqual([
    ["open", "newNote", "newFolder", "addFiles"],
    ["rename", "duplicate", "cut", "copy"],
    ["copyPath", "copyRelativePath"],
    ["reveal"],
    ["policy"],
    ["delete"]
  ]);
  expect(entryActions(folder("docs"), env({ clipboard: true }))[1]).toEqual(["rename", "duplicate", "cut", "copy", "paste"]);
  expect(entryActions(file("a.md"), env({ clipboard: true }))[1]).toEqual(["rename", "duplicate", "cut", "copy"]);
});

it("keeps to what exists: no folder on this machine, notes off, no versions to pin", () => {
  expect(entryActions(file("docs/plan.md"), env({ local: false, notes: false, attachable: false }))).toEqual([
    ["open", "edit"],
    ["rename", "duplicate", "cut", "copy"],
    ["copyRelativePath"],
    ["policy"],
    ["delete"]
  ]);
});

it("offers several checked rows only what applies to all of them", () => {
  expect(entryActions(folder("docs"), env({ many: true, clipboard: true }))).toEqual([["cut", "copy"], ["policy"], ["delete"]]);
});
