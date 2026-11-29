import { useRef } from "react";
import { Icon, type IconId } from "~/components/icons";
import { isCancelKey, isCommitKey } from "~/lib/keys";

/** One inline name field, shared by the sidebar's "new …" rows; with `initial` it renames, and leaving it keeps a changed name. */
export function InlineNameRow({ icon, ariaLabel, placeholder, initial, onCommit, onCancel }: { icon: IconId; ariaLabel: string; placeholder: string; initial?: string; onCommit: (name: string) => void; onCancel: () => void }) {
  // A rename answered by Enter or Escape is over: the blur that follows the row's removal must not answer it again.
  const answered = useRef(false);
  return (
    <div className="side-row is-view" style={{ cursor: "default", background: "var(--surface)", boxShadow: "var(--elev-ring)" }}>
      <Icon className="ico" name={icon} size={15} />
      <input
        autoFocus
        aria-label={ariaLabel}
        placeholder={placeholder}
        defaultValue={initial}
        onFocus={initial === undefined ? undefined : (e) => e.currentTarget.select()}
        style={{
          flex: 1,
          minWidth: 0,
          border: 0,
          background: "transparent",
          padding: 0,
          color: "var(--fg)",
          fontFamily: "var(--font-display)",
          fontSize: 14,
          outline: "none"
        }}
        onKeyDown={(e) => {
          if (isCancelKey(e)) {
            e.stopPropagation();
            answered.current = initial !== undefined;
            onCancel();
          }
          if (isCommitKey(e)) {
            answered.current = initial !== undefined;
            onCommit(e.currentTarget.value);
          }
        }}
        onBlur={(e) => {
          if (answered.current) return;
          const name = e.currentTarget.value.trim();
          if (!name || name === initial) onCancel();
          else if (initial !== undefined) onCommit(name);
        }}
      />
    </div>
  );
}
