import { useId } from "react";
import styles from "./Sidebar.module.css";

export interface ProjectOption {
  id: string;
  name: string;
}

export interface ProjectSwitcherProps {
  projects: readonly ProjectOption[];
  /** Selected project id; `null` is `All projects`. */
  value: string | null;
  onChange: (value: string | null) => void;
}

/** Chooses `All projects` or one project for every view. */
export function ProjectSwitcher({ projects, value, onChange }: ProjectSwitcherProps) {
  const id = useId();
  return (
    <div className={styles.switcher}>
      <label htmlFor={id} className="visually-hidden">
        Project
      </label>
      <span className={styles.selectWrap}>
        <select
          id={id}
          className={styles.select}
          value={value ?? ""}
          onChange={(event) => {
            onChange(event.target.value === "" ? null : event.target.value);
          }}
        >
          <option value="">All projects</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </span>
    </div>
  );
}
