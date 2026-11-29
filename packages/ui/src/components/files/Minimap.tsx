import { useEffect, useRef, useState } from "react";
import type { LineNav } from "~/lib/lineNav";

/** One source line of the picture, the ink inside it, and one character cell, in CSS pixels. */
const ROW = 3;
const INK = 2;
const COL = 1.2;
const PAD = 6;
const MIN_SLIDER = 14;

/**
 * Where the picture and its slider sit: a text taller than the strip scrolls
 * under it in step with the view, so the slider travels the whole strip
 * exactly as the view travels the whole text.
 */
export function minimapLayout(total: number, view: { from: number; to: number }, height: number): { offset: number; top: number; height: number; shown: number; fits: boolean } {
  const span = Math.max(0, view.to - view.from);
  const full = total * ROW;
  const shown = Math.min(full, height);
  const slider = Math.min(shown, Math.max(MIN_SLIDER, span * ROW));
  const room = total - span;
  const ratio = room > 0 ? Math.min(1, Math.max(0, view.from / room)) : 0;
  return { offset: ratio * Math.max(0, full - height), top: ratio * (shown - slider), height: slider, shown, fits: span >= total - 0.5 };
}

/** The first line to show when the slider's top is dragged to `top`. */
export function minimapLineAt(total: number, view: { from: number; to: number }, height: number, top: number): number {
  const layout = minimapLayout(total, view, height);
  const travel = layout.shown - layout.height;
  const span = Math.max(0, view.to - view.from);
  return travel > 0 ? Math.min(1, Math.max(0, top / travel)) * Math.max(0, total - span) : 0;
}

/** A line as runs of ink: [start column, length] pairs, a tab four columns and a wide character two. */
export function inkRuns(line: string, max: number): number[] {
  const runs: number[] = [];
  let col = 0;
  let start = -1;
  for (const ch of line) {
    if (col >= max) break;
    const width = ch === "\t" ? 4 : ch.codePointAt(0)! >= 0x2e80 ? 2 : 1;
    const blank = ch === " " || ch === "\t" || ch === "\r";
    if (blank && start >= 0) {
      runs.push(start, col - start);
      start = -1;
    } else if (!blank && start < 0) start = col;
    col += width;
  }
  if (start >= 0) runs.push(start, Math.min(col, max) - start);
  return runs;
}

/**
 * The whole text in a strip beside it, each source line a thin row of ink,
 * with a slider over the part on screen. A click brings that part of the text
 * into view and a drag scrolls it. Nothing is drawn for a text that fits.
 */
export function Minimap({ nav, strong }: { nav: LineNav; strong?: ReadonlySet<number> }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const slider = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(true);
  const strongRef = useRef(strong);
  strongRef.current = strong;
  const redraw = useRef<() => void>(() => undefined);

  useEffect(() => {
    let lines = nav.text().split("\n");
    let runs: (number[] | undefined)[] = [];
    let frame = 0;
    const draw = () => {
      frame = 0;
      const box = wrap.current;
      const cv = canvas.current;
      if (!box || !cv) return;
      const view = nav.visible();
      const total = nav.lines();
      const height = box.clientHeight;
      const layout = minimapLayout(total, view, height);
      setFits(layout.fits);
      if (layout.fits || !height) return;
      if (slider.current) {
        slider.current.style.top = `${layout.top}px`;
        slider.current.style.height = `${layout.height}px`;
      }
      const ratio = window.devicePixelRatio || 1;
      const width = box.clientWidth;
      if (cv.width !== Math.round(width * ratio) || cv.height !== Math.round(height * ratio)) {
        cv.width = Math.round(width * ratio);
        cv.height = Math.round(height * ratio);
      }
      const ctx = cv.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const style = getComputedStyle(cv);
      const ink = style.color;
      const heavy = style.getPropertyValue("--fg").trim() || ink;
      const max = Math.floor((width - PAD * 2) / COL);
      const first = Math.max(0, Math.floor(layout.offset / ROW));
      const lastLine = Math.min(lines.length - 1, Math.ceil((layout.offset + height) / ROW));
      for (let i = first; i <= lastLine; i++) {
        const row = (runs[i] ??= inkRuns(lines[i]!, max));
        if (!row.length) continue;
        const bold = strongRef.current?.has(i);
        ctx.fillStyle = bold ? heavy : ink;
        ctx.globalAlpha = bold ? 0.85 : 0.38;
        const y = i * ROW - layout.offset;
        for (let r = 0; r < row.length; r += 2) ctx.fillRect(PAD + row[r]! * COL, y, Math.max(1, row[r + 1]! * COL), INK);
      }
      ctx.globalAlpha = 1;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    redraw.current = schedule;
    const off = nav.watch((textChanged) => {
      if (textChanged) {
        lines = nav.text().split("\n");
        runs = [];
      }
      schedule();
    });
    const sizes = new ResizeObserver(() => {
      runs = [];
      schedule();
    });
    if (wrap.current) sizes.observe(wrap.current);
    draw();
    return () => {
      off();
      sizes.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [nav]);

  // Headings found after the text was drawn still get their weight.
  useEffect(() => redraw.current(), [strong]);

  const grab = useRef<number | null>(null);
  const dragTo = (clientY: number) => {
    const box = wrap.current;
    if (!box || grab.current === null) return;
    const y = clientY - box.getBoundingClientRect().top;
    nav.reveal(minimapLineAt(nav.lines(), nav.visible(), box.clientHeight, y - grab.current));
  };

  return (
    <div
      ref={wrap}
      className="files-minimap"
      data-testid="files-minimap"
      data-fits={fits || undefined}
      aria-hidden="true"
      onPointerDown={(e) => {
        const box = wrap.current;
        if (!box || e.button !== 0) return;
        e.preventDefault();
        const y = e.clientY - box.getBoundingClientRect().top;
        const layout = minimapLayout(nav.lines(), nav.visible(), box.clientHeight);
        // Taken by the slider, it moves from where it was held; anywhere else, the slider comes to the pointer.
        grab.current = y >= layout.top && y <= layout.top + layout.height ? y - layout.top : layout.height / 2;
        box.setPointerCapture(e.pointerId);
        box.dataset.dragging = "true";
        dragTo(e.clientY);
      }}
      onPointerMove={(e) => dragTo(e.clientY)}
      onPointerUp={(e) => {
        grab.current = null;
        delete wrap.current?.dataset.dragging;
        wrap.current?.releasePointerCapture(e.pointerId);
      }}
      onPointerCancel={() => {
        grab.current = null;
        delete wrap.current?.dataset.dragging;
      }}
      onWheel={(e) => nav.reveal(nav.visible().from + e.deltaY / 20)}
    >
      <canvas ref={canvas} />
      <div ref={slider} className="files-minimap-slider" />
    </div>
  );
}
