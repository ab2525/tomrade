import { expect, it } from "vitest";
import { inkRuns, minimapLayout, minimapLineAt } from "../src/components/files/Minimap";

it("draws nothing for a text that is all on screen", () => {
  expect(minimapLayout(40, { from: 0, to: 40 }, 600).fits).toBe(true);
  expect(minimapLayout(400, { from: 0, to: 40 }, 600).fits).toBe(false);
});

it("puts the slider over the lines on screen while the whole picture fits the strip", () => {
  // 100 lines at 3px are 300px of a 600px strip: nothing scrolls, the slider is the 20 lines shown
  expect(minimapLayout(100, { from: 40, to: 60 }, 600)).toMatchObject({ offset: 0, top: 120, height: 60, shown: 300 });
});

it("scrolls a picture taller than the strip so the slider reaches both ends with the text", () => {
  // 1000 lines are 3000px in a 600px strip
  expect(minimapLayout(1000, { from: 0, to: 50 }, 600)).toMatchObject({ offset: 0, top: 0, height: 150 });
  const end = minimapLayout(1000, { from: 950, to: 1000 }, 600);
  expect(end).toMatchObject({ offset: 2400, top: 450 });
  // the slider still lies over its own lines: line 950 is drawn at 950*3 - 2400
  expect(950 * 3 - end.offset).toBe(end.top);
});

it("turns a dragged slider back into the line it now starts on", () => {
  const view = { from: 300, to: 350 };
  const { top } = minimapLayout(1000, view, 600);
  expect(minimapLineAt(1000, view, 600, top)).toBeCloseTo(300);
  expect(minimapLineAt(1000, view, 600, -40)).toBe(0);
  expect(minimapLineAt(1000, view, 600, 9999)).toBe(950);
});

it("reads a line as runs of ink: indentation and gaps are blank, a tab is four cells, a wide character two", () => {
  expect(inkRuns("  const a = 1;", 60)).toEqual([2, 5, 8, 1, 10, 1, 12, 2]);
  expect(inkRuns("\tx", 60)).toEqual([4, 1]);
  expect(inkRuns("目录 a", 60)).toEqual([0, 4, 5, 1]);
  expect(inkRuns("abcdefghij", 4)).toEqual([0, 4]);
  expect(inkRuns("   ", 60)).toEqual([]);
});
