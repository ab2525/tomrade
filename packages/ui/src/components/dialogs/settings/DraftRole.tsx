import type { ModelsSettings } from "@tomradex/llm";
import { useI18n } from "~/lib/i18n";

/** `models` with one role picked, the other kept. */
export const withRole = (models: ModelsSettings, role: keyof ModelsSettings["roles"], value: string): ModelsSettings => ({ ...models, roles: { ...models.roles, [role]: value } });

/** `models` without profile `id`; a role that named it goes back to "". */
export const withoutProfile = (models: ModelsSettings, id: string): ModelsSettings => ({
  profiles: models.profiles.filter((p) => p.id !== id),
  roles: { ...models.roles, worker: models.roles.worker === id ? "" : models.roles.worker, draft: models.roles.draft === id ? "" : models.roles.draft, advisor: models.roles.advisor === id ? "" : models.roles.advisor }
});

/** Which profile writes batch drafts: only one allowed to batch, since batch needs an API key. Nothing to pick from, nothing to show. */
export function DraftRole({ models, onSave }: { models: ModelsSettings; onSave: (next: ModelsSettings) => void }) {
  const { t } = useI18n();
  const batching = models.profiles.filter((p) => p.batch);
  if (batching.length === 0) return null;
  return (
    <div className="field">
      <label htmlFor="role-draft">{t("settingsDialog.draftRoleLabel")}</label>
      <select id="role-draft" className="input" value={models.roles.draft} onChange={(e) => onSave(withRole(models, "draft", e.target.value))}>
        <option value="">{t("settingsDialog.draftSame")}</option>
        {batching.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title || p.model}
          </option>
        ))}
      </select>
      <span className="meta-txt">{t("settingsDialog.draftRoleHelp")}</span>
    </div>
  );
}

/** Which profile is asked for recommendations: any profile, a stronger one than the worker as a rule. */
export function AdvisorRole({ models, onSave }: { models: ModelsSettings; onSave: (next: ModelsSettings) => void }) {
  const { t } = useI18n();
  if (models.profiles.length === 0) return null;
  return (
    <div className="field">
      <label htmlFor="role-advisor">{t("settingsDialog.advisorRoleLabel")}</label>
      <select id="role-advisor" className="input" value={models.roles.advisor} onChange={(e) => onSave(withRole(models, "advisor", e.target.value))}>
        <option value="">{t("settingsDialog.draftSame")}</option>
        {models.profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title || p.model}
          </option>
        ))}
      </select>
      <span className="meta-txt">{t("settingsDialog.advisorRoleHelp")}</span>
    </div>
  );
}
