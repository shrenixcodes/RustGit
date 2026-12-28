import { Check } from "lucide-react";
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Popover, type Anchor } from "./Popover";

export interface MenuItem {
  id: string;
  label: string;
  /** Shown at the right in muted text, e.g. a shortcut. Gives way when the label needs the room. */
  hint?: string | undefined;
  disabled?: boolean;
  destructive?: boolean;
  /** Makes the item a choice; the chosen one has a check mark. */
  checked?: boolean;
  /** Starts a new group, with a heading when it is a text. */
  group?: string | true;
  run: () => void;
}

interface MenuListProps {
  label: string;
  items: readonly MenuItem[];
  anchor: Anchor;
  align?: "start" | "end";
  id?: string;
  /** Called before an item runs, so that the keyboard is back where it was when the item takes it. */
  onClose: () => void;
}

/** The open menu: arrows move, Enter runs, Escape closes, a letter jumps to the next item that starts with it. */
export function MenuList({ label, items, anchor, align = "start", id, onClose }: MenuListProps) {
  const own: string = useId();
  const menuId: string = id ?? own;
  const list = useRef<HTMLUListElement>(null);
  const enabled: number[] = items.flatMap((item, index) => (item.disabled === true ? [] : [index]));
  const [active, setActive] = useState<number>(enabled[0] ?? 0);
  const choices: boolean = items.some((item) => item.checked !== undefined);
  useEffect(() => list.current?.focus(), []);

  /** Keyboard moves keep the item in view; the pointer is already on it. */
  const go = (index: number): void => {
    setActive(index);
    document.getElementById(`${menuId}-${index}`)?.scrollIntoView?.({ block: "nearest" });
  };
  const move = (delta: number): void => {
    if (enabled.length === 0) return;
    const position: number = enabled.indexOf(active);
    go(enabled[(position + delta + enabled.length) % enabled.length] ?? 0);
  };
  const jump = (letter: string): boolean => {
    const starts = (index: number): boolean => items[index]?.label.toLowerCase().startsWith(letter.toLowerCase()) === true;
    const next: number | undefined = [...enabled.filter((index) => index > active), ...enabled].find(starts);
    if (next !== undefined) go(next);
    return next !== undefined;
  };
  const runItem = (item: MenuItem | undefined): void => {
    if (item === undefined || item.disabled === true) return;
    onClose();
    item.run();
  };

  return (
    <Popover anchor={anchor} align={align} onClose={onClose}>
      <ul
        ref={list}
        id={menuId}
        role="menu"
        aria-label={label}
        tabIndex={-1}
        aria-activedescendant={`${menuId}-${active}`}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") move(1);
          else if (event.key === "ArrowUp") move(-1);
          else if (event.key === "Home") go(enabled[0] ?? 0);
          else if (event.key === "End") go(enabled[enabled.length - 1] ?? 0);
          else if (event.key === "Enter" || event.key === " ") runItem(items[active]);
          else if (event.key === "Escape" || event.key === "Tab") onClose();
          else if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || !jump(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onClick={(event) => event.stopPropagation()}
        className="group/menu max-w-[min(420px,calc(100vw-16px))] min-w-56 p-1.5 outline-none"
      >
        {items.map((item, index) => (
          <Fragment key={item.id}>
            {item.group !== undefined && index > 0 && <li role="separator" className="mx-2 my-1.5 h-px bg-border" />}
            {typeof item.group === "string" && (
              <li role="presentation" className="px-2.5 pt-1.5 pb-1 text-sm text-fg-muted">
                {item.group}
              </li>
            )}
            <li
              id={`${menuId}-${index}`}
              role={item.checked === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={item.checked}
              aria-disabled={item.disabled === true || undefined}
              onPointerEnter={() => item.disabled !== true && setActive(index)}
              onClick={() => runItem(item)}
              className={`flex h-7.5 cursor-default items-center gap-2.5 rounded-lg px-2.5 ${
                item.disabled === true ? "text-fg-muted" : item.destructive === true ? "text-danger" : "text-fg"
              } ${index === active && item.disabled !== true ? "bg-fill outline-focus group-focus-visible/menu:outline-2 group-focus-visible/menu:-outline-offset-2" : ""}`}
            >
              {choices && <Check aria-hidden className={`-ml-0.5 size-4 shrink-0 ${item.checked === true ? "" : "invisible"}`} />}
              <span className="min-w-0 shrink-[0.001] truncate">{item.label}</span>
              {item.hint !== undefined && <span className="ml-auto min-w-0 truncate pl-6 text-sm text-fg-muted">{item.hint}</span>}
            </li>
          </Fragment>
        ))}
      </ul>
    </Popover>
  );
}

interface MenuProps {
  /** Accessible name of the trigger. */
  label: string;
  items: readonly MenuItem[];
  trigger: ReactNode;
  className?: string;
  disabled?: boolean;
  align?: "start" | "end";
}

/** A menu button (WAI-ARIA menu button pattern): opens on click, Enter, Space or an arrow down. */
export function Menu({ label, items, trigger, className = "", disabled = false, align = "start" }: MenuProps) {
  const [open, setOpen] = useState<boolean>(false);
  const button = useRef<HTMLButtonElement>(null);
  const menuId: string = useId();
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
        className={className}
      >
        {trigger}
      </button>
      {open && (
        <MenuList
          id={menuId}
          label={label}
          items={items}
          anchor={button}
          align={align}
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
        />
      )}
    </>
  );
}

/** A menu at the place of a right click, or beside what has the keyboard. */
export interface ContextMenuAt {
  label: string;
  items: readonly MenuItem[];
  at: Anchor;
}

export function ContextMenu({ menu, onClose }: { menu: ContextMenuAt; onClose: () => void }) {
  // The keyboard goes back to where it was before anything the menu starts takes it.
  const before = useRef<Element | null>(document.activeElement);
  return (
    <MenuList
      label={menu.label}
      items={menu.items}
      anchor={menu.at}
      onClose={() => {
        onClose();
        if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true });
      }}
    />
  );
}
