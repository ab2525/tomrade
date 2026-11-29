import { expect, it } from "vitest";
import { activeHeading, markdownOutline, outlineOf } from "../src/lib/outline";

it("lists a note's headings with their depth and the line each starts on", () => {
  const text = ["# Launch plan", "", "Intro.", "", "## Goals", "", "### Q1 **targets**", "text", "## [Risks](risks.md) ##"].join("\n");
  expect(markdownOutline(text)).toEqual([
    { level: 1, text: "Launch plan", line: 0 },
    { level: 2, text: "Goals", line: 4 },
    { level: 3, text: "Q1 targets", line: 6 },
    { level: 2, text: "Risks", line: 8 }
  ]);
});

it("reads an underlined heading, and not a rule or a list above one", () => {
  const text = ["Title", "=====", "", "Section", "---", "", "- item", "---", "", "---"].join("\n");
  expect(markdownOutline(text)).toEqual([
    { level: 1, text: "Title", line: 0 },
    { level: 2, text: "Section", line: 3 }
  ]);
});

it("leaves out what only looks like a heading: code, front matter, a tag", () => {
  const text = ["---", "title: x", "# not this", "---", "#tag is a tag", "```sh", "# a comment", "```", "~~~~", "## nor this", "```", "~~~~", "# Real", "    # indented code"].join("\n");
  expect(markdownOutline(text)).toEqual([{ level: 1, text: "Real", line: 12 }]);
});

it("names a heading by its words: a wiki link by its alias, code and emphasis without their marks", () => {
  expect(markdownOutline("## See [[plan|the plan]] and `code` in snake_case_name\r\n# C# guide").map((e) => e.text)).toEqual(["See the plan and code in snake_case_name", "C# guide"]);
});

it("has an outline only for markdown", () => {
  expect(outlineOf("text/plain", "# Title")).toEqual([]);
  expect(outlineOf("text/markdown", "# Title")).toHaveLength(1);
});

it("marks the heading being read, and the last one once the end is on screen", () => {
  const entries = markdownOutline(["# A", "", "## B", "", "text", "", "## C"].join("\n"));
  expect(activeHeading(entries, { from: 0, to: 3 }, 7)).toBe(0);
  expect(activeHeading(entries, { from: 1.4, to: 4 }, 7)).toBe(0);
  expect(activeHeading(entries, { from: 1.6, to: 4 }, 7)).toBe(1);
  expect(activeHeading(entries, { from: 3, to: 7 }, 7)).toBe(2);
  expect(activeHeading(markdownOutline("text\n\n# Late"), { from: 0, to: 1 }, 3)).toBe(-1);
});
