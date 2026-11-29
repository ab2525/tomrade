import * as RadixMenu from "@radix-ui/react-dropdown-menu";
import * as RadixContextMenu from "@radix-ui/react-context-menu";
import { useRef, type ReactNode } from "react";
import { Icon } from "~/components/icons";
import { cn } from "~/lib/utils";

/** Radix positions the wrapper; `.is-floating` stops the design CSS doing it too. */
export function Menu({
  trigger,
  label,
  open,
  onOpenChange,
  align = "start",
  wide,
  modal = false,
  children
}: {
  trigger: ReactNode;
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: "start" | "end";
  wide?: boolean;
  /** Inside a modal sheet the sheet's scroll lock swallows the wheel over a portaled menu; a modal menu brings its own. */
  modal?: boolean;
  children: ReactNode;
}) {
  return (
    <RadixMenu.Root open={open} onOpenChange={onOpenChange} modal={modal}>
      <RadixMenu.Trigger asChild>{trigger}</RadixMenu.Trigger>
      <RadixMenu.Portal>
        <RadixMenu.Content className={cn("menu is-floating", wide && "wide")} align={align} sideOffset={6} aria-label={label}>
          {children}
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}

export const MenuHead = ({ title, aside }: { title: string; aside?: ReactNode }) => (
  <div className="menu-head">
    <p className="eyebrow" style={{ flex: 1 }}>
      {title}
    </p>
    {aside && <span className="meta-txt">{aside}</span>}
  </div>
);

export const MenuFoot = ({ children }: { children: ReactNode }) => <div className="menu-foot">{children}</div>;

export const MenuEmpty = ({ children }: { children: ReactNode }) => <p className="menu-empty">{children}</p>;

const Check = () => (
  <span className="menu-row__check">
    <Icon name="i-check" size={10} />
  </span>
);

/** Multi-select is the point, so a checkbox row never closes the menu. */
export function MenuCheckItem({
  checked,
  onToggle,
  mark,
  name,
  count
}: {
  checked: boolean;
  onToggle: () => void;
  mark?: ReactNode;
  name: string;
  count?: number;
}) {
  return (
    <RadixMenu.CheckboxItem
      className="menu-row"
      checked={checked}
      onSelect={(e) => e.preventDefault()}
      onCheckedChange={onToggle}
    >
      <Check />
      <span className="m-mark">{mark}</span>
      <span className="m-name">{name}</span>
      {count !== undefined && <span className="m-count">{count}</span>}
    </RadixMenu.CheckboxItem>
  );
}

export function MenuRadioItem({
  checked,
  onSelect,
  mark,
  name,
  sub,
  count,
  actions,
  unready,
  title,
  chips
}: {
  checked: boolean;
  onSelect: () => void;
  mark?: ReactNode;
  name: string;
  sub?: string;
  count?: number;
  actions?: ReactNode;
  /** A choice that cannot be made yet: drawn greyed but still reachable, `onSelect` going to where it is fixed, which this names. */
  unready?: string;
  /** The whole of a `sub` that may not fit. */
  title?: string;
  /** Short labels after the name, as chips. */
  chips?: string[];
}) {
  const named = chips?.length ? (
    <span className="m-line">
      <span className="m-name">{name}</span>
      {chips.map((chip) => <span key={chip} className="tag neutral m-chip">{chip}</span>)}
    </span>
  ) : (
    <span className="m-name">{name}</span>
  );
  return (
    <RadixMenu.Item className={cn("menu-row is-radio", unready && "is-unready")} role="menuitemradio" aria-checked={checked} title={title} onSelect={onSelect}>
      <Check />
      {mark && <span className="m-mark">{mark}</span>}
      {sub ? (
        <span className="m-stack">
          {named}
          <span className="m-sub">{sub}</span>
        </span>
      ) : (
        named
      )}
      {count !== undefined && <span className="m-count">{count}</span>}
      {actions && <span className="m-actions" onClick={(event) => event.stopPropagation()}>{actions}</span>}
      {unready && <span className="m-go">{unready} →</span>}
    </RadixMenu.Item>
  );
}

/** A footer row that opens something *over* this screen: no arrow, because
 *  nothing is being left behind. */
export function MenuActionItem({ icon, name, onSelect, keepOpen, disabled, title }: { icon: ReactNode; name: string; onSelect: () => void; /** For a row that opens a second stage inside the same menu. */ keepOpen?: boolean; disabled?: boolean; /** Why it is disabled, when it is. */ title?: string }) {
  return (
    <RadixMenu.Item
      className="menu-row m-link"
      disabled={disabled}
      title={title}
      onSelect={(e) => {
        if (keepOpen) e.preventDefault();
        onSelect();
      }}
    >
      <span className="m-mark">{icon}</span>
      {/* A disabled row takes no pointer, so its tooltip never shows: the reason is its second line. */}
      {disabled && title ? (
        <span className="m-stack">
          <span className="m-name">{name}</span>
          <span className="m-sub">{title}</span>
        </span>
      ) : (
        <span className="m-name">{name}</span>
      )}
    </RadixMenu.Item>
  );
}

/** A row that goes to what it names, with a second line saying more about it. */
export function MenuStackItem({ mark, name, sub, onSelect }: { mark?: ReactNode; name: string; sub: string; onSelect: () => void }) {
  return (
    <RadixMenu.Item className="menu-row" onSelect={onSelect}>
      {mark && <span className="m-mark">{mark}</span>}
      <span className="m-stack">
        <span className="m-name">{name}</span>
        <span className="m-sub">{sub}</span>
      </span>
    </RadixMenu.Item>
  );
}

/** A heading in a list of contents: set in by its depth, the one being read marked. */
export function MenuOutlineItem({ name, depth, current, onSelect }: { name: string; depth: number; current: boolean; onSelect: () => void }) {
  return (
    <RadixMenu.Item className="menu-row is-outline" aria-current={current ? "location" : undefined} style={{ paddingLeft: 10 + depth * 12 }} onSelect={onSelect}>
      <span className="m-name">{name}</span>
    </RadixMenu.Item>
  );
}

/** A row that leaves this screen rather than changing it — the arrow says so. */
export function MenuLinkItem({ icon, name, onSelect }: { icon: ReactNode; name: string; onSelect: () => void }) {
  return (
    <RadixMenu.Item className="menu-row m-link" onSelect={onSelect}>
      <span className="m-mark">{icon}</span>
      <span className="m-name">{name}</span>
      <span className="m-go">→</span>
    </RadixMenu.Item>
  );
}

/** Right-click, same shape as `Menu`: whatever is wrapped opens this at the cursor instead of the OS menu. */
export function ContextMenu({ trigger, label, children }: { trigger: ReactNode; label: string; children: ReactNode }) {
  // Whether the focus was on what was right-clicked: only then is it something to come back to.
  const fromTrigger = useRef(false);
  return (
    <RadixContextMenu.Root>
      <RadixContextMenu.Trigger asChild onContextMenu={(event) => void (fromTrigger.current = event.currentTarget.contains(document.activeElement))}>
        {trigger}
      </RadixContextMenu.Trigger>
      <RadixContextMenu.Portal>
        <RadixContextMenu.Content
          className="menu is-floating is-context"
          aria-label={label}
          // Closing gives the focus back only to what was right-clicked — not to a field elsewhere, whose text it would
          // select over a selection just made — and never takes it from a name field a row has just opened.
          onCloseAutoFocus={(event) => {
            const active = document.activeElement;
            if (!fromTrigger.current || active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) event.preventDefault();
          }}
        >
          {children}
        </RadixContextMenu.Content>
      </RadixContextMenu.Portal>
    </RadixContextMenu.Root>
  );
}

/** A thin rule between groups of a context menu's rows. */
export const ContextMenuSeparator = () => <RadixContextMenu.Separator className="menu-sep" />;

/** A row that opens a second list beside the context menu. */
export function ContextMenuSub({ icon, name, children }: { icon: ReactNode; name: string; children: ReactNode }) {
  return (
    <RadixContextMenu.Sub>
      <RadixContextMenu.SubTrigger className="menu-row m-link">
        <span className="m-mark">{icon}</span>
        <span className="m-name">{name}</span>
        <Icon name="i-chev" size={12} />
      </RadixContextMenu.SubTrigger>
      <RadixContextMenu.Portal>
        <RadixContextMenu.SubContent className="menu is-floating" sideOffset={4}>
          {children}
        </RadixContextMenu.SubContent>
      </RadixContextMenu.Portal>
    </RadixContextMenu.Sub>
  );
}

export function ContextMenuActionItem({ icon, name, hint, onSelect, disabled }: { icon: ReactNode; name: string; hint?: string; onSelect: () => void; disabled?: boolean }) {
  return (
    <RadixContextMenu.Item className="menu-row m-link" disabled={disabled} onSelect={onSelect}>
      <span className="m-mark">{icon}</span>
      <span className="m-name">{name}</span>
      {hint && <span className="m-go">{hint}</span>}
    </RadixContextMenu.Item>
  );
}
