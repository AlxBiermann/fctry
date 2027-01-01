import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { FctryError } from "@fctry/core";

const scope = "orchestration:read orchestration:operate";
const signInMs = 5 * 60_000;
const callbackPath = "/callback";

/** Only local T3 servers. Neither discovery nor a redirect may send a credential off this origin. */
export function localEndpoint(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/mcp" && url.pathname !== "/mcp/")
  ) {
    throw new FctryError(
      "invalid_input",
      "Use the local T3 Code MCP URL, such as http://127.0.0.1:3773/mcp, without credentials or parameters.",
    );
  }
  return new URL("/mcp", url).href;
}

export interface Grant {
  endpoint: string;
  token: string;
  expiresAt: string;
}

export async function revoke(grant: Grant): Promise<boolean> {
  try {
    const response = await fetch(new URL("/oauth/mcp/revoke", grant.endpoint), {
      method: "POST",
      body: new URLSearchParams({ token: grant.token, token_type_hint: "access_token" }),
      signal: AbortSignal.timeout(3000),
      redirect: "error",
    });
    return response.ok;
  } catch {
    return false;
  }
}

export interface SignIn {
  endpoint: string;
  expiresAt: string;
  url: string;
  close(): void;
}

/** The only browser-facing endpoint is a one-use, random-state loopback callback. The MCP SDK
 * handles registration, discovery, PKCE and issuer validation. No verifier persists after login. */
export async function beginSignIn(
  endpoint: string,
  lifetime: AbortSignal,
  done: (result: Grant | string) => string | undefined,
): Promise<SignIn> {
  const origin = new URL(endpoint).origin;
  const state = randomUUID();
  const controller = new AbortController();
  const { signal } = controller;
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Cannot listen for T3 Code sign-in.");
  }
  const callback = new URL(`http://127.0.0.1:${String(address.port)}${callbackPath}`);
  const expiresAt = new Date(Date.now() + signInMs).toISOString();
  const timer = setTimeout(() => {
    close();
    done("Sign-in timed out. Connect again to get a new link.");
  }, signInMs);
  timer.unref();
  server.unref();
  function close() {
    lifetime.removeEventListener("abort", close);
    clearTimeout(timer);
    controller.abort();
    server.close();
  }
  // The plugin can unload while the MCP server is still answering discovery.
  if (lifetime.aborted) {
    close();
    throw new FctryError("conflict", "The T3 Code plugin was unloaded.");
  }
  lifetime.addEventListener("abort", close, { once: true });
  let information: StoredOAuthClientInformation | undefined;
  let discovery: OAuthDiscoveryState | undefined;
  let verifier: string | undefined;
  let tokens: StoredOAuthTokens | undefined;
  let url: string | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl: callback.href,
    clientMetadata: {
      client_name: "fctry",
      redirect_uris: [callback.href],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    state: () => state,
    clientInformation: () => information,
    saveClientInformation(value) {
      information = value;
    },
    discoveryState: () => discovery,
    saveDiscoveryState(value) {
      discovery = value;
    },
    tokens: () => tokens,
    saveTokens(value) {
      tokens = value;
    },
    saveCodeVerifier(value) {
      verifier = value;
    },
    codeVerifier() {
      if (!verifier) throw new Error("No pending verifier.");
      return verifier;
    },
    redirectToAuthorization(target) {
      if (
        target.origin !== origin ||
        target.pathname !== "/oauth/mcp/authorize" ||
        target.username ||
        target.password ||
        target.searchParams.get("state") !== state ||
        target.searchParams.get("redirect_uri") !== callback.href
      )
        throw new Error("Unexpected sign-in URL.");
      url = target.href;
    },
  };
  const options = {
    serverUrl: endpoint,
    scope,
    async fetchFn(input: URL | string, init?: RequestInit) {
      const target = new URL(input);
      if (target.origin !== origin) throw new Error("Unexpected sign-in server.");
      const abort = AbortSignal.any([
        signal,
        AbortSignal.timeout(10_000),
        ...(init?.signal ? [init.signal] : []),
      ]);
      return fetch(target, { ...init, redirect: "error", signal: abort });
    },
  };
  let consumed = false;
  server.on("request", (req, res) => {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Connection", "close");
    const target = URL.parse(req.url ?? "", callback.origin);
    if (
      consumed ||
      signal.aborted ||
      req.method !== "GET" ||
      req.headers.host !== callback.host ||
      target?.origin !== callback.origin ||
      target.pathname !== callback.pathname ||
      target.searchParams.get("state") !== state ||
      !url
    ) {
      res.writeHead(400).end("This sign-in link is invalid or has expired.");
      return;
    }
    consumed = true;
    const finish = (result: Grant | string) => {
      if (signal.aborted) {
        if (typeof result !== "string") void revoke(result);
        res.writeHead(410).end("Sign-in cancelled.");
        return;
      }
      close();
      const failure = done(result) ?? (typeof result === "string" ? result : null);
      res
        .writeHead(failure ? 400 : 200)
        .end(failure ?? "T3 Code connected. Return to fctry. You can close this tab.");
    };
    const authorizationCode = target.searchParams.get("code");
    const iss = target.searchParams.get("iss");
    if (!authorizationCode || iss !== origin || target.searchParams.has("error")) {
      finish("T3 Code did not approve this sign-in. Return to fctry and try again.");
      return;
    }
    void auth(provider, { ...options, authorizationCode, iss })
      .then((result) => {
        if (
          result !== "AUTHORIZED" ||
          !tokens?.access_token ||
          !tokens.expires_in ||
          tokens.expires_in <= 0 ||
          tokens.token_type.toLowerCase() !== "bearer"
        )
          throw new Error("Missing grant.");
        const grant = {
          endpoint,
          token: tokens.access_token,
          expiresAt: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
        };
        if (!tokens.scope?.split(" ").includes("orchestration:operate")) {
          void revoke(grant);
          finish(
            "Read-only access cannot start an agent. Connect again and choose Supervised in T3 Code.",
          );
          return;
        }
        finish(grant);
      })
      .catch(() => {
        finish("T3 Code sign-in failed. Return to fctry and connect again.");
      });
  });
  try {
    if ((await auth(provider, options)) !== "REDIRECT" || !url) throw new Error("No sign-in link.");
    return { endpoint, expiresAt, url, close };
  } catch {
    close();
    throw new FctryError(
      "conflict",
      "Could not start sign-in. Open T3 Code and check its local MCP URL in Sharing & access.",
    );
  }
}
