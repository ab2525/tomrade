import type { WorkcheckConfig, WorkcheckView } from "@tomradex/workcheck";
import { Icon } from "~/components/icons";
import { SectionHead } from "~/components/ui/atoms";
import { useI18n } from "~/lib/i18n";
import { nextLabel } from "~/lib/templates";
import { useWorkcheck, useWorkcheckActions } from "~/lib/queries/workcheck";
import { errorSpec, useToast } from "~/lib/toast";
import { agoLabel } from "~/lib/domain";
import type { MessageKey } from "~/lib/dicts";

const LAST: Record<string, MessageKey> = {
  sent: "workcheck.lastSent",
  "nothing-new": "workcheck.lastNothingNew",
  silent: "workcheck.lastSilent",
  quiet: "workcheck.lastQuiet",
  failed: "workcheck.lastFailed",
  pending: "workcheck.lastPending",
  dropped: "workcheck.lastDropped"
};
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** A project's workcheck: switch it on and set it up where its routines live. Every control saves at once. */
export function WorkcheckCard({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const query = useWorkcheck(projectId);
  const { set, run } = useWorkcheckActions(projectId);
  const view: WorkcheckView | undefined = query.data;
  if (!view) return null;
  const c = view.config;
  const save = (patch: Partial<WorkcheckConfig>) => set.mutate({ ...c, ...patch }, { onError: (err) => toast(errorSpec(err)) });
  const quiet = c.quiet;
  const lastKey = view.lastOutcome ? LAST[view.lastOutcome] : undefined;

  return (
    <div className="panel workcheck-card" data-testid="workcheck-card">
      <SectionHead title={t("workcheck.title")}>{t("workcheck.description")}</SectionHead>
      <div className="field row">
        <button type="button" className="switch" role="switch" aria-checked={c.enabled} aria-label={t("workcheck.enabled")} onClick={() => save({ enabled: !c.enabled })} />
        <span>{t("workcheck.enabled")}</span>
        <select className="select" aria-label={t("workcheck.enabled")} value={c.every} onChange={(e) => save({ every: Number(e.target.value) })}>
          {range(1, 24).map((n) => (
            <option key={n} value={n}>
              {n === 1 ? t("workcheck.everyOne") : t("workcheck.everyMany", { n })}
            </option>
          ))}
        </select>
      </div>
      <div className="field row">
        <label htmlFor="wcQuiet">{t("workcheck.quiet")}</label>
        <select id="wcQuiet" className="select" value={quiet ? "on" : "off"} onChange={(e) => save({ quiet: e.target.value === "on" ? { from: "22:00", to: "07:00" } : null })}>
          <option value="off">{t("workcheck.quietOff")}</option>
          <option value="on">{t("workcheck.quiet")}</option>
        </select>
        {quiet && (
          <>
            <span>{t("workcheck.quietFrom")}</span>
            <input type="time" className="input" aria-label={t("workcheck.quietFrom")} value={quiet.from} onChange={(e) => e.target.value && save({ quiet: { ...quiet, from: e.target.value } })} />
            <span>{t("workcheck.quietTo")}</span>
            <input type="time" className="input" aria-label={t("workcheck.quietTo")} value={quiet.to} onChange={(e) => e.target.value && save({ quiet: { ...quiet, to: e.target.value } })} />
          </>
        )}
      </div>
      <div className="field row">
        <label htmlFor="wcMode">{t("workcheck.mode")}</label>
        <select id="wcMode" className="select" value={c.propose ? "propose" : "report"} onChange={(e) => save({ propose: e.target.value === "propose" })}>
          <option value="report">{t("workcheck.modeReport")}</option>
          <option value="propose">{t("workcheck.modePropose")}</option>
        </select>
      </div>
      {c.propose && (
        <>
          <div className="field row">
            <label htmlFor="wcMax">{t("workcheck.maxProposals")}</label>
            <select id="wcMax" className="select" value={c.maxProposals} onChange={(e) => save({ maxProposals: Number(e.target.value) })}>
              {range(0, 3).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
          <div className="field row" role="group" aria-label={t("workcheck.mayPropose")}>
            <span>{t("workcheck.mayPropose")}</span>
            {(["backlog", "todo"] as const).map((s) => (
              <label key={s} className="row">
                <input
                  type="checkbox"
                  checked={c.statuses.includes(s)}
                  // at least one status must stay on
                  disabled={c.statuses.includes(s) && c.statuses.length === 1}
                  onChange={(e) => save({ statuses: e.target.checked ? [...c.statuses, s] : c.statuses.filter((x) => x !== s) })}
                />
                {t(s === "backlog" ? "domain.status_backlog" : "domain.status_todo")}
              </label>
            ))}
          </div>
          <div className="field row">
            <label htmlFor="wcPrio">{t("workcheck.minPriority")}</label>
            <select id="wcPrio" className="select" value={c.minPriority} onChange={(e) => save({ minPriority: Number(e.target.value) })}>
              {range(0, 4).map((p) => (
                <option key={p} value={p}>
                  {t(`domain.priority${p}` as MessageKey)}
                </option>
              ))}
            </select>
          </div>
          <div className="field row">
            <label htmlFor="wcLabels">{t("workcheck.labels")}</label>
            <input
              id="wcLabels"
              key={c.labels.join(",")}
              className="input"
              defaultValue={c.labels.join(", ")}
              onBlur={(e) => {
                const labels = e.target.value.split(",").map((l) => l.trim()).filter(Boolean).slice(0, 10);
                if (labels.join(",") !== c.labels.join(",")) save({ labels });
              }}
            />
          </div>
        </>
      )}
      <div className="field row">
        <label htmlFor="wcStale">{t("workcheck.staleDays")}</label>
        <input
          id="wcStale"
          key={c.staleDays}
          type="number"
          min={1}
          max={30}
          className="input"
          defaultValue={c.staleDays}
          onBlur={(e) => {
            const n = Math.min(30, Math.max(1, Math.round(Number(e.target.value)) || c.staleDays));
            if (n !== c.staleDays) save({ staleDays: n });
            else e.target.value = String(n);
          }}
        />
      </div>
      <div className="field row">
        <label htmlFor="wcDelivery">{t("workcheck.delivery")}</label>
        <select id="wcDelivery" className="select" value={c.delivery} onChange={(e) => save({ delivery: e.target.value as WorkcheckConfig["delivery"] })}>
          <option value="batch">{t("workcheck.deliveryBatch")}</option>
          <option value="standard">{t("workcheck.deliveryStandard")}</option>
        </select>
      </div>
      {c.delivery === "batch" && <p className="meta-txt dense">{t("workcheck.batchPrivacy")}</p>}
      <p className="meta-txt dense">{t("workcheck.skipRule")}</p>
      <div className="row">
        <button type="button" className="btn btn-secondary" data-testid="workcheck-run" disabled={run.isPending} onClick={() => run.mutate(undefined, { onError: (err) => toast(errorSpec(err)) })}>
          <Icon name="i-alarm" size={13} /> {t("workcheck.checkNow")}
        </button>
        <span className="meta-txt" data-testid="workcheck-last">
          {lastKey && view.lastCheckAt ? t(lastKey, { time: agoLabel(view.lastCheckAt), detail: view.lastDetail ?? "" }) : t("workcheck.lastNever")}
          {c.enabled && view.nextAt ? ` · ${t("workcheck.next", { time: nextLabel(view.nextAt, locale) })}` : ""}
        </span>
      </div>
      {!view.imPaired && <p className="meta-txt dense">{t("workcheck.noIm")}</p>}
      <p className="meta-txt dense">{t("workcheck.openNote")}</p>
      <p className="meta-txt dense">{t("workcheck.privacyNote")}</p>
    </div>
  );
}
