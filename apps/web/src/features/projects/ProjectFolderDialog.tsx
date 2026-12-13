import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button, Input, TextButton } from "../../components/index.ts";
import { Modal } from "../../lib/Modal.tsx";
import { rpcQuery } from "../../lib/rpc.ts";
import { ActionError, Checkbox } from "../settings/AdminLayout.tsx";
import styles from "./ProjectFolderDialog.module.css";

interface ProjectFolderDialogProps {
  initialPath: string;
  onChoose: (path: string) => void;
  onClose: () => void;
}

export function ProjectFolderDialog({ initialPath, onChoose, onClose }: ProjectFolderDialogProps) {
  const [path, setPath] = useState(initialPath.startsWith("/") ? initialPath : undefined);
  const [hidden, setHidden] = useState(false);
  const [filter, setFilter] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const listing = useQuery({
    ...rpcQuery("project.browse", { path, hidden }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const { data } = listing;
  const current = data?.path ?? path;
  const needle = filter.toLowerCase();
  const folders = needle
    ? data?.folders.filter((name) => name.toLowerCase().includes(needle))
    : data?.folders;

  function openFolder(next: string | undefined) {
    setPath(next);
    setFilter("");
    search.current?.focus();
  }

  return (
    <Modal
      title="Choose project folder"
      sentence={
        <code className={styles.path} role="status" dir="ltr">
          {current ?? "Home folder"}
        </code>
      }
      onClose={onClose}
      buttons={
        <Button
          disabled={!listing.isSuccess}
          onClick={(event) => {
            if (!data) return;
            event.currentTarget.closest("dialog")?.close();
            onChoose(data.path);
          }}
        >
          Use this folder
        </Button>
      }
    >
      <div className={styles.tools}>
        <TextButton
          disabled={path === undefined}
          onClick={() => {
            openFolder(undefined);
          }}
        >
          Home
        </TextButton>
        <TextButton
          disabled={!current || current === "/"}
          onClick={() => {
            if (current) openFolder(current.slice(0, Math.max(1, current.lastIndexOf("/"))));
          }}
        >
          Up
        </TextButton>
        <Checkbox
          label="Show hidden"
          checked={hidden}
          onChange={(event) => {
            setHidden(event.currentTarget.checked);
          }}
        />
      </div>
      <Input
        ref={search}
        inputMode="search"
        role="searchbox"
        aria-label="Filter folders"
        placeholder="Filter folders"
        autoComplete="off"
        spellCheck={false}
        value={filter}
        onChange={(event) => {
          setFilter(event.currentTarget.value);
        }}
      />
      <div className={styles.listing} key={current} aria-busy={listing.isPending}>
        {listing.isPending ? <p role="status">Loading folders…</p> : null}
        {listing.isError ? (
          <div>
            <ActionError message={listing.error.message} />
            <TextButton
              onClick={() => {
                void listing.refetch();
              }}
            >
              Try again
            </TextButton>
          </div>
        ) : null}
        {folders?.length === 0 ? (
          <p role="status">{needle ? "No matching folders." : "No subfolders to show."}</p>
        ) : null}
        {data && folders && folders.length > 0 ? (
          <ul aria-label="Folders">
            {folders.map((name) => (
              <li key={name}>
                <button
                  type="button"
                  className={styles.folder}
                  onClick={() => {
                    openFolder(data.path === "/" ? `/${name}` : `${data.path}/${name}`);
                  }}
                >
                  <bdi>{name}</bdi>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Modal>
  );
}
