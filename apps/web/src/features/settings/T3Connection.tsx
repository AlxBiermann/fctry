import type { CommandOutput } from "@fctry/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Field, Input, TextButton, buttonClassName } from "../../components/index.ts";
import { useAction } from "../../lib/action.ts";
import { errorText, rpc, rpcQuery } from "../../lib/rpc.ts";
import { ActionError, AdminSection } from "./AdminLayout.tsx";
import styles from "./T3Connection.module.css";

type Status = CommandOutput<"t3.status">;
type Match = CommandOutput<"t3.check">;

const projectNames = new Intl.ListFormat("en", { type: "conjunction" });

function ProjectMatch({ match }: { match: Match }) {
  const { matched, missing, needsModel, providers } = match;
  return (
    <div role="status" className={styles.result}>
      <strong>Connection verified</strong>
      {matched.length > 0 ? <p>Matching folders for {projectNames.format(matched)}.</p> : null}
      {needsModel.length ? (
        <p>
          Choose a provider and model for {projectNames.format(needsModel)} below, or set a project
          default in T3 Code.
        </p>
      ) : null}
      {missing.length > 0 ? (
        <p>
          Open the same repository folder once in T3 Code for {projectNames.format(missing)}. Then
          check again.
        </p>
      ) : matched.length ? null : (
        <p>Add a project to fctry to check its folder.</p>
      )}
      {providers.length ? (
        <p className="t-meta">Provider and model suggestions are available in Processes.</p>
      ) : null}
      <datalist id="fctry-t3-providers">
        {providers.map((provider) => (
          <option key={provider.id} value={provider.id} label={provider.name} />
        ))}
      </datalist>
      {providers.map((provider) => (
        <datalist key={provider.id} id={`fctry-t3-models-${encodeURIComponent(provider.id)}`}>
          {provider.models.map((model) => (
            <option key={model.id} value={model.id} label={model.name} />
          ))}
        </datalist>
      ))}
    </div>
  );
}

function connectionNote(status: Status) {
  switch (status.status) {
    case "pending":
      return "Waiting for approval in T3 Code. Choose Supervised to start threads and keep control of commands and edits.";
    case "connected":
      return (
        <>
          Signed in on this machine at <span className="mono">{status.endpoint}</span>
          {status.expiresAt && (
            <>
              {" "}
              until <time dateTime={status.expiresAt}>{status.expiresAt.slice(0, 10)}</time>
            </>
          )}
          . Choose T3 Code for a role in Processes below.
        </>
      );
    case "expired":
    case "error":
      return "Sign in again to restore access to your threads.";
    case "disconnected":
      return "Optional. Follow supervised threads and answer questions here. Approve commands and edits in T3 Code.";
  }
}

/** Connection state belongs to this daemon, independently of per-process role preferences. */
export function T3Connection() {
  const query = useQuery({
    ...rpcQuery("t3.status", {}),
    refetchOnWindowFocus: "always",
    refetchInterval: (query) => (query.state.data?.status === "pending" ? 1500 : false),
  });
  const action = useAction([["t3.status"]]);
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState("");
  const [signIn, setSignIn] = useState<CommandOutput<"t3.connect">>();
  const [match, setMatch] = useState<Match>();
  const [notice, setNotice] = useState<string | null>(null);
  const status = query.data;
  const waiting = status?.status === "pending";
  const connected = status?.status === "connected";
  const busy = action.pending;

  function disconnect() {
    action.run(async () => {
      const result = await rpc("t3.disconnect", {});
      setMatch(undefined);
      setEditing(false);
      setSignIn(undefined);
      setNotice(result.status === "disconnected" ? result.message : null);
    });
  }

  return (
    <div id="t3-connection" className={styles.connection}>
      <AdminSection
        title="T3 Code"
        note={status ? <span role="status">{connectionNote(status)}</span> : undefined}
        actions={
          status && !editing ? (
            <>
              {connected ? (
                <TextButton
                  disabled={busy}
                  onClick={() => {
                    setMatch(undefined);
                    action.run(async () => {
                      try {
                        setMatch(await rpc("t3.check", {}));
                      } catch (error) {
                        // The server can revoke an otherwise unexpired sign-in.
                        await query.refetch();
                        throw error;
                      }
                    });
                  }}
                >
                  Check projects and models
                </TextButton>
              ) : null}
              {!waiting ? (
                <TextButton
                  disabled={busy}
                  onClick={() => {
                    setAddress(status.endpoint ?? "");
                    setEditing(true);
                    setMatch(undefined);
                    setNotice(null);
                  }}
                >
                  {connected ? "Change sign-in" : "Connect T3 Code"}
                </TextButton>
              ) : null}
              {status.status !== "disconnected" ? (
                <TextButton disabled={busy} onClick={disconnect}>
                  {waiting ? "Cancel sign-in" : "Disconnect"}
                </TextButton>
              ) : null}
            </>
          ) : undefined
        }
      >
        {editing && !waiting ? (
          <form
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || !address.trim()) return;
              action.run(async () => {
                const login = await rpc("t3.connect", { endpoint: address.trim() });
                setSignIn(login);
                setEditing(false);
              });
            }}
          >
            <Field
              label="Local MCP URL"
              hint={
                <>
                  In T3 Code, open Settings → Sharing &amp; access or run{" "}
                  <span className="mono">t3 mcp url</span>. Sign in on the same machine as fctry.
                </>
              }
            >
              {(control) => (
                <Input
                  {...control}
                  type="url"
                  required
                  machine
                  placeholder="http://127.0.0.1:3773/mcp"
                  value={address}
                  disabled={busy}
                  onChange={(event) => {
                    setAddress(event.currentTarget.value);
                  }}
                  spellCheck={false}
                  autoComplete="off"
                />
              )}
            </Field>
            <div className={styles.actions}>
              <Button type="submit" disabled={busy || !address.trim()}>
                Get sign-in link
              </Button>
              <TextButton
                disabled={busy}
                onClick={() => {
                  setEditing(false);
                }}
              >
                Cancel
              </TextButton>
            </div>
            <p className="t-meta">
              One sign-in covers all projects on this machine. Only roles you assign to T3 Code will
              use it.
            </p>
          </form>
        ) : null}
        {waiting ? (
          <div className={styles.actions}>
            {signIn?.expiresAt === status.expiresAt ? (
              <a
                className={buttonClassName}
                href={signIn.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open T3 Code sign-in ↗
              </a>
            ) : (
              <p className="t-meta">Use the link you just requested or cancel to get a new link.</p>
            )}
            <p className="t-meta">The link expires in five minutes.</p>
          </div>
        ) : null}
        {connected && match ? <ProjectMatch match={match} /> : null}
        {notice ? <p role="status">{notice}</p> : null}
        <ActionError
          message={query.error ? errorText(query.error) : (action.error ?? status?.message)}
        />
      </AdminSection>
    </div>
  );
}
