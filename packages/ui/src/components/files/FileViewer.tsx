import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { FileContent } from "@tomradex/files";
import { Spacer } from "~/components/ui/atoms";
import { formatSize, isRenderable } from "~/lib/files";
import { useI18n } from "~/lib/i18n";
import { domLineNav, type LineNav } from "~/lib/lineNav";
import { decodeHref } from "@tomradex/notes/syntax";
import { renderMarkdown, type LinkResolver } from "~/lib/markdown";
import { openExternal } from "~/lib/shell";

/** How a note's links behave: which resolve, where a click goes, what a tag does. */
export interface NoteLinking {
  resolve: LinkResolver;
  open: (target: string, kind: "wiki" | "markdown") => void;
  tag: (tag: string) => void;
  /** A picture of the store as something an <img> can show, or null. */
  image: (path: string) => Promise<string | null>;
}

/** Its network is images and styles only; scripts run inside the sandboxed, origin-isolated frame, same policy as AgentMedia. */
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; img-src data: https:; style-src 'unsafe-inline' https:; font-src data: https:">`;

const framed = (html: string): string => (/<head[\s>]/i.test(html) ? html.replace(/<head([^>]*)>/i, `<head$1>${CSP}`) : `${CSP}${html}`);

/** The pictures the HTML wants that are not drawn yet, and the HTML with the ones that are. */
function withImages(html: string, images: Record<string, string>): { html: string; wanted: string[] } {
  if (!html.includes("data-file=")) return { html, wanted: [] };
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const wanted = new Set<string>();
  for (const img of tpl.content.querySelectorAll<HTMLImageElement>("img[data-file]")) {
    const src = images[img.dataset.file!];
    if (src) img.src = src;
    else wanted.add(img.dataset.file!);
  }
  return { html: tpl.innerHTML, wanted: [...wanted] };
}

/** How many lines of plain text share one element: enough of them to find a line's place on screen quickly. */
const TEXT_RUN = 50;

/** Offers the text under `root` to whoever steers by its lines, for as long as it shows. */
function useLineNav(root: RefObject<HTMLElement | null>, text: string, onNav: ((nav: LineNav | null) => void) | undefined): void {
  useEffect(() => {
    const nav = onNav && root.current ? domLineNav(root.current, text) : null;
    if (!onNav || !nav) return;
    onNav(nav);
    return () => onNav(null);
  }, [root, text, onNav]);
}

/** Plain text, in runs that each say which line they start on. */
function PlainText({ text, onNav }: { text: string; onNav?: (nav: LineNav | null) => void }) {
  const root = useRef<HTMLPreElement>(null);
  const runs = useMemo(() => {
    const lines = text.split("\n");
    const out: { line: number; text: string }[] = [];
    for (let i = 0; i < lines.length; i += TEXT_RUN) out.push({ line: i + 1, text: lines.slice(i, i + TEXT_RUN).join("\n") + (i + TEXT_RUN < lines.length ? "\n" : "") });
    return out;
  }, [text]);
  useLineNav(root, text, onNav);
  return (
    <pre ref={root} className="text-view">
      {runs.map((run) => (
        <span key={run.line} data-line={run.line}>
          {run.text}
        </span>
      ))}
    </pre>
  );
}

function Markdown({ text, linking, lines, onNav }: { text: string; linking?: NoteLinking; lines?: boolean; onNav?: (nav: LineNav | null) => void }) {
  const root = useRef<HTMLElement>(null);
  useLineNav(root, text, onNav);
  // Inline HTML in the markdown goes through the same sanitizer as the rendered tree.
  const base = useMemo(() => renderMarkdown(text, linking?.resolve, { lines }), [text, linking?.resolve, lines]);
  const [images, setImages] = useState<Record<string, string>>({});
  const { html, wanted } = useMemo(() => withImages(base, images), [base, images]);
  const image = useRef(linking?.image);
  image.current = linking?.image;
  // Keyed by content, so an unchanged list of paths never asks twice.
  const wantedKey = JSON.stringify(wanted);
  useEffect(() => {
    let live = true;
    for (const path of JSON.parse(wantedKey) as string[]) {
      void image.current?.(path).then((src) => {
        if (live && src) setImages((prev) => ({ ...prev, [path]: src }));
      });
    }
    return () => {
      live = false;
    };
  }, [wantedKey]);
  return (
    <article
      ref={root}
      className="md-view body-prose"
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const anchor = (e.target as HTMLElement).closest("a");
        if (!anchor) return;
        e.preventDefault();
        if (anchor.dataset.tag) return linking?.tag(anchor.dataset.tag);
        if (anchor.classList.contains("wikilink")) return linking?.open(anchor.dataset.target ?? "", "wiki");
        const href = anchor.getAttribute("href") ?? "";
        if (/^https?:\/\//i.test(href)) openExternal(href);
        else if (href && !href.startsWith("#") && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
          linking?.open(decodeHref(href.split("#")[0]!), "markdown");
        }
      }}
    />
  );
}

/**
 * Reads a file the way its kind asks: markdown rendered with its links live,
 * HTML in a sandbox, SVG and images as pictures, everything else as text —
 * with a switch to the source where rendering hides it, unless the screen
 * around it offers editing instead (`switch={false}`). `lines` tags markdown
 * blocks with their source lines, for a preview that follows an editor; `onNav`
 * is handed the text by its lines while it shows as text or as markdown, and
 * null for a kind that has no lines to steer by.
 */
export function FileViewer({
  content,
  linking,
  switch: showSwitch = true,
  lines,
  onNav
}: {
  content: FileContent;
  linking?: NoteLinking;
  switch?: boolean;
  lines?: boolean;
  onNav?: (nav: LineNav | null) => void;
}) {
  const { t } = useI18n();
  const [source, setSource] = useState(false);
  const renderable = isRenderable(content);
  const body = (() => {
    if (content.encoding === "utf8") {
      if (renderable && (!source || !showSwitch)) {
        if (content.mime === "text/markdown") return <Markdown text={content.body} linking={linking} lines={lines || !!onNav} onNav={onNav} />;
        if (content.mime === "text/html") return <iframe className="html-view" sandbox="allow-scripts" srcDoc={framed(content.body)} title={content.name} />;
        return <img className="image-view" src={`data:image/svg+xml;utf8,${encodeURIComponent(content.body)}`} alt={content.name} />;
      }
      return <PlainText text={content.body} onNav={onNav} />;
    }
    if (content.mime.startsWith("image/") && content.body) return <img className="image-view" src={`data:${content.mime};base64,${content.body}`} alt={content.name} />;
    return (
      <div className="files-empty">
        <p className="meta-txt">{t("files.previewUnavailable")}</p>
        <p className="meta-txt num">
          {content.mime} · {formatSize(content.size)}
        </p>
      </div>
    );
  })();
  return (
    <div className="file-view" data-mime={content.mime} data-testid="file-view">
      {((renderable && showSwitch) || content.truncated) && (
        <div className="row file-view-bar">
          {content.truncated && <span className="meta-txt">{t("files.truncated")}</span>}
          <Spacer />
          {renderable && showSwitch && (
            <div className="seg quiet" role="group">
              <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>
                {t("files.showRendered")}
              </button>
              <button type="button" aria-pressed={source} onClick={() => setSource(true)}>
                {t("files.showSource")}
              </button>
            </div>
          )}
        </div>
      )}
      {body}
    </div>
  );
}
