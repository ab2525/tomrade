import { useEffect, useMemo, useRef, type ReactNode } from "react";
import type { Item } from "@tomradex/domain";
import { Icon } from "~/components/icons";
import { IssueBodyText } from "~/components/onDemand";
import { PriorityGlyph, Spacer, StatusMark, Tag } from "~/components/ui/atoms";
import { PRIORITY_LABEL, STATUS } from "~/lib/domain";
import { useI18n } from "~/lib/i18n";

/**
 * One ticket read beside the plan: what it says and what it is tied to, with its settings for the run a line above them.
 * It reads the tickets the plan already holds, and writes nothing to them.
 */
export function PlanInspector({ item, items, note, onInspect, onOpenIssue, onClose, children }: { item: Item; items: readonly Item[]; note: string | null; onInspect: (id: string) => void; onOpenIssue?: (id: string) => void; onClose: () => void; children?: ReactNode }) {
  const { t } = useI18n();
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  // under the graph in a narrow sheet, it can open below the fold
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.scrollIntoView({ block: "nearest" });
  }, [item.id]);
  const ties = [
    { label: t("detailPane.fieldBlockedBy"), list: item.blockedBy.flatMap((id) => byId.get(id) ?? []) },
    { label: t("detailPane.fieldBlocks"), list: item.blocks.flatMap((id) => byId.get(id) ?? []) }
  ];
  return (
    <aside ref={panel} className="plan-inspector" data-testid="plan-inspector" data-key={item.key} aria-label={`${item.key} — ${item.title}`}>
      <div className="plan-config-head">
        <span className="card-id">{item.key}</span>
        <Spacer />
        {onOpenIssue && <button type="button" className="tlink" data-testid="plan-inspector-open" onClick={() => onOpenIssue(item.id)}>{t("nightShift.openTicket")}</button>}
        <button type="button" className="btn btn-icon" aria-label={t("common.close")} title={t("common.close")} data-testid="plan-inspector-close" onClick={onClose}><Icon name="i-close" size={13} /></button>
      </div>
      <h3 className="plan-inspector-title">{item.title}</h3>
      <div className="plan-inspector-facts">
        <span><StatusMark status={item.status} /> {STATUS[item.status].label}</span>
        {item.priority > 0 && <span><PriorityGlyph priority={item.priority} /> {PRIORITY_LABEL[item.priority]}</span>}
        {item.labels.map((label) => <Tag key={label} tone="faint">{label}</Tag>)}
      </div>
      {note && <p className="meta-txt" data-testid="plan-inspector-note">{note}</p>}
      {children}
      {ties.map(({ label, list }) => list.length > 0 && (
        <div className="plan-inspector-ties" key={label}>
          <span className="meta-txt">{label}</span>
          {list.map((other) => (
            <button type="button" className="plan-inspector-tie" key={other.id} data-testid="plan-inspector-tie" title={other.title} onClick={() => onInspect(other.id)}>
              <StatusMark status={other.status} /> <span className="num">{other.key}</span> <span>{other.title}</span>
            </button>
          ))}
        </div>
      ))}
      {item.body?.trim() ? <IssueBodyText projectId={item.projectId} text={item.body} /> : <p className="meta-txt">{t("nightShift.noBody")}</p>}
    </aside>
  );
}
