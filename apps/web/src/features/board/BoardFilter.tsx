import { useEffect, useId, useRef } from "react";
import { Input } from "../../components/index.ts";

export interface BoardFilterProps {
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
}

/** A key typed into a field should not move focus to the filter. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * The filter field of a board: narrows the cards by id, title, agent and status as you type.
 * `/` anywhere on the page focuses it; Escape in it clears it.
 */
export function BoardFilter({ value, onChange, placeholder }: BoardFilterProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.defaultPrevented || typing(event.target)) return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <div role="search">
      <label htmlFor={id} className="visually-hidden">
        Filter cards
      </label>
      <Input
        ref={input}
        id={id}
        type="search"
        value={value}
        placeholder={placeholder ?? "Filter by id, title, agent or status"}
        aria-keyshortcuts="/"
        autoComplete="off"
        onChange={(event) => {
          onChange(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || value === "") return;
          event.preventDefault();
          event.stopPropagation();
          onChange("");
        }}
      />
    </div>
  );
}
