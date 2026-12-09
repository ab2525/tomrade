import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { SettingsSectionView } from "@tomradex/settings";
import { useQueryClient } from "@tanstack/react-query";
import { Icon, type IconId } from "~/components/icons";
import { Dialog, DialogBody, DialogFoot, DialogHead } from "~/components/ui/dialog";
import { LanguageSwitch } from "~/components/ui/language-switch";
import { AboutPane } from "./AboutPane";
import { KeybindingsPane } from "./KeybindingsPane";
import { UsagePane } from "./UsagePane";
import { BackgroundPane } from "./BackgroundPane";
import { HubPane } from "./HubPane";
import { AccountPanel } from "./AccountPanel";
import { ConnectionPanel } from "~/components/projects/destination";
import { McpServersPane } from "./McpServersPane";
import { ImPane } from "./ImPane";
import { PluginsPanel } from "./PluginsPanel";
import { AgentAccessSection } from "./settings/AgentAccessSection";
import { AssistantPane } from "./settings/AssistantPane";
import { PlaybooksPane } from "./settings/PlaybooksPane";
import { DevicesPane } from "./settings/DevicesPane";
import { PANE_EXTRAS, PluginPane } from "./settings/PluginPane";
import { ScopeTag } from "./settings/ScopeTag";
import { AppIconSection } from "./settings/AppIconSection";
import { ThemePane, useThemeEditor } from "./settings/ThemePane";
import { WebSearchPane } from "./settings/WebSearchPane";
import { GitNotice } from "~/components/setup/GitNotice";
import { Eyebrow, SectionHead, Tag } from "~/components/ui/atoms";
import { useBackgroundStatus } from "~/lib/background";
import { useI18n, type MessageKey } from "~/lib/i18n";
import { reportAction } from "~/lib/analytics";
import { keys, useHubInfo, useSaveSettings, useSettings, useSettingsSections, useStorageProviders } from "~/lib/queries";
import { useSettingsSheet } from "~/lib/settingsHost";
import { useWebSearchProviders } from "~/lib/web-search";
import { reportError } from "~/lib/toast";

/** Sections drawn somewhere other than this sheet: closedWindow per project, in each project's settings. */
const ELSEWHERE = new Set(["closedWindow"]);

/**
 * A row in the side menu names one capability of the app; the pane it reveals stacks that capability's parts,
 * among them the implementations of it (GitHub under Git, a search provider under Tools).
 */
interface Pane {
  id: string;
  label: string;
  icon: IconId;
  group: "general" | "agents" | "code" | "data" | "plugins" | "about";
  parts: Part[];
}

/** One stretch of a pane. Its id, and any alias, opens Settings on that pane scrolled to it. */
interface Part {
  id: string;
  aliases?: string[];
  render: () => ReactNode;
}

const GROUPS: { id: Pane["group"]; label?: MessageKey }[] = [
  { id: "general", label: "settingsDialog.groupApp" },
  { id: "agents", label: "settingsDialog.groupAgents" },
  { id: "code", label: "settingsDialog.groupCode" },
  { id: "data", label: "settingsDialog.groupData" },
  { id: "plugins", label: "settingsDialog.groupPlugins" },
  { id: "about" }
];

const holds = (pane: Pane, id: string) => pane.id === id || pane.parts.some((p) => p.id === id || p.aliases?.includes(id));

export function SettingsDialog({
  open,
  onOpenChange,
  pane,
  engine
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens on this pane, or on the pane that draws this part or section. Empty leaves the sheet on whichever one it was left showing. */
  pane?: string;
  /** With the assistant pane: the engine row to unfold and bring into view. */
  engine?: string;
}) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const settings = useSettings();
  const hub = useHubInfo();
  const sections = useSettingsSections(locale);
  const save = useSaveSettings({ reportErrors: false });
  const background = useBackgroundStatus();
  const providers = useStorageProviders();
  const searchProviders = useWebSearchProviders();
  // What was asked for: a pane's id, or a part's that the pane holding it scrolls to.
  const [active, setActive] = useState("appearance");
  // Set only by a pane that sends the person to find a plugin; any other way in opens the list unfiltered.
  const [pluginsQuery, setPluginsQuery] = useState<string>();
  const go = (id: string, query?: string) => {
    setPluginsQuery(query);
    setActive(id);
  };
  const themeEditor = useThemeEditor();
  const body = useRef<HTMLDivElement>(null);

  // The palette sends you straight to a pane; ⌘, leaves you on the last one.
  useEffect(() => {
    if (open && pane) go(pane);
    if (open) reportAction("settings", "open", pane || "appearance");
  }, [open, pane]);
  useSettingsSheet(open, go);
  // The section behind a destination's account is storage for its secret, not a form to draw from a schema.
  const claimed = new Set((providers.data ?? []).map((p) => p.settingsSection).filter(Boolean) as string[]);
  // An account a destination signs in with: drawn inside Git, the capability it is a host of.
  const accounts = (providers.data ?? []).filter((p, i, all) => p.connection && p.settingsSection && all.findIndex((o) => o.connection && o.settingsSection === p.settingsSection) === i);
  // A web search provider's own section is drawn with web search, not as a pane of its own.
  const searchSections = (sections.data ?? []).filter((s) => searchProviders.data?.some((p) => p.settings === s.id));
  const inWebSearch = new Set(searchSections.map((s) => s.id));
  const section = (id: string) => sections.data?.find((s) => s.id === id);
  const scopeOf = (id: string) => section(id)?.scope;
  const pluginPane = (section: SettingsSectionView) => (
    <PluginPane
      key={section.id}
      section={section}
      stored={settings.data?.[section.id]}
      onSave={(next) => (settings.data ? save.mutateAsync({ ...settings.data, [section.id]: next }) : Promise.resolve())}
    >
      {PANE_EXTRAS[section.id]?.()}
    </PluginPane>
  );
  // A registered section drawn from its schema, while the plugin that owns it is loaded.
  const sectionParts = (...ids: string[]): Part[] =>
    ids.flatMap((id) => {
      const found = section(id);
      return found ? [{ id, render: () => pluginPane(found) }] : [];
    });
  const when = (on: unknown, part: Part): Part[] => (on ? [part] : []);

  const capabilities: Pane[] = [
    {
      id: "general",
      label: t("settingsDialog.generalLabel"),
      icon: "i-sliders",
      group: "general",
      parts: [
        {
          id: "language",
          render: () => (
            <>
              <SectionHead title={t("settingsDialog.languageLabel")} aside={<ScopeTag scope={scopeOf("language")} />}>
                {t("settingsDialog.languageLede")}
              </SectionHead>
              <div className="row" style={{ gap: "var(--space-3)", flexWrap: "wrap" }}>
                <LanguageSwitch />
                <p className="meta-txt">{t("settingsDialog.languageApplies")}</p>
              </div>
            </>
          )
        },
        ...sectionParts("notifications"),
        // Only in the desktop app, while the background row runs.
        ...when(background.data, { id: "background", render: () => <BackgroundPane scopeTag={<ScopeTag scope="machine" />} /> }),
        ...sectionParts("analytics")
      ]
    },
    {
      id: "appearance",
      label: t("settingsDialog.appearanceLabel"),
      icon: "i-sun",
      group: "general",
      parts: [
        {
          id: "theme",
          aliases: ["themeAutomation", "customThemes", "performanceMode", "unifiedSky"],
          render: () => <ThemePane scope={scopeOf("theme")} performanceScope={scopeOf("performanceMode")} settings={settings} save={save} editor={themeEditor} lead={<AppIconSection />} onLeave={() => onOpenChange(false)} />
        },
        ...sectionParts("pet")
      ]
    },
    {
      id: "keybindings",
      label: t("shortcuts.title"),
      icon: "i-keyboard",
      group: "general",
      // Only while the keybindings row runs: without it there is nowhere to keep a rebinding.
      parts: when(section("keybindings"), {
        id: "keybindings",
        render: () => (settings.data ? <KeybindingsPane settings={settings.data} onSave={(next) => save.mutateAsync(next)} scopeTag={<ScopeTag scope={scopeOf("keybindings")} />} /> : null)
      })
    },
    {
      id: "assistant",
      label: t("settingsDialog.modelsEnginesLabel"),
      icon: "i-panel",
      group: "agents",
      parts: [
        {
          id: "agent",
          // Agents added from the ACP registry are listed among the engines.
          aliases: ["models", "acpRegistry"],
          render: () =>
            settings.data ? (
              <AssistantPane
                scope={scopeOf("agent")}
                settings={settings.data}
                // A profile or an engine override can change what an engine's row shows (readiness, its Model
                // choices) — stale beyond useEngines' own staleTime otherwise, so a save here refreshes it right away.
                onSave={(next) => save.mutate(next, { onSuccess: () => qc.invalidateQueries({ queryKey: keys.agent.engines }), onError: reportError })}
                onFindEngines={() => go("plugins", "engine")}
                focusEngine={open ? engine : undefined}
              />
            ) : null
        },
        // Watching the runs those engines make.
        ...sectionParts("watchdog")
      ]
    },
    {
      id: "playbooks",
      label: t("playbooks.settingsTitle"),
      icon: "i-stack",
      group: "agents",
      parts: [{ id: "playbooks", render: () => (settings.data ? <PlaybooksPane scope={scopeOf("agent")} settings={settings.data} onSave={(next) => save.mutate(next, { onError: reportError })} /> : null) }]
    },
    {
      // What agents can reach beyond the backlog: the web, a shell, MCP servers — and how agents elsewhere reach Tomrade.
      id: "tools",
      label: t("settingsDialog.toolsLabel"),
      icon: "i-plug",
      group: "agents",
      parts: [
        ...when(searchProviders.data, {
          id: "webSearch",
          aliases: [...inWebSearch],
          render: () => (
            <WebSearchPane providers={searchProviders.data ?? []} drawn={inWebSearch} onGo={go}>
              {searchSections.map((s) => (
                <Fragment key={s.id}>
                  <hr className="rule" />
                  {pluginPane(s)}
                </Fragment>
              ))}
            </WebSearchPane>
          )
        }),
        ...sectionParts("shell"),
        // One part for MCP both ways: Tomrade's own server, which agents reach, above the servers Tomrade reaches.
        ...when(section("mcpServers"), { id: "mcpServers", render: () => <><AgentAccessSection /><hr className="rule" /><McpServersPane /></> })
      ]
    },
    {
      id: "im",
      label: t("imSettings.label"),
      icon: "i-send",
      group: "agents",
      parts: when(section("im"), { id: "im", render: () => <ImPane scopeTag={<ScopeTag scope="machine" />} /> })
    },
    { id: "usage", label: t("usage.label"), icon: "i-bars", group: "agents", parts: [{ id: "usage", render: () => <UsagePane onLeave={() => onOpenChange(false)} /> }] },
    {
      // Git, and the hosts that implement it: each account a destination signs in with is a part of this pane.
      id: "git",
      label: t("settingsDialog.gitLabel"),
      icon: "i-branch",
      group: "code",
      parts: [
        {
          id: "gitIntro",
          render: () => (
            <>
              <SectionHead title={t("settingsDialog.gitLabel")}>{t("settingsDialog.gitLede")}</SectionHead>
              <GitNotice />
            </>
          )
        },
        ...accounts.map((provider): Part => {
          const id = provider.settingsSection!;
          const name = section(id)?.title ?? provider.title;
          return {
            id,
            render: () => (
              <>
                <SectionHead title={name} aside={<ScopeTag scope={scopeOf(id)} />}>
                  {t("destination.accountLede", { name })}
                </SectionHead>
                <ConnectionPanel provider={provider} manage />
              </>
            )
          };
        }),
        ...sectionParts("worktrees", "prFeedback", "changeReview")
      ]
    },
    {
      // Where coding sessions run: the terminal an agent is started in, the Terminal window, its recordings.
      id: "terminal",
      label: t("settingsDialog.terminalLabel"),
      icon: "i-terminal",
      group: "code",
      parts: sectionParts("codeLink", "sessions", "terminalIdle", "terminalRecording")
    },
    { id: "files", label: t("settingsDialog.filesNotesLabel"), icon: "i-file", group: "data", parts: sectionParts("files", "notes") },
    // Where everything lives: the Hub folder, its remote, and the cache under it.
    { id: "hub", label: t("settingsDialog.hubLabel"), icon: "i-home", group: "data", parts: [{ id: "hub", render: () => <HubPane /> }] },
    {
      id: "devices",
      label: t("settingsDialog.accountLabel"),
      icon: "i-monitor",
      group: "data",
      parts: [
        // Signing in, passkeys and the account itself, when the Hub syncs through the Tomrade account.
        ...when(hub.data?.cloudEnabled, { id: "account", render: () => <AccountPanel /> }),
        { id: "devicesList", aliases: ["dispatch"], render: () => <DevicesPane onLeave={() => onOpenChange(false)} /> }
      ]
    },
    { id: "about", label: t("about.label"), icon: "i-info", group: "about", parts: [{ id: "about", aliases: ["updates", "onboarding"], render: () => <AboutPane /> }] }
  ];
  const placed = new Set(capabilities.flatMap((p) => p.parts.flatMap((part) => [part.id, ...(part.aliases ?? [])])));
  // A section no capability draws — a plugin's own — keeps a pane of its own under Plugins.
  const pluginSections = (sections.data ?? []).filter((s) => !ELSEWHERE.has(s.id) && !placed.has(s.id) && !claimed.has(s.id));
  const panes: Pane[] = [
    ...capabilities.filter((p) => p.parts.length > 0),
    ...pluginSections.map((s): Pane => ({ id: s.id, label: s.title, icon: "i-plug", group: "plugins", parts: [{ id: s.id, render: () => pluginPane(s) }] })),
    { id: "plugins", label: t("settingsDialog.manageLabel"), icon: "i-plug", group: "plugins", parts: [{ id: "plugins", render: () => <PluginsPanel query={pluginsQuery} onLeave={() => onOpenChange(false)} /> }] }
  ];

  // A plugin switched off takes its pane with it, so the menu falls back rather than emptying the body.
  const current = panes.find((p) => holds(p, active)) ?? panes[0];
  // Asked for one part of a pane: brought into view once drawn.
  const at = active === current.id ? -1 : current.parts.findIndex((p) => p.id === active || p.aliases?.includes(active));
  const focus = at >= 0 ? current.parts[at].id : null;
  useEffect(() => {
    if (focus) body.current?.querySelector(`[data-settings-part="${focus}"]`)?.scrollIntoView({ block: "start" });
  }, [focus, current.id]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} label={t("settingsDialog.dialogLabel")} className="sheet-settings" resizable="settings" movable>
      <DialogHead title={t("settingsDialog.dialogLabel")} aside={<Tag tone="neutral">{t("settingsDialog.localMachine")}</Tag>} />
      <div className="dlg-split">
        <nav className="dlg-nav" aria-label={t("settingsDialog.navAriaLabel")}>
          {GROUPS.map((group) => {
            const rows = panes.filter((p) => p.group === group.id);
            if (!rows.length) return null;
            return (
              <div key={group.id} className="side-group">
                {group.label && <Eyebrow className="side-label">{t(group.label)}</Eyebrow>}
                {rows.map((p) => (
                  <button key={p.id} type="button" className="side-row" data-pane={p.id} aria-current={p.id === current.id} onClick={() => go(p.id)}>
                    <Icon className="ico" name={p.icon} size={14} />
                    <span className="side-name">{p.label}</span>
                  </button>
                ))}
              </div>
            );
          })}
        </nav>
        {/* Keyed so every pane opens at its top, not at the scroll offset of the one before. */}
        <DialogBody key={current.id}>
          <div ref={body}>
            {current.parts.map((part, i) => (
              <Fragment key={part.id}>
                {i > 0 && <hr className="rule" />}
                <div data-settings-part={part.id}>{part.render()}</div>
              </Fragment>
            ))}
          </div>
        </DialogBody>
      </div>
      <DialogFoot>
        <button type="button" className="btn btn-secondary" onClick={() => onOpenChange(false)}>
          {t("common.done")}
        </button>
      </DialogFoot>
    </Dialog>
  );
}
