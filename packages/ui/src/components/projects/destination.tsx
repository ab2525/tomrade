import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ConnectionState, StorageProviderView } from "@tomradex/storage";
import { Icon } from "~/components/icons";
import { Tag } from "~/components/ui/atoms";
import { logQuietly } from "~/lib/api";
import { useI18n } from "~/lib/i18n";
import { keys, useBrowseStorage, useConnectStorage, useDisconnectStorage, useDraftStorage, useSignInStorage, useStorageConnection } from "~/lib/queries";
import { openExternal } from "~/lib/shell";
import { openSettingsPane } from "~/lib/settingsHost";
import { PlainSecretNote } from "~/components/ui/PlainSecretNote";
import { readableError, useToast } from "~/lib/toast";
import { isCommitKey } from "~/lib/keys";

/** The words of a failure, without the IPC wrapper or the class name. */
export const message = (error: unknown): string => readableError(error);

/** What the panels below need of a remote's description; storage providers and files backends both have it. */
export type RemoteProviderView = Pick<StorageProviderView, "id" | "title" | "connection" | "browsable" | "creatable" | "settingsSection">;

/**
 * The hooks behind a remote's account and candidates. Storage and Files each
 * have their own channels, so the panels take theirs from here rather than
 * knowing which registry they are drawing for.
 */
export interface RemoteApi {
  useConnection: (providerId: string | undefined) => { data?: ConnectionState };
  useConnect: () => { isPending: boolean; mutate: (args: { providerId: string; secret: string }, opts?: { onSuccess?: (next: ConnectionState) => void; onError?: (error: Error) => void }) => void };
  useSignIn: () => { isPending: boolean; mutate: (providerId: string, opts?: { onSuccess?: (next: ConnectionState) => void; onError?: (error: Error) => void }) => void };
  useDisconnect: () => { isPending: boolean; mutate: (providerId: string, opts?: { onSuccess?: () => void }) => void };
  useBrowse: () => { isPending: boolean; data?: unknown; mutate: (providerId: string, opts?: { onError?: (error: Error) => void }) => void };
  useDraft: () => { isPending: boolean; mutate: (args: { providerId: string; name: string }, opts?: { onSuccess?: (config: unknown) => void; onError?: (error: Error) => void }) => void };
}

const storageRemoteApi: RemoteApi = {
  useConnection: useStorageConnection,
  useConnect: useConnectStorage,
  useSignIn: useSignInStorage,
  useDisconnect: useDisconnectStorage,
  useBrowse: useBrowseStorage,
  useDraft: useDraftStorage
};

// Two panels can watch one sign-in land — the account's page over the screen that linked to it — and it is announced once.
let landed: { account: string | null; at: number } = { account: null, at: 0 };

/**
 * The account a destination needs, asked for where it is needed. One account
 * serves every project, so the provider keeps it per machine, and Settings has
 * its page: there (`manage`) the account or the way in is changed without
 * disconnecting first, and every other panel links to it once connected. A
 * provider that can sign in through the browser offers that first; its secret
 * stays as the way in when signing in does not work.
 */
export function ConnectionPanel({ provider, api = storageRemoteApi, manage = false }: { provider: RemoteProviderView; api?: RemoteApi; manage?: boolean }) {
  const { t, tx } = useI18n();
  const state = api.useConnection(provider.id);
  const connect = api.useConnect();
  const signIn = api.useSignIn();
  const disconnect = api.useDisconnect();
  const toast = useToast();
  const qc = useQueryClient();
  const [secret, setSecret] = useState("");
  const [withSecret, setWithSecret] = useState(false);
  /** On the account's page: the secret field, opened over a connected account. */
  const [replacing, setReplacing] = useState(false);
  const prompt = provider.connection;
  const pending = state.data?.pending;
  const connected = !!state.data?.connected;
  const account = connected ? `${state.data?.via ?? ""} ${state.data?.label ?? ""}` : null;

  // One account serves everything, so a change to it is news to every screen that asked about it.
  const changed = () => {
    for (const key of [keys.storage, keys.files.root, keys.codeLink.root, ["inbox"], ["buildPage"], keys.community.account]) void qc.invalidateQueries({ queryKey: key });
  };

  // A sign-in that lands while the panel waits: say so, and let every other panel asking about accounts see it.
  // Only the pending edges count; the toast and the client are not reasons to run again.
  const waiting = useRef<{ was: string | null } | null>(null);
  useEffect(() => {
    if (pending) waiting.current ??= { was: account };
    else if (waiting.current) {
      // Called off over a connected account, nothing changed and there is nothing to announce.
      if (connected && account !== waiting.current.was && !(landed.account === account && Date.now() - landed.at < 5_000)) {
        landed = { account, at: Date.now() };
        toast({ body: t("destination.connectedToast", { label: state.data?.label ?? "" }) });
      }
      waiting.current = null;
      changed();
    }
  }, [pending, account]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!prompt) return null;

  const submit = () => {
    if (!secret.trim() || connect.isPending) return;
    connect.mutate(
      { providerId: provider.id, secret },
      {
        onSuccess: (next) => {
          setSecret("");
          if (next.connected) {
            setReplacing(false);
            changed();
          }
          toast({ body: next.connected ? t("destination.connectedToast", { label: next.label ?? "" }) : (next.detail ?? t("destination.notAccepted")) });
        },
        onError: (error) => toast({ body: message(error) })
      }
    );
  };

  const copy = (code: string) => void navigator.clipboard?.writeText(code).catch(logQuietly("clipboard"));
  const startSignIn = () =>
    signIn.mutate(provider.id, {
      onSuccess: (next) => {
        if (!next.pending) return;
        setReplacing(false);
        copy(next.pending.code);
        openExternal(next.pending.url);
      },
      onError: (error) => toast({ body: message(error) })
    });

  const secretField = (
    <div className="field">
      <label htmlFor="stgSecret">{prompt.label}</label>
      <div className="row" style={{ gap: "var(--space-2)" }}>
        <input
          id="stgSecret"
          className="input num"
          type="password"
          style={{ flex: 1 }}
          autoComplete="off"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          onKeyDown={(e) => {
            if (isCommitKey(e)) submit();
          }}
        />
        <button type="button" className="btn btn-secondary" disabled={!secret.trim() || connect.isPending} onClick={submit}>
          {connect.isPending ? t("destination.connecting") : t("destination.connect")}
        </button>
      </div>
      {prompt.help && <span className="meta-txt">{prompt.help}</span>}
      <PlainSecretNote />
    </div>
  );
  const getSecret = prompt.url && (
    <button type="button" className="btn btn-ghost" onClick={() => openExternal(prompt.url!)}>
      <Icon name="i-plug" size={13} />
      {tx("destination.getOneFrom", { host: hostOf(prompt.url) })}
    </button>
  );

  // Before `connected`: on the way to another account the one in use is still connected.
  if (pending) {
    const host = hostOf(pending.url);
    return (
      <div className="panel stack-3" style={{ marginTop: "var(--space-3)" }} data-testid="connection-pending">
        <span className="meta-txt">{t("destination.enterCode", { host })}</span>
        <div className="row" style={{ gap: "var(--space-3)", alignItems: "center" }}>
          <span className="num" style={{ fontSize: 22, letterSpacing: "0.12em", color: "var(--fg)" }} data-testid="device-code">
            {pending.code}
          </span>
          <button type="button" className="btn btn-ghost" onClick={() => copy(pending.code)}>
            {t("destination.copyCode")}
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => openExternal(pending.url)}>
            {tx("destination.openPage", { host })}
          </button>
        </div>
        <span className="meta-txt">{t("destination.codeCopied")}</span>
        {connected && state.data?.label && (
          <div className="meta-txt" data-testid="connection-stays">
            {t("destination.staysUntil", { label: state.data.label })}
          </div>
        )}
        <div className="row" style={{ gap: "var(--space-2)", alignItems: "center", justifyContent: "space-between" }}>
          <span className="meta-txt">{t("destination.waiting", { host })}</span>
          <button type="button" className="btn btn-ghost" data-testid="connection-cancel" onClick={() => disconnect.mutate(provider.id)}>
            {t("destination.cancelSignIn")}
          </button>
        </div>
      </div>
    );
  }

  if (connected) {
    const action = state.data?.action;
    const via = state.data?.via;
    const section = provider.settingsSection;
    return (
      <div className="stack-2" style={{ marginTop: "var(--space-3)" }} data-testid="connection-connected">
        <div className="cfg-row">
          <Icon name="i-check" size={15} style={{ color: "var(--accent)" }} />
          <span className="cfg-name">{state.data?.label ? t("destination.connectedAs", { label: state.data.label }) : t("destination.connectedPlain")}</span>
          {manage && via && (
            <span data-testid="connection-via" data-via={via}>
              <Tag tone="faint">{via === "signIn" ? t("destination.viaSignIn", { name: prompt.signIn?.name ?? provider.title }) : prompt.label}</Tag>
            </span>
          )}
          {action && !action.needed && (
            <button type="button" className="btn btn-ghost" onClick={() => openExternal(action.url)}>
              {action.label}
            </button>
          )}
          {!manage && section && (
            <button type="button" className="btn btn-ghost" title={t("destination.changeHint")} data-testid="connection-change" onClick={() => openSettingsPane(section)}>
              {t("destination.change")}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            disabled={disconnect.isPending}
            onClick={() =>
              disconnect.mutate(provider.id, {
                onSuccess: () => {
                  changed();
                  toast({ body: t("destination.disconnectedToast") });
                }
              })
            }
          >
            {t("destination.disconnect")}
          </button>
        </div>
        {action?.needed && (
          <div className="panel row" style={{ gap: "var(--space-3)", justifyContent: "space-between" }} data-testid="connection-action">
            <span className="meta-txt">{action.label}</span>
            <button type="button" className="btn btn-secondary" onClick={() => openExternal(action.url)}>
              <Icon name="i-plug" size={13} />
              {tx("destination.openPage", { host: hostOf(action.url) })}
            </button>
          </div>
        )}
        {manage && state.data?.detail && <span className="meta-txt">{state.data.detail}</span>}
        {manage && (
          <div className="row" style={{ gap: "var(--space-2)", flexWrap: "wrap" }}>
            {prompt.signIn && (
              <button type="button" className="btn btn-secondary" disabled={signIn.isPending} onClick={startSignIn} data-testid="connection-switch-sign-in">
                <Icon name="i-plug" size={13} />
                {signIn.isPending ? t("destination.signingIn") : via === "signIn" ? t("destination.switchAccount") : t("destination.signInInstead", { name: prompt.signIn.name })}
              </button>
            )}
            <button type="button" className="btn btn-secondary" aria-expanded={replacing} onClick={() => setReplacing((v) => !v)} data-testid="connection-switch-secret">
              {via === "secret" ? t("destination.replaceToken") : t("destination.useTokenInstead")}
            </button>
          </div>
        )}
        {manage && prompt.signIn && !replacing && <span className="meta-txt">{t("destination.switchHint", { name: prompt.signIn.name })}</span>}
        {manage && replacing && (
          <div className="panel stack-3" data-testid="connection-replace">
            {secretField}
            <div className="row" style={{ gap: "var(--space-2)" }}>
              {getSecret}
              <button type="button" className="btn btn-ghost" onClick={() => setReplacing(false)}>
                {t("destination.cancel")}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  const failure = state.data && !state.data.connected && state.data.detail && (
    <span className="meta-txt" style={{ color: "var(--danger)" }}>
      {state.data.detail}
    </span>
  );

  if (prompt.signIn && !withSecret) {
    return (
      <div className="panel stack-3" style={{ marginTop: "var(--space-3)" }}>
        <button type="button" className="btn btn-secondary" style={{ alignSelf: "flex-start" }} disabled={signIn.isPending} onClick={startSignIn} data-testid="connection-sign-in">
          <Icon name="i-plug" size={13} />
          {signIn.isPending ? t("destination.signingIn") : t("destination.signInWith", { name: prompt.signIn.name })}
        </button>
        {failure}
        <button type="button" className="btn btn-ghost" style={{ alignSelf: "flex-start" }} onClick={() => setWithSecret(true)} data-testid="connection-use-secret">
          {t("destination.useTokenInstead")}
        </button>
      </div>
    );
  }

  return (
    <div className="panel stack-3" style={{ marginTop: "var(--space-3)" }}>
      {secretField}
      {failure}
      <div className="row" style={{ gap: "var(--space-2)" }}>
        {getSecret}
        {prompt.signIn && (
          <button type="button" className="btn btn-ghost" onClick={() => setWithSecret(false)}>
            {t("destination.signInWith", { name: prompt.signIn.name })}
          </button>
        )}
      </div>
    </div>
  );
}

/** From a screen that depends on an account, the way to its page in Settings. */
export function AccountSettingsLink({ section = "github", name = "GitHub", className = "btn btn-ghost" }: { section?: string; name?: string; className?: string }) {
  const { t } = useI18n();
  return (
    <button type="button" className={className} data-testid={`account-settings-${section}`} onClick={() => openSettingsPane(section)}>
      {t("destination.openAccount", { name })}
    </button>
  );
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/**
 * Nothing typed by hand: a provider that can list what an account already has
 * lists it, and one that can make a destination from a name offers that too.
 */
export function DestinationPicker({ provider, onPick, api = storageRemoteApi }: { provider: RemoteProviderView; onPick: (config: Record<string, unknown>) => void; api?: RemoteApi }) {
  const { t } = useI18n();
  const browse = api.useBrowse();
  const draft = api.useDraft();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");

  const results = (browse.data ?? []) as { label: string; config: Record<string, unknown> }[];
  const needle = filter.trim().toLowerCase();
  const shown = results.filter((r) => r.label.toLowerCase().includes(needle)).slice(0, 40);
  const canCreate = provider.creatable && needle.length > 0 && !results.some((r) => r.label.toLowerCase() === needle);

  if (!open) {
    return (
      <button
        type="button"
        className="btn btn-secondary"
        style={{ marginTop: "var(--space-3)" }}
        onClick={() => {
          setOpen(true);
          browse.mutate(provider.id, { onError: (error) => toast({ body: message(error) }) });
        }}
      >
        <Icon name="i-search" size={13} />
        {t("destination.chooseExisting")}
      </button>
    );
  }

  return (
    <div className="panel stack-3" style={{ marginTop: "var(--space-3)" }}>
      <div className="field">
        <label htmlFor="stgFilter">{t("destination.findByName")}</label>
        <input
          id="stgFilter"
          autoFocus
          className="input"
          autoComplete="off"
          placeholder={t("destination.findPlaceholder")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      {browse.isPending && <p className="meta-txt dense">{t("destination.asking")}</p>}
      {!browse.isPending && !results.length && <p className="meta-txt dense">{t("destination.nothingToChoose")}</p>}
      <div className="stack-2" style={{ maxHeight: 220, overflowY: "auto" }}>
        {shown.map((row) => (
          <button
            key={row.label}
            type="button"
            className="menu-row"
            onClick={() => {
              onPick(row.config);
              setOpen(false);
            }}
          >
            <span className="m-mark">
              <Icon name="i-plug" size={13} />
            </span>
            <span className="m-name">{row.label}</span>
          </button>
        ))}
        {canCreate && (
          <button
            type="button"
            className="menu-row"
            disabled={draft.isPending}
            onClick={() =>
              draft.mutate(
                { providerId: provider.id, name: filter.trim() },
                {
                  onSuccess: (config) => {
                    onPick(config as Record<string, unknown>);
                    setOpen(false);
                  },
                  onError: (error) => toast({ body: message(error) })
                }
              )
            }
          >
            <span className="m-mark">
              <Icon name="i-plus" size={13} />
            </span>
            <span className="m-stack">
              <span className="m-name">{t("destination.createLabel", { name: filter.trim() })}</span>
              <span className="m-sub">{t("destination.createSub")}</span>
            </span>
          </button>
        )}
      </div>
      <button type="button" className="btn btn-ghost" style={{ alignSelf: "flex-start" }} onClick={() => setOpen(false)}>
        {t("destination.cancel")}
      </button>
    </div>
  );
}

/**
 * Where a project's shareable copy lives. A draft, not commit-on-keystroke: a
 * path typed character by character would otherwise be seven destinations, and
 * publishing is not something to do by accident.
 */
