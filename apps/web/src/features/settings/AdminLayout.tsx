import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { MachinePanel, TextButton } from "../../components/index.ts";
import { AppLink } from "../cards/link.tsx";
import styles from "./AdminLayout.module.css";

/** Renders an in-app link. Routes pass one that navigates client-side; the default is an `<a>`. */
export type RenderLink = (href: string, children: ReactNode) => ReactNode;

export const plainLink: RenderLink = (href, children) => <a href={href}>{children}</a>;

export interface AdminPageProps {
  title: string;
  /** One quiet line under the title. */
  summary?: ReactNode;
  /** Selectors or the view's one primary action, top right. */
  actions?: ReactNode;
  /** A line above the title, e.g. the way back to a list. */
  trail?: ReactNode;
  /** Links to the other pages of the view, under the title ({@link SubNav}). */
  nav?: ReactNode;
  children: ReactNode;
}

/** Frame of an admin view: title row with its actions, then the sections. */
export function AdminPage({ title, summary, actions, trail, nav, children }: AdminPageProps) {
  const header = (
    <header className={styles.header}>
      <div className={styles.heading}>
        {trail === undefined ? null : <p className="t-meta">{trail}</p>}
        <h1 className="t-view">{title}</h1>
        {summary === undefined ? null : <p className="t-meta">{summary}</p>}
      </div>
      {actions === undefined ? null : <div className={styles.actions}>{actions}</div>}
    </header>
  );
  return (
    <div className={styles.page}>
      {nav === undefined ? (
        header
      ) : (
        <div className={styles.top}>
          {header}
          {nav}
        </div>
      )}
      {children}
    </div>
  );
}

export interface SubNavItem {
  href: string;
  title: string;
  current: boolean;
}

/** The pages of one admin view as a row of links, the current one underlined. */
export function SubNav({ label, items }: { label: string; items: readonly SubNavItem[] }) {
  return (
    <nav aria-label={label} className={styles.subnav}>
      <ul role="list" className={styles.subnavList}>
        {items.map((item) => (
          <li key={item.href}>
            <AppLink href={item.href} className={styles.subnavLink} current={item.current}>
              {item.title}
            </AppLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export interface AdminSectionProps {
  title: string;
  /** One quiet sentence under the section title. */
  note?: ReactNode;
  /** Text buttons on the right of the section title. */
  actions?: ReactNode;
  children: ReactNode;
}

/** A titled region of an admin view. */
export function AdminSection({ title, note, actions, children }: AdminSectionProps) {
  const id = useId();
  return (
    <section className={styles.section} aria-labelledby={id}>
      <div className={styles.sectionHead}>
        <div className={styles.heading}>
          <h2 id={id} className="t-object">
            {title}
          </h2>
          {note === undefined ? null : <p className="t-meta">{note}</p>}
        </div>
        {actions === undefined ? null : <div className={styles.sectionActions}>{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** A labelled checkbox; `role="switch"` when it turns something on or off at once. */
export function Checkbox({
  label,
  hint,
  switchRole = false,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  label: string;
  hint?: ReactNode;
  switchRole?: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className={styles.check}>
      <input
        {...rest}
        id={id}
        type="checkbox"
        role={switchRole ? "switch" : undefined}
        aria-describedby={hint === undefined ? undefined : hintId}
        className={styles.checkInput}
      />
      <label htmlFor={id} className={styles.checkLabel}>
        {label}
      </label>
      {hint === undefined ? null : (
        <p id={hintId} className={styles.checkHint}>
          {hint}
        </p>
      )}
    </div>
  );
}

export type CopyText = (text: string) => Promise<void>;

const clipboardCopy: CopyText = (text) => navigator.clipboard.writeText(text);

export interface CopyBlockProps {
  /** What the snippet is, in prose. */
  label: string;
  /** One quiet sentence about it. */
  note?: ReactNode;
  /** The command or file when it differs from the label. */
  caption?: string;
  text: string;
  copy?: CopyText;
}

/** A command or config snippet on a machine panel, with a `Copy` button above it. */
export function CopyBlock({ label, note, caption, text, copy = clipboardCopy }: CopyBlockProps) {
  const [status, setStatus] = useState("");
  return (
    <div className={styles.copy}>
      <div className={styles.copyHead}>
        <div className={styles.heading}>
          <p className={styles.copyLabel}>{label}</p>
          {note === undefined ? null : <p className="t-meta">{note}</p>}
        </div>
        <div className={styles.copyAction}>
          <span className="t-meta" role="status">
            {status}
          </span>
          <TextButton
            aria-label={`Copy ${label}`}
            onClick={() => {
              copy(text).then(
                () => {
                  setStatus("Copied.");
                },
                () => {
                  setStatus("Copying failed. Select the text and copy it by hand.");
                },
              );
            }}
          >
            Copy
          </TextButton>
        </div>
      </div>
      <MachinePanel caption={caption ?? label} hideCaption={caption === undefined} pre>
        {text}
      </MachinePanel>
    </div>
  );
}

/** An error sentence from a failed command: what happened and the fix. */
export function ActionError({ message }: { message: string | null | undefined }) {
  if (message === null || message === undefined || message === "") return null;
  return (
    <p className={styles.error} role="alert">
      {message}
    </p>
  );
}

/** The message of a rejected action, for {@link ActionError}. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
