import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { FctryError, type CommandOutput, type PluginServerApi } from "@fctry/core";
import { z } from "zod";
import { requirePrivateFile } from "../../packages/engine/src/private-files.ts";
import { canonical, listT3Projects } from "./t3-protocol.ts";
import { beginSignIn, localEndpoint, revoke, type Grant, type SignIn } from "./auth.ts";
import { createT3Client } from "./client.ts";

const grantSchema = z.strictObject({
  endpoint: z.string().transform(localEndpoint),
  token: z.string().min(1),
  expiresAt: z.iso.datetime(),
});

// Never relay raw diagnostics, command paths or provider options to Settings.
const catalog = z.object({
  providers: z.array(
    z.object({
      providerInstanceId: z.string().min(1),
      displayName: z.string().nullish(),
      runtimeModes: z.array(z.string()).nullish(),
      models: z.array(z.object({ id: z.string().min(1), label: z.string().nullish() })),
    }),
  ),
});

const signInHint = "Connect T3 Code in Settings → Agents.";
const grantKey = "connection";
const invalidGrant = "The saved connection cannot be read. Disconnect T3 Code and sign in again.";
const stillRunning =
  "Stop the open T3 Code runs in Agents before changing the server or disconnecting.";

/** One outbound, human-approved login per daemon. Tokens stay out of commands, runs and events.
 * A new login to the same server can restore a run after its previous access was revoked. */
export class T3Access {
  readonly #api: PluginServerApi;
  readonly #legacyFile: string;
  readonly #lifetime = new AbortController();
  #grant: Grant | null = null;
  #pending: SignIn | null = null;
  #message: string | null = null;
  #endpoint: string | null = null;
  #signingIn = false;
  #denied = false;

  constructor(api: PluginServerApi) {
    this.#api = api;
    this.#legacyFile = join(api.home, "secrets", "t3.connection.json");
    try {
      const saved = api.secrets.get(grantKey);
      if (saved === undefined) {
        // The pre-plugin connector kept its own private file. Only replace it after the SDK
        // has persisted a validated grant. Never overwrite an existing plugin login.
        requirePrivateFile(this.#legacyFile);
        const grant = grantSchema.parse(JSON.parse(readFileSync(this.#legacyFile, "utf8")));
        api.secrets.set(grantKey, JSON.stringify(grant));
        rmSync(this.#legacyFile);
        this.#grant = grant;
      } else {
        this.#grant = grantSchema.parse(JSON.parse(saved));
      }
      this.#endpoint = this.#grant.endpoint;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.#message = invalidGrant;
    }
  }

  status(): CommandOutput<"t3.status"> {
    if (this.#pending) {
      const { endpoint, expiresAt } = this.#pending;
      return { status: "pending", endpoint, expiresAt, message: null };
    }
    const grant = this.#grant;
    const expired = grant && Date.parse(grant.expiresAt) <= Date.now();
    return {
      status:
        this.#denied || (this.#message && !grant)
          ? "error"
          : expired
            ? "expired"
            : grant
              ? "connected"
              : "disconnected",
      endpoint: grant?.endpoint ?? this.#endpoint,
      expiresAt: grant?.expiresAt ?? null,
      message: this.#message ?? (expired ? "Access expired. Sign in again to reconnect." : null),
    };
  }

  #active() {
    return this.#api.agents.hasOpen();
  }

  #requireLoaded() {
    if (this.#lifetime.signal.aborted)
      throw new FctryError("conflict", "The T3 Code plugin was unloaded.");
  }

  async connect(value: string) {
    this.#requireLoaded();
    const endpoint = localEndpoint(value);
    if (this.#signingIn) throw new FctryError("conflict", "A sign-in is already starting.");
    if (this.#grant && this.#grant.endpoint !== endpoint && this.#active())
      throw new FctryError("conflict", stillRunning);
    this.#pending?.close();
    this.#pending = null;
    this.#endpoint = endpoint;
    this.#signingIn = true;
    try {
      const signIn = await beginSignIn(endpoint, this.#lifetime.signal, (result) => {
        if (this.#lifetime.signal.aborted || this.#pending !== signIn) return "Sign-in cancelled.";
        this.#pending = null;
        if (typeof result === "string") {
          this.#message = result;
          return;
        }
        const previous = this.#grant;
        if (previous && previous.endpoint !== endpoint && this.#active()) {
          this.#message = stillRunning;
          void revoke(result);
          return this.#message;
        }
        try {
          this.#api.secrets.set(grantKey, JSON.stringify(result));
          this.#grant = result;
          this.#denied = false;
          this.#message = null;
          if (previous && previous.token !== result.token) void revoke(previous);
        } catch {
          this.#message = "Could not save the T3 Code login. Check permissions in the fctry home.";
          void revoke(result);
          return this.#message;
        }
      });
      this.#requireLoaded();
      this.#pending = signIn;
      return { url: signIn.url, expiresAt: signIn.expiresAt };
    } finally {
      this.#signingIn = false;
    }
  }

  endpoint() {
    const grant = this.#grant;
    if (!grant || this.#denied || Date.parse(grant.expiresAt) <= Date.now()) {
      throw new FctryError("conflict", this.status().message ?? signInHint);
    }
    return grant.endpoint;
  }

  client(endpoint: string) {
    return createT3Client(
      endpoint,
      this.#api.plugin.version,
      this.#lifetime.signal,
      () => {
        const grant = this.#grant;
        if (
          !grant ||
          this.#lifetime.signal.aborted ||
          grant.endpoint !== endpoint ||
          this.#denied ||
          Date.parse(grant.expiresAt) <= Date.now()
        )
          throw new Error(signInHint);
        return grant.token;
      },
      (token) => {
        if (this.#grant?.token !== token) return;
        this.#denied = true;
        this.#message = "T3 Code rejected access. Sign in again and select Supervised.";
      },
    );
  }

  async check() {
    const grant = this.#grant;
    const client = this.client(this.endpoint());
    try {
      const roots = (await listT3Projects(client)).map((row) => ({
        path: canonical(row.workspaceRoot),
        selection: row.defaultModelSelection,
      }));
      const matched: string[] = [];
      const missing: string[] = [];
      const needsModel: string[] = [];
      const projects = (await this.#api.call("project.list", {})) as CommandOutput<"project.list">;
      for (const project of projects) {
        const path = canonical(project.repoPath);
        const matches = roots.filter((candidate) => path !== null && candidate.path === path);
        (matches.length === 1 ? matched : missing).push(project.name);
        if (matches.length === 1 && matches[0]?.selection === null) needsModel.push(project.name);
      }
      // Older versions can still run a project's default even if catalog access is unavailable.
      const available = catalog.safeParse(
        await client.call("orchestrator_capabilities", {}).catch(() => null),
      );
      // Unsupported catalog reads are optional. A rejected or superseded login invalidates
      // the entire check, including any project matches collected with the previous token.
      if (this.#grant !== grant || this.#denied || this.#lifetime.signal.aborted)
        throw new Error("T3 Code access changed during the check.");
      const providers = (available.data?.providers ?? [])
        .filter(
          (provider) =>
            !provider.runtimeModes || provider.runtimeModes.includes("approval-required"),
        )
        .map((provider) => ({
          id: provider.providerInstanceId,
          name: provider.displayName ?? provider.providerInstanceId,
          models: provider.models.map((model) => ({ id: model.id, name: model.label ?? model.id })),
        }));
      return { matched, missing, needsModel, providers };
    } catch {
      throw new FctryError(
        "conflict",
        this.#message ?? "Could not list T3 Code projects. Open T3 Code and check the connection.",
      );
    } finally {
      await client.close();
    }
  }

  async disconnect() {
    if (this.#signingIn)
      throw new FctryError("conflict", "Sign-in is starting. Try again shortly.");
    if (this.#pending) {
      this.#pending.close();
      this.#pending = null;
      if (!this.#denied) this.#message = null;
      return this.status();
    }
    if (this.#active()) throw new FctryError("conflict", stillRunning);
    const previous = this.#grant;
    // A daemon may have stopped between saving a migration and retiring the old file.
    // Disconnect must never restore that old login on the next activation.
    requirePrivateFile(this.#legacyFile);
    rmSync(this.#legacyFile, { force: true });
    this.#api.secrets.delete(grantKey);
    this.#grant = null;
    this.#denied = false;
    this.#message = null;
    this.#endpoint = null;
    const result = this.status();
    if (previous && !(await revoke(previous)))
      result.message =
        "Disconnected locally. Revoke the old session in T3 Code → Sharing & access.";
    return result;
  }

  close() {
    this.#lifetime.abort();
    this.#pending = null;
    this.#grant = null;
  }
}
