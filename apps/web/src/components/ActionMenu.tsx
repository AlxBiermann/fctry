import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { textButtonClassName } from "./Button.tsx";
import styles from "./ActionMenu.module.css";

interface ActionMenuProps {
  label: string;
  disabled?: boolean;
  /** The launcher has a named trigger and can keep the list open while copying. */
  trigger?: string;
  /** A lower three-dot button for a menu inside a card's foot. */
  compact?: boolean;
  onOpen?: () => void;
  children: ReactNode | ((close: () => void) => ReactNode);
}

/** A disclosure of ordinary buttons: Tab visits the actions, Escape returns to the trigger. */
export function ActionMenu({
  label,
  disabled,
  trigger,
  compact = false,
  onOpen,
  children,
}: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  if (disabled && open) setOpen(false);

  function close() {
    setOpen(false);
    // Dialogs opened by an action should restore focus here, not to an unmounted item.
    toggle.current?.focus({ preventScroll: true });
  }

  // Fixed so a scrolling board or table cannot clip the list. Use the roomier side if needed.
  useLayoutEffect(() => {
    const button = toggle.current;
    const menu = panel.current;
    if (!open || !button || !menu) return;
    const rect = button.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const below = clientHeight - rect.bottom;
    const above = below < menu.offsetHeight + 8 && rect.top > below;
    const left = Math.min(rect.right - menu.offsetWidth, clientWidth - menu.offsetWidth - 8);
    menu.style.left = `${String(Math.max(8, left))}px`;
    menu.style[above ? "bottom" : "top"] =
      `${String((above ? clientHeight - rect.top : rect.bottom) + 4)}px`;
    menu.style.maxHeight = `${String(Math.max(0, (above ? rect.top : below) - 12))}px`;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (event.target instanceof Node && root.current?.contains(event.target)) return;
      setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", outside);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className={styles.root}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        close();
      }}
    >
      <button
        type="button"
        ref={toggle}
        className={trigger ? textButtonClassName : styles.dots}
        data-compact={compact ? "" : undefined}
        aria-label={trigger ? undefined : label}
        title={trigger ? undefined : label}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          if (!open) {
            onOpen?.();
            toggle.current?.focus({ preventScroll: true });
          }
          setOpen(!open);
        }}
      >
        {trigger ?? <span aria-hidden="true">•••</span>}
      </button>
      {open ? (
        <div
          ref={panel}
          id={id}
          role="group"
          aria-label={label}
          className={styles.panel}
          onClick={(event) => {
            if (
              typeof children !== "function" &&
              event.target instanceof Element &&
              event.target.closest("button")
            )
              close();
          }}
        >
          {typeof children === "function"
            ? children(() => {
                setOpen(false);
              })
            : children}
        </div>
      ) : null}
    </div>
  );
}
