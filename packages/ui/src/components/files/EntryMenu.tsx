import { Fragment, useMemo, useState } from "react";
import type { FileContent, FileEntry } from "@tomradex/files";
import { linkTarget } from "@tomradex/notes/syntax";
import { Icon, type IconId } from "~/components/icons";
import { ContextMenuActionItem, ContextMenuSeparator } from "~/components/ui/menu";
import { useWorkspace } from "~/components/workspace/context";
import { invoke } from "~/lib/api";
import { entryActions, type EntryAction, type HostAction, type OwnAction } from "~/lib/fileMenu";
import { nameOf, parentOf, useFilesInfo, useFilesStatus, useFilesTree, usePasteFiles } from "~/lib/files";
import { useI18n, type MessageKey } from "~/lib/i18n";
import { filePaths, requestEdit, useNotesEnabled } from "~/lib/notes";
import { openPath, reveal, revealLabel } from "~/lib/shell";
import { errorSpec, useToast } from "~/lib/toast";
import { AgentContextActions, type AgentActions } from "./AgentPolicy";
import { SyncContextActions, type SyncActions } from "./SyncPolicy";

const ICON: Partial<Record<EntryAction, IconId>> = {
  open: "i-file",
  edit: "i-pen",
  newNote: "i-pen",
  newFolder: "i-plus",
  addFiles: "i-upload",
  rename: "i-pen",
  duplicate: "i-copy",
  cut: "i-cut",
  copy: "i-copy",
  paste: "i-paste",
  copyLink: "i-link",
  reveal: "i-folder",
  openDefault: "i-popout",
  attach: "i-tag",
  delete: "i-trash"
};

const NAME: Record<Exclude<EntryAction, "policy" | "reveal">, MessageKey> = {
  open: "files.open",
  edit: "notes.edit",
  newNote: "notes.newNote",
  newFolder: "files.newFolder",
  addFiles: "files.addFiles",
  rename: "files.rename",
  duplicate: "files.duplicate",
  cut: "files.cut",
  copy: "files.copy",
  paste: "files.paste",
  copyPath: "files.copyPath",
  copyRelativePath: "files.copyRelativePath",
  copyLink: "files.copyWikiLink",
  copyImage: "files.copyImage",
  openDefault: "files.openDefault",
  attach: "files.attachToTicket",
  delete: "files.delete"
};

/** A stored picture as a PNG, which is the one kind the system clipboard takes. */
async function pngOf(content: FileContent): Promise<Blob> {
  if (content.encoding === "base64" && content.mime === "image/png") {
    return new Blob([Uint8Array.from(atob(content.body), (c) => c.charCodeAt(0))], { type: "image/png" });
  }
  const image = new Image();
  image.src = content.encoding === "base64" ? `data:${content.mime};base64,${content.body}` : `data:image/svg+xml;utf8,${encodeURIComponent(content.body)}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  // A drawing without a size of its own still copies as something to look at.
  canvas.width = image.naturalWidth || 1024;
  canvas.height = image.naturalHeight || 1024;
  canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture could not be drawn"))), "image/png"));
}

/** The actions that need nothing from the screen they were asked on, and what the menu must know to choose its rows. */
export function useEntryCommands(projectId: string) {
  const { t } = useI18n();
  const toast = useToast();
  const { openFile } = useWorkspace();
  const info = useFilesInfo(projectId);
  const status = useFilesStatus(projectId);
  const tree = useFilesTree(projectId);
  const notes = useNotesEnabled();
  const paste = usePasteFiles(projectId);
  const dir = info.data?.dir ?? null;
  const versionless = !!status.data?.versionless;
  const entries = tree.data;

  return useMemo(() => {
    const abs = (path: string) => (dir ? `${dir}/${path}`.replace(/\/$/, "") : path);
    const copied = (text: string, done: MessageKey) =>
      navigator.clipboard.writeText(text).then(
        () => toast({ body: t(done) }),
        (error: Error) => toast(errorSpec(error))
      );
    const run = (action: OwnAction, path: string): void => {
      if (action === "open") return openFile(path);
      if (action === "edit") {
        requestEdit(path);
        return openFile(path);
      }
      if (action === "copyPath") return void copied(abs(path), "files.copiedPathToast");
      if (action === "copyRelativePath") return void copied(path, "files.copiedPathToast");
      if (action === "copyLink") return void copied(`[[${linkTarget(path, "", filePaths(entries))}]]`, "files.copiedLinkToast");
      if (action === "reveal") return reveal(abs(path));
      if (action === "openDefault") {
        return void openPath(abs(path)).then((opened) => {
          if (!opened) toast({ body: t("files.openDefaultFailed", { name: nameOf(path) }) });
        });
      }
      if (action === "duplicate") {
        const taken = new Set((entries ?? []).map((entry) => entry.path));
        return void paste({ projectId, mode: "copy", paths: [path] }, parentOf(path), taken).then(
          ({ name }) => toast({ body: t("files.duplicatedToast", { name }) }),
          (error: Error) => toast(errorSpec(error))
        );
      }
      void invoke("files.read", projectId, path)
        .then((content) => {
          if (!content?.body) throw new Error(t("files.copyImageFailed", { name: nameOf(path) }));
          return pngOf(content);
        })
        .then((blob) => navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]))
        .then(
          () => toast({ body: t("files.copiedImageToast") }),
          (error: Error) => toast(errorSpec(error))
        );
    };
    return { run, env: { local: !!dir, notes, attachable: !versionless } };
  }, [dir, entries, notes, openFile, paste, projectId, t, toast, versionless]);
}

export type EntryCommands = ReturnType<typeof useEntryCommands>;
export type { HostAction };

const isHost = (action: EntryAction): action is HostAction => ["newNote", "newFolder", "addFiles", "rename", "cut", "copy", "paste", "attach", "delete"].includes(action);

/**
 * The rows of a file's or folder's right-click menu. `paths` is what the
 * clipboard, sync and delete rows act on — the row itself, or every checked
 * row when it is one of them; `on` is told the actions its screen carries out.
 */
export function EntryMenuItems({
  entry,
  paths,
  commands,
  clipboard,
  on,
  syncActions,
  agentActions
}: {
  entry: FileEntry;
  paths: string[];
  commands: EntryCommands;
  clipboard: boolean;
  on: (action: HostAction, entry: FileEntry, paths: string[]) => void;
  syncActions: SyncActions;
  agentActions: AgentActions;
}) {
  const { t } = useI18n();
  const groups = entryActions(entry, { ...commands.env, many: paths.length > 1, clipboard });
  return (
    <>
      {groups.map((group, i) => (
        <Fragment key={group[0]}>
          {i > 0 && <ContextMenuSeparator />}
          {group.map((action) =>
            action === "policy" ? (
              <Fragment key={action}>
                <SyncContextActions actions={syncActions} paths={paths} entry={entry} />
                <AgentContextActions actions={agentActions} paths={paths} entry={entry} />
              </Fragment>
            ) : (
              <ContextMenuActionItem
                key={action}
                icon={ICON[action] ? <Icon name={ICON[action]} size={13} /> : null}
                name={t(action === "reveal" ? revealLabel() : NAME[action])}
                // The screen's own actions open name fields: after the menu has let go of the focus, or it pulls it back.
                onSelect={() => (isHost(action) ? void setTimeout(() => on(action, entry, paths), 0) : commands.run(action, entry.path))}
              />
            )
          )}
        </Fragment>
      ))}
    </>
  );
}

/** Copy and Select all for a text that is read rather than edited; the selection is taken as the menu opens, before the menu takes the focus. */
export function ReadingItems({ root }: { root: () => HTMLElement | null }) {
  const { t } = useI18n();
  const [picked] = useState(() => window.getSelection()?.toString() ?? "");
  return (
    <>
      <ContextMenuActionItem icon={<Icon name="i-copy" size={13} />} name={t("files.copy")} disabled={!picked} onSelect={() => void navigator.clipboard.writeText(picked).catch(() => undefined)} />
      <ContextMenuActionItem
        icon={null}
        name={t("files.selectAll")}
        onSelect={() => {
          const el = root();
          const selection = window.getSelection();
          if (!el || !selection) return;
          const range = document.createRange();
          range.selectNodeContents(el);
          selection.removeAllRanges();
          selection.addRange(range);
        }}
      />
    </>
  );
}
