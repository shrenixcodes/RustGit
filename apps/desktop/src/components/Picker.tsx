import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Ellipsis, Search } from "lucide-react";
import { ContextMenu, type ContextMenuAt, type MenuItem } from "./Menu";

export interface PickerOption {
  id: string;
  /** Names the row for screen readers; what is shown may say more. */
  label: string;
  content: ReactNode;
  /** Heading of the options from this one on. */
  group?: string | undefined;
  /** What else can be done with it: its own button, a right click or the menu key. */
  menu?: readonly MenuItem[] | undefined;
  run: () => void;
}

/** More rows than anyone reads; typing finds the others. */
const DRAWN = 200;
const PAGE = 8;

interface PickerProps {
  label: string;
  placeholder: string;
  query: string;
  onQuery: (query: string) => void;
  options: readonly PickerOption[];
  /** The option Enter takes before anything is typed. */
  start?: number;
  /** Stands in place of the list when there is nothing in it. */
  empty: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
}

/**
 * A field above the list it narrows down. The keyboard stays in the field:
 * arrows move the highlight, Enter takes it, Escape closes.
 */
export function Picker({ label, placeholder, query, onQuery, options, start = 0, empty, onClose, footer }: PickerProps) {
  const listId: string = useId();
  const input = useRef<HTMLInputElement>(null);
  // Null until somebody moves it: the options may still be on their way.
  const [active, setActive] = useState<{ query: string; index: number } | null>(null);
  const [menu, setMenu] = useState<ContextMenuAt | null>(null);
  const shown: readonly PickerOption[] = options.slice(0, DRAWN);
  // Another question starts at its best answer.
  const wanted: number = active?.query === query ? active.index : query === "" ? start : 0;
  const index: number = Math.max(0, Math.min(wanted, shown.length - 1));
  const idOf = (at: number): string => `${listId}-${at}`;

  useEffect(() => input.current?.focus(), []);

  const go = (to: number): void => {
    const next: number = Math.max(0, Math.min(to, shown.length - 1));
    setActive({ query, index: next });
    document.getElementById(idOf(next))?.scrollIntoView?.({ block: "nearest" });
  };
  const openMenu = (option: PickerOption, at: ContextMenuAt["at"]): void => {
    if (option.menu !== undefined && option.menu.length > 0) setMenu({ label: option.label, items: option.menu, at });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const option: PickerOption | undefined = shown[index];
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") go(index + 1);
    else if (event.key === "ArrowUp") go(index - 1);
    else if (event.key === "PageDown") go(index + PAGE);
    else if (event.key === "PageUp") go(index - PAGE);
    else if (event.key === "Enter") option?.run();
    else if (event.key === "Escape") onClose();
    else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      const row: DOMRect | undefined = document.getElementById(idOf(index))?.getBoundingClientRect();
      if (option?.menu === undefined || row === undefined) return;
      openMenu(option, { x: row.left + 24, y: row.bottom });
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <>
      <label className="flex h-11 shrink-0 items-center gap-2.5 border-b border-border px-3.5">
        <Search aria-hidden className="size-4 shrink-0 text-fg-muted" />
        <span className="sr-only">{label}</span>
        <input
          ref={input}
          role="combobox"
          aria-expanded
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={shown.length === 0 ? undefined : idOf(index)}
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          className="h-full min-w-0 flex-1 bg-transparent text-fg outline-none"
        />
      </label>
      {shown.length === 0 ? (
        <div className="px-4 py-5 text-fg-muted">{empty}</div>
      ) : (
        <ul id={listId} role="listbox" aria-label={label} className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {shown.map((option, at) => (
            <Row
              key={option.id}
              id={idOf(at)}
              option={option}
              heading={option.group !== undefined && option.group !== shown[at - 1]?.group ? option.group : null}
              active={at === index}
              onPoint={() => at !== index && setActive({ query, index: at })}
              onMenu={openMenu}
            />
          ))}
          {options.length > shown.length && <li className="px-2.5 py-2 text-sm text-fg-muted">{(options.length - shown.length).toLocaleString("en")} more. Type to narrow them down.</li>}
        </ul>
      )}
      {footer !== undefined && <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-t border-border px-1.5 py-1.5">{footer}</div>}
      {menu !== null && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </>
  );
}

interface RowProps {
  id: string;
  option: PickerOption;
  heading: string | null;
  active: boolean;
  onPoint: () => void;
  onMenu: (option: PickerOption, at: ContextMenuAt["at"]) => void;
}

function Row({ id, option, heading, active, onPoint, onMenu }: RowProps) {
  const more = useRef<HTMLButtonElement>(null);
  return (
    <>
      {heading !== null && (
        <li role="presentation" className="px-2.5 pt-2.5 pb-1 text-sm text-fg-muted first:pt-1">
          {heading}
        </li>
      )}
      <li
        id={id}
        role="option"
        aria-selected={active}
        aria-label={option.label}
        aria-description={option.menu === undefined ? undefined : "The menu key shows what else can be done."}
        // Moving the list under a pointer that rests is not pointing.
        onPointerMove={onPoint}
        // The keyboard stays in the field.
        onMouseDown={(event) => event.preventDefault()}
        onClick={option.run}
        onContextMenu={(event: MouseEvent) => {
          event.preventDefault();
          onMenu(option, { x: event.clientX, y: event.clientY });
        }}
        className={`group/option flex min-h-8 cursor-default items-center gap-2.5 rounded-lg px-2.5 ${active ? "bg-fill" : ""}`}
      >
        {option.content}
        {option.menu !== undefined && (
          <button
            ref={more}
            type="button"
            tabIndex={-1}
            aria-label={`More for ${option.label}`}
            title="More"
            onClick={(event) => {
              event.stopPropagation();
              onMenu(option, more);
            }}
            className={`-mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-secondary hover:bg-fill-strong hover:text-fg ${active ? "" : "invisible"}`}
          >
            <Ellipsis aria-hidden className="size-4" />
          </button>
        )}
      </li>
    </>
  );
}
