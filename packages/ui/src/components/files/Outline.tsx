import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "~/components/icons";
import { Eyebrow } from "~/components/ui/atoms";
import { Menu, MenuOutlineItem } from "~/components/ui/menu";
import { useI18n } from "~/lib/i18n";
import type { LineNav } from "~/lib/lineNav";
import { activeHeading, type OutlineEntry } from "~/lib/outline";

/** How long the text rests after a keystroke before its outline is read again. */
const READ_AFTER_MS = 300;

/** The text a view steers by, kept up with an editor's typing once it pauses. */
export function useNavText(nav: LineNav | null): string {
  const store = useMemo(() => {
    let text = nav?.text() ?? "";
    return {
      get: () => text,
      subscribe: (notify: () => void) => {
        if (!nav) return () => undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const off = nav.watch((textChanged) => {
          if (!textChanged) return;
          clearTimeout(timer);
          timer = setTimeout(() => {
            text = nav.text();
            notify();
          }, READ_AFTER_MS);
        });
        return () => {
          off();
          clearTimeout(timer);
        };
      }
    };
  }, [nav]);
  return useSyncExternalStore(store.subscribe, store.get);
}

/** Which heading is being read, kept up as the text scrolls. */
function useActiveHeading(nav: LineNav, entries: OutlineEntry[]): number {
  const [active, setActive] = useState(-1);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      setActive(activeHeading(entries, nav.visible(), nav.lines()));
    };
    const off = nav.watch(() => {
      if (!frame) frame = requestAnimationFrame(update);
    });
    update();
    return () => {
      off();
      cancelAnimationFrame(frame);
    };
  }, [nav, entries]);
  return active;
}

const topLevel = (entries: OutlineEntry[]): number => entries.reduce((top, entry) => Math.min(top, entry.level), 6);

/** The same list behind a button, for a screen too narrow for the rail that holds it. */
export function OutlineMenu({ nav, entries }: { nav: LineNav; entries: OutlineEntry[] }) {
  const { t } = useI18n();
  const active = useActiveHeading(nav, entries);
  const top = topLevel(entries);
  return (
    <Menu
      label={t("files.outline")}
      align="end"
      trigger={
        <button type="button" className="btn btn-icon files-outline-toggle" data-tip={t("files.outline")} data-tip-side="left" aria-label={t("files.outline")}>
          <Icon name="i-stack" size={14} />
        </button>
      }
    >
      {entries.map((entry, i) => (
        <MenuOutlineItem key={`${entry.line}:${entry.text}`} name={entry.text} depth={entry.level - top} current={i === active} onSelect={() => nav.reveal(entry.line)} />
      ))}
    </Menu>
  );
}

/** A file's headings as a list to jump by; the one being read is marked, and kept in sight of a long list. */
export function Outline({ nav, entries }: { nav: LineNav; entries: OutlineEntry[] }) {
  const { t } = useI18n();
  const active = useActiveHeading(nav, entries);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const top = topLevel(entries);
  return (
    <nav className="files-rail-part is-outline" aria-label={t("files.outline")} data-testid="files-outline">
      <Eyebrow>{t("files.outline")}</Eyebrow>
      <div ref={list} className="outline-list">
        {entries.map((entry, i) => (
          <button
            key={`${entry.line}:${entry.text}`}
            type="button"
            className="outline-row"
            data-line={entry.line}
            style={{ ["--depth" as string]: entry.level - top }}
            aria-current={i === active ? "location" : undefined}
            title={entry.text}
            onClick={() => nav.reveal(entry.line)}
          >
            {entry.text}
          </button>
        ))}
      </div>
    </nav>
  );
}
