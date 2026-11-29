/** One heading of a file's outline: what it says, how deep it sits, and the source line it starts on (from 0). */
export interface OutlineEntry {
  level: number;
  text: string;
  line: number;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
/** A line that cannot be the text of an underlined heading: a list item, a quote, a table row, a rule, indented code. */
const NOT_PARAGRAPH = /^ {0,3}(?:[-*+][ \t]|\d+[.)][ \t]|>|\||(?:[-*_][ \t]*){3,}$)|^(?: {4}|\t)/;

/** A heading as its words: the marks that draw it bold, linked or as code taken off. */
function plain(text: string): string {
  return text
    .replace(/!?\[\[([^[\]|]*)(?:\|([^[\]]*))?\]\]/g, (_whole, target: string, alias?: string) => alias || target)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_]([^*_]+)[*_](?=$|[\s).,;:!?])/g, "$1$2")
    .replace(/\\([\\`*_{}[\]()#+\-.!|~])/g, "$1")
    .trim();
}

/**
 * The headings of a markdown text, in order. Read line by line rather than
 * with the renderer's parser, so the screen that lists them does not load it:
 * `#` headings and underlined ones, never inside a fenced block or the front matter.
 */
export function markdownOutline(text: string): OutlineEntry[] {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  const out: OutlineEntry[] = [];
  let fence: string | null = null;
  let i = 0;
  if (/^---[ \t]*$/.test(lines[0] ?? "")) {
    const end = lines.findIndex((line, n) => n > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line));
    if (end > 0) i = end + 1;
  }
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const mark = FENCE.exec(line);
    if (fence) {
      if (mark && mark[1]![0] === fence[0] && mark[1]!.length >= fence.length && !line.slice(mark[0].length).trim()) fence = null;
      continue;
    }
    if (mark) {
      fence = mark[1]!;
      continue;
    }
    const atx = ATX.exec(line);
    if (atx) {
      const words = plain(atx[2] ?? "");
      if (words) out.push({ level: atx[1]!.length, text: words, line: i });
      continue;
    }
    const under = SETEXT.exec(lines[i + 1] ?? "");
    if (under && line.trim() && !NOT_PARAGRAPH.test(line) && !SETEXT.test(line)) {
      const words = plain(line);
      if (words) out.push({ level: under[1]![0] === "=" ? 1 : 2, text: words, line: i });
      i++;
    }
  }
  return out;
}

/** The outline of a file by its kind; empty for a kind that has none. */
export const outlineOf = (mime: string, text: string): OutlineEntry[] => (mime === "text/markdown" ? markdownOutline(text) : []);

/**
 * The heading a reader is under: the last one at or above the top of what
 * shows — or the last one of all once the end is on screen, since the final
 * headings of a text can never reach the top. -1 above the first heading.
 */
export function activeHeading(entries: readonly OutlineEntry[], view: { from: number; to: number }, lines: number): number {
  if (!entries.length) return -1;
  if (view.from > 0 && view.to >= lines - 0.01) return entries.length - 1;
  let at = -1;
  for (let i = 0; i < entries.length && entries[i]!.line <= view.from + 0.5; i++) at = i;
  return at;
}
