/**
 * A text on screen, addressed by its source lines: what the minimap and the
 * outline steer by, whether the text shows as itself, rendered, or in an editor.
 * Lines count from 0 and may be fractional (halfway down a wrapped line).
 */
export interface LineNav {
  text: () => string;
  lines: () => number;
  /** The lines at the top and bottom edges of what shows. */
  visible: () => { from: number; to: number };
  /** Brings a line to the top of the view. */
  reveal: (line: number) => void;
  /** Told when the view scrolls or resizes, and with `true` when the text itself changed. */
  watch: (onChange: (textChanged: boolean) => void) => () => void;
}

/** The nearest ancestor that scrolls. */
export function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return null;
}

/** How much of a scroller's top a bar pinned there covers. */
export function pinnedTop(scroller: HTMLElement): number {
  let inset = 0;
  for (const child of scroller.children) {
    if (getComputedStyle(child).position === "sticky") inset = Math.max(inset, (child as HTMLElement).offsetHeight);
  }
  return inset;
}

/** Scroll and size changes of a scroller and what it holds, as one signal. */
export function watchScroller(scroller: HTMLElement, content: HTMLElement, onChange: () => void): () => void {
  scroller.addEventListener("scroll", onChange, { passive: true });
  const sizes = new ResizeObserver(onChange);
  sizes.observe(scroller);
  sizes.observe(content);
  return () => {
    scroller.removeEventListener("scroll", onChange);
    sizes.disconnect();
  };
}

/**
 * A text drawn as DOM, steered by the elements that say which source line they
 * start on (`data-line`, counted from 1): between two of them a line is found
 * by proportion, and inside a run of plain text exactly. With no such element
 * the whole of `root` stands for the whole text.
 */
export function domLineNav(root: HTMLElement, text: string): LineNav | null {
  const scroller = scrollParent(root);
  if (!scroller) return null;
  let total = 1;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) total++;

  /** Marked elements in order, read fresh: a rendering replaces them without telling anyone. */
  const marks = (): { line: number; el: HTMLElement }[] => {
    const found = [...root.querySelectorAll<HTMLElement>("[data-line]")].map((el) => ({ line: Number(el.dataset.line) - 1, el }));
    return found.length ? found : [{ line: 0, el: root }];
  };
  /** Where mark `k` starts on screen; one past the last is the end of the text. */
  const topOf = (list: { el: HTMLElement }[], k: number): number => (k < list.length ? list[k]!.el.getBoundingClientRect().top : root.getBoundingClientRect().bottom);
  const lineOf = (list: { line: number }[], k: number): number => (k < list.length ? list[k]!.line : total);
  /** The last mark for which `before` holds; they hold for a prefix. */
  const last = (count: number, before: (k: number) => boolean): number => {
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (before(mid)) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  const lineAt = (y: number): number => {
    const list = marks();
    const k = last(list.length, (i) => topOf(list, i) <= y);
    const top = topOf(list, k);
    if (y <= top) return list[k]!.line;
    const next = topOf(list, k + 1);
    const part = Math.min(1, (y - top) / Math.max(1, next - top));
    return Math.min(total, list[k]!.line + part * (lineOf(list, k + 1) - list[k]!.line));
  };

  const yOf = (line: number): number => {
    const list = marks();
    const k = last(list.length, (i) => list[i]!.line <= line);
    const { el, line: start } = list[k]!;
    const node = el.firstChild;
    // A run of plain text knows where each of its lines is.
    if (root.tagName === "PRE" && node instanceof Text && el.childNodes.length === 1) {
      let offset = 0;
      for (let n = Math.floor(line) - start; n > 0 && offset >= 0; n--) offset = node.data.indexOf("\n", offset) + 1 || -1;
      if (offset >= 0 && offset < node.data.length) {
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const rect = range.getClientRects()[0];
        if (rect) return rect.top;
      }
    }
    const top = topOf(list, k);
    const span = lineOf(list, k + 1) - start;
    return top + (span > 0 ? (Math.max(0, line - start) / span) * (topOf(list, k + 1) - top) : 0);
  };

  const edge = () => scroller.getBoundingClientRect().top + pinnedTop(scroller);
  return {
    text: () => text,
    lines: () => total,
    visible: () => ({ from: lineAt(edge()), to: lineAt(scroller.getBoundingClientRect().bottom) }),
    reveal: (line) => {
      scroller.scrollTop += yOf(Math.min(total, Math.max(0, line))) - edge();
    },
    watch: (onChange) => watchScroller(scroller, root, () => onChange(false))
  };
}
