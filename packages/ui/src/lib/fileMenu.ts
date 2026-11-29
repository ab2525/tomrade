import type { FileEntry } from "@tomradex/files";
import { isNotePath } from "@tomradex/notes/syntax";

/** What the screen showing the menu does itself: it holds the name fields, the clipboard and the confirmations. */
export type HostAction = "newNote" | "newFolder" | "addFiles" | "rename" | "cut" | "copy" | "paste" | "attach" | "delete";
/** What is the same wherever the menu opens. */
export type OwnAction = "open" | "edit" | "duplicate" | "copyPath" | "copyRelativePath" | "copyLink" | "copyImage" | "reveal" | "openDefault";
export type EntryAction = HostAction | OwnAction | "policy";

export interface EntryMenuEnv {
  /** The menu stands for several checked rows, not just the one under the pointer. */
  many: boolean;
  /** Something is cut or copied, waiting for a folder. */
  clipboard: boolean;
  /** The files have a folder on this machine. */
  local: boolean;
  notes: boolean;
  /** Files can be pinned to a ticket here. */
  attachable: boolean;
}

const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;
const isImagePath = (path: string): boolean => IMAGE.test(path);

/**
 * What right-clicking a file or a folder offers, in groups, by its kind: a
 * folder takes new things, a note opens to write and gives its link, a picture
 * copies as one. Several rows at once keep only what applies to all of them.
 */
export function entryActions(entry: Pick<FileEntry, "kind" | "path">, env: EntryMenuEnv): EntryAction[][] {
  const dir = entry.kind === "dir";
  const note = !dir && isNotePath(entry.path);
  const groups: EntryAction[][] = env.many
    ? [["cut", "copy"], ["policy"], ["delete"]]
    : [
        dir ? ["open", "newNote", "newFolder", "addFiles"] : ["open", ...(note ? ["edit" as const] : [])],
        ["rename", "duplicate", "cut", "copy", ...(dir && env.clipboard ? ["paste" as const] : [])],
        [...(env.local ? ["copyPath" as const] : []), "copyRelativePath", ...(note && env.notes ? ["copyLink" as const] : []), ...(!dir && isImagePath(entry.path) ? ["copyImage" as const] : [])],
        [...(env.local ? (dir ? ["reveal" as const] : (["reveal", "openDefault"] as const)) : []), ...(!dir && env.attachable ? ["attach" as const] : [])],
        ["policy"],
        ["delete"]
      ];
  return groups.filter((group) => group.length);
}
