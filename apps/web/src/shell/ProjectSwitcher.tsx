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

/**
 * Chooses `All projects` or one project for every view. On the icon rail the select shrinks to a
 * square showing `All` or the first two letters of the project.
 */
export function ProjectSwitcher({ projects, value, onChange }: ProjectSwitcherProps) {
  const id = useId();
  const name = projects.find((project) => project.id === value)?.name ?? "All projects";
  return (
    <div className={styles.switcher}>
      <label htmlFor={id} className="visually-hidden">
        Project
      </label>
      <span className={styles.selectWrap} data-short={value === null ? "All" : name.slice(0, 2)}>
        <select
          id={id}
          className={styles.select}
          title={name}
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
