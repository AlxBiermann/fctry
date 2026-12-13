import type { ReactNode } from "react";
import styles from "./MachinePanel.module.css";

export interface MachinePanelProps {
  /** The command or file the output came from. */
  caption: string;
  /** The parent already labels the snippet. Keep its accessible region name. */
  hideCaption?: boolean;
  /** Short state on the right of the caption bar, e.g. `exit 1`. */
  badge?: ReactNode;
  /** Colours the badge: `hold` for a red result, `go` for a green one. */
  tone?: "hold" | "go";
  /** Keep line breaks and wrap nothing: for transcripts and reports. */
  pre?: boolean;
  children: ReactNode;
}

/** Machine output on its own dark panel, captioned with where it came from. Never for prose. */
export function MachinePanel({
  caption,
  hideCaption,
  badge,
  tone,
  pre = false,
  children,
}: MachinePanelProps) {
  return (
    <figure className={styles.panel}>
      {hideCaption ? null : (
        <figcaption className={styles.caption}>
          <span className={styles.name}>{caption}</span>
          {badge === undefined ? null : (
            <span className={styles.badge} data-tone={tone}>
              {badge}
            </span>
          )}
        </figcaption>
      )}
      {pre ? (
        <pre className={styles.body} role="region" aria-label={caption} tabIndex={0}>
          {children}
        </pre>
      ) : (
        <div className={styles.body} role="region" aria-label={caption} tabIndex={0}>
          {children}
        </div>
      )}
    </figure>
  );
}
