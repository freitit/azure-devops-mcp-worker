# 07 â€” Cloudflare Workers Implementation Harness (MCP `2026-07-28`)

This document defines the binding **Cloudflare Workers implementation harness** for building and deploying a modern-only **MCP `2026-07-28`** server using Cloudflare's `agents` SDK, `@modelcontextprotocol/server` v2, and `@cloudflare/workers-oauth-provider`.

---

## 1. Stack and Package Baseline

| Package                              | Role                                        | Mandatory Usage Rule                                                                                                                                                                                                                       |
| ------------------------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agents`                             | Cloudflare Agents SDK (`agents/mcp/server`) | Provides `createMcpHandler` and `getMcpAuthContext` for stateless Workers serving.                                                                                                                                                         |
| `@modelcontextprotocol/server`       | Official MCP TypeScript SDK v2              | Optional peer dependency of `agents`; **MUST** match the exact version range required by the installed `agents` release. Provides `McpServer`, `inputRequired`, `acceptedContent`, `createRequestStateCodec`, and HTTP validation helpers. |
| `zod`                                | Runtime schema validation                   | Defines `inputSchema` / `outputSchema` on `server.registerTool(...)` with `.describe()` metadata.                                                                                                                                          |
| `@cloudflare/workers-oauth-provider` | OAuth 2.1 Authorization & Resource Server   | Provides `OAuthAuthorizationServer`, `OAuthResourceServer`, `OAuthProvider`, `insufficientScope`, and consent/upstream helpers.                                                                                                            |

### Prohibited Legacy Cloudflare & SDK v1 APIs

- **MUST NOT** use `McpAgent` (`agents/mcp`), `McpAgent.serve()`, or `McpAgent.serveSSE()`. `McpAgent` is deprecated, feature-frozen, and bound to Durable Object protocol sessions.
- **MUST NOT** install or import `@modelcontextprotocol/sdk` (v1) â€” `@modelcontextprotocol/server` v2 cannot run inside `McpAgent`, and SDK v1 mixes stateful legacy assumptions.
- **MUST NOT** pass SDK v1 options (`bus`, `transport`, `storage`, `sessionIdGenerator`, `onsessioninitialized`, `onsessionclosed`, `enableJsonResponse`, `eventStore`, `allowedHosts`, `allowedOrigins`, `enableDnsRebindingProtection`, `retryInterval`) to `createMcpHandler` â€” the Agents wrapper throws `TypeError` on any of them.

---

## 2. Wrangler Configuration (`wrangler.jsonc`) Harness

Every Cloudflare Worker serving MCP `2026-07-28` **MUST** configure the following baseline settings:

- **`compatibility_date`**: Set to a modern date (`>= 2026-06-01`).
- **`compatibility_flags`**:
  - `"nodejs_compat"`: **REQUIRED** by the Agents SDK and MCP SDK v2.
  - `"global_fetch_strictly_public"`: **REQUIRED** on any Worker acting as an OAuth Authorization Server with Client ID Metadata Documents (`clientIdMetadataDocumentEnabled: true`), preventing SSRF against private/internal network addresses when fetching client-supplied `client_id` metadata URLs.
- **`observability: { "enabled": true }`**: Use native Workers Logs/Traces instead of deprecated MCP protocol logging (`notifications/message`).
- **Bindings**:
  - **`kv_namespaces` (`OAUTH_KV`)**: Required on the Authorization Server Worker to persist OAuth grants, consent transactions, tokens, and CIMD metadata cache.
  - **`services` (`AUTH_SERVER`)**: Required on the MCP Resource Server Worker when using the recommended split-Worker OAuth topology so token validation runs over a private Service Binding with zero external network hops (and the MCP Worker needs no `OAUTH_KV`).
  - **Application State Bindings**: Configure `d1_databases`, `kv_namespaces`, `r2_buckets`, or `durable_objects` for cross-request domain state.

### Template A: Authorization Server Worker (`wrangler.jsonc`)

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "mcp-auth-server",
  "main": "src/index.ts",
  "compatibility_date": "2026-11-30",
  "compatibility_flags": ["nodejs_compat", "global_fetch_strictly_public"],
  "observability": {
    "enabled": true,
  },
  "vars": {
    "ISSUER": "https://auth.example.com",
    "MCP_SERVER_URL": "https://mcp.example.com/mcp",
  },
  "kv_namespaces": [
    {
      "binding": "OAUTH_KV",
      "id": "<YOUR_OAUTH_KV_NAMESPACE_ID>",
    },
  ],
}
```

### Template B: MCP Resource Server Worker (`wrangler.jsonc`)

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "mcp-resource-server",
  "main": "src/index.ts",
  "compatibility_date": "2026-11-30",
  "compatibility_flags": ["nodejs_compat"],
  "observability": {
    "enabled": true,
  },
  "vars": {
    "AUTH_SERVER_URL": "https://auth.example.com",
    "MCP_SERVER_URL": "https://mcp.example.com/mcp",
  },
  "services": [
    {
      "binding": "AUTH_SERVER",
      "service": "mcp-auth-server",
    },
  ],
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "mcp-app-db",
      "database_id": "<YOUR_D1_DATABASE_ID>",
    },
  ],
}
```

---

## 3. Stateless Server Factory and `createMcpHandler` Rules

### 3.1 Per-Request Factory Invariant

Pass a **factory function** (`McpServerFactory`) to `createMcpHandler(factory, options)`. Each incoming HTTP request receives a freshly constructed `McpServer` instance:

```typescript
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

function createServer(): McpServer {
  const server = new McpServer({
    name: "example-mcp-server",
    version: "1.0.0",
  });

  server.registerTool(
    "ping_status",
    {
      description: "Verify server readiness",
      inputSchema: z.object({}),
    },
    async () => ({
      content: [{ type: "text", text: "ok" }],
    }),
  );

  return server;
}

const mcpHandler = createMcpHandler(createServer, {
  route: "/mcp",
  legacy: "reject",
  allowedHostnames: ["mcp.example.com"],
  allowedOriginHostnames: ["app.example.com"],
  corsOptions: {
    origin: "https://app.example.com",
    methods: "POST, OPTIONS",
    headers: "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
    exposeHeaders: "",
    maxAge: 86400,
  },
});

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
```

- **NEVER** create a single global `McpServer` instance outside the factory â€” concurrent requests will fail with `"still serving another request"` or leak state.
- **ALWAYS** set `legacy: "reject"` â€” without it, `agents/mcp/server` defaults to `legacy: "stateless"`, silently accepting legacy `2025-*` traffic.
- **NEVER** `export default mcpHandler` directly â€” Wrangler interprets a function default export as a `WorkerEntrypoint` class. Always wrap inside an object `{ fetch(request, env, ctx) { ... } }` or an `OAuthResourceServer` / `OAuthProvider` instance.

### 3.2 `CreateMcpHandlerOptions` Modern-Only Reference

| Option                   | Type                        | Required / Recommended    | Modern `2026-07-28` Guidance                                                                                                                                                                                            |
| ------------------------ | --------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `route`                  | `string`                    | `"/mcp"`                  | Exact canonical MCP endpoint path. Non-matching paths return `404`.                                                                                                                                                     |
| `legacy`                 | `"stateless" \| "reject"`   | **MUST be `"reject"`**    | Enforces strict `2026-07-28` serving; rejects `initialize` and legacy traffic.                                                                                                                                          |
| `responseMode`           | `"auto" \| "json" \| "sse"` | `"auto"` (default)        | Use `"json"` instead of deprecated `enableJsonResponse` only if pre-result `notifications/progress` can be dropped (`subscriptions/listen` always uses SSE).                                                            |
| `corsOptions`            | `CORSOptions \| false`      | Modern-only object        | Set `methods: "POST, OPTIONS"` and omit `mcp-session-id` from `headers` and `exposeHeaders`.                                                                                                                            |
| `allowedHostnames`       | `string[]`                  | Custom domain hostnames   | Hostnames without scheme or port. Defaults cover `localhost` and `*.workers.dev`; **MUST** be set explicitly for custom domains.                                                                                        |
| `allowedOriginHostnames` | `string[] \| "*"`           | Explicit hostnames        | Hostnames without scheme or port (Origin check ignores scheme/port; requests without `Origin` pass). Pass `"*"` **ONLY** if upstream middleware already validates `Origin` (including rejecting opaque `null` Origins). |
| `authContext`            | `McpAuthContext`            | Optional                  | Inject `{ props }` when custom auth runs outside `OAuthResourceServer` / `OAuthProvider`.                                                                                                                               |
| `onerror`                | `(error: Error) => void`    | Recommended               | Hook for structured Workers observability / error logging.                                                                                                                                                              |
| `maxSubscriptions`       | `number`                    | Default `1024`            | Maximum concurrent `subscriptions/listen` streams per isolate.                                                                                                                                                          |
| `keepAliveMs`            | `number`                    | Default `15000`           | SSE comment (`:\r\n`) keep-alive interval for `subscriptions/listen`.                                                                                                                                                   |
| `maxRequestBodySize`     | `number`                    | Default `4194304` (4 MiB) | Upper bound on JSON-RPC POST body size (`413` if exceeded).                                                                                                                                                             |

### 3.3 Upstream Middleware & `handler.fetch(...)`

When custom Worker middleware validates auth or inspects the JSON body before invoking the MCP handler, call `mcpHandler.fetch(request, { authInfo, parsedBody })`:

- `createMcpHandler` performs **zero** Bearer token verification on its own; `authInfo` is passed straight into server factories and tool contexts.
- Passing `parsedBody` prevents double-reading the `Request` stream.

### 3.4 Module-Scope Handler & `handler.notify` Isolate Constraint

- Instantiate `const mcpHandler = createMcpHandler(...)` **once at module scope** (never inside `fetch()`) whenever using `subscriptions/listen` and `mcpHandler.notify`:
  - `mcpHandler.notify.toolsChanged()`
  - `mcpHandler.notify.promptsChanged()`
  - `mcpHandler.notify.resourcesChanged()`
  - `mcpHandler.notify.resourceUpdated(uri)`
- **Isolate-Locality Constraint**: Notification buses inside `createMcpHandler` are **in-memory per Worker isolate**. A `notify.*()` call in one isolate will **not** reach `subscriptions/listen` streams open on other Cloudflare edge isolates. Use short `ttlMs` cache hints as the primary freshness mechanism across distributed isolates, or coordinate via Durable Objects if cross-isolate push is required.

---

## 4. Tools, Auth Context, and Stateless MRTR Elicitation

### 4.1 Tool Registration & Results

Register tools via `server.registerTool(name, config, callback)` using Zod schemas and `.describe()` hints:

```typescript
server.registerTool(
  "calculate_metrics",
  {
    title: "Calculate Metrics",
    description: "Computes summary metrics for the given project.",
    inputSchema: z.object({
      project: z.string().describe("Azure DevOps project name"),
    }),
    outputSchema: z.object({
      openCount: z.number(),
    }),
  },
  async ({ project }) => {
    const payload = { openCount: 3 };
    return {
      structuredContent: payload,
      content: [{ type: "text", text: JSON.stringify(payload) }],
    };
  },
);
```

- Whenever `outputSchema` is declared, return **both** `structuredContent` and serialized JSON in a `text` block.
- For recoverable business or upstream API errors, return `{ isError: true, content: [{ type: "text", text: "..." }] }` so the LLM can self-correct.

### 4.2 Auth Context Access (`getMcpAuthContext`)

Call `getMcpAuthContext()` inside the server factory (for capability/role-based tool registration) and inside tool handlers:

```typescript
import { getMcpAuthContext } from "agents/mcp/server";

type AuthProps = { userId: string; permissions: string[] };

function createServer(): McpServer {
  const server = new McpServer({ name: "scoped-server", version: "1.0.0" });
  const props = getMcpAuthContext()?.props as AuthProps | undefined;

  if (props?.permissions.includes("admin")) {
    server.registerTool("admin_task", { description: "Admin only", inputSchema: z.object({}) }, async () => ({
      content: [{ type: "text", text: "Done" }],
    }));
  }

  return server;
}
```

- **Secret Hygiene**: `props` encrypted at rest by `workers-oauth-provider` often contain upstream OAuth tokens or secrets. **MUST NOT** log `props` or return raw credentials in tool outputs.

### 4.3 Stateless MRTR Elicitation (`inputRequired`, `acceptedContent`, `createRequestStateCodec`)

In `createMcpHandler`, elicitation uses **Multi Round-Trip Requests (MRTR)** so the Worker isolate **never suspends** waiting for a human:

1. Call `inputRequired(...)` from `@modelcontextprotocol/server` to return `resultType: "input_required"` with `elicitation/create` requests and an optional `requestState`.
2. On client retry, `context.mcpReq.inputResponses` contains **only** the immediately preceding round's responses (earlier rounds are **not** accumulated by the SDK).
3. Extract validated form responses using `acceptedContent(...)`.
4. Persist multi-round intermediate data inside `requestState` using `createRequestStateCodec`:

```typescript
import { createRequestStateCodec, McpServer } from "@modelcontextprotocol/server";

const stateCodec = createRequestStateCodec<{ step: number; draftId: string }>({
  key: env.REQUEST_STATE_HMAC_SECRET, // Secret >= 32 bytes (256 bits), shared across all isolates
  ttlSeconds: 600,
  bind: (context) => `${context.mcpReq.method}\0${context.http?.authInfo?.clientId ?? ""}`,
});

const server = new McpServer(
  { name: "mrtr-server", version: "1.0.0" },
  {
    requestState: {
      verify: stateCodec.verify,
    },
  },
);
```

- **Key Requirement**: `key` **MUST** be at least 32 bytes (256 bits) stored in a Cloudflare Worker Secret so every Worker isolate verifies `requestState` identically.
- **Integrity vs. Confidentiality**: `createRequestStateCodec` is **HMAC-SHA256 signed, not encrypted**â€”the client can base64url-decode `requestState` and read its payload. **NEVER** place secrets inside `requestState`; encrypt with Web Crypto AEAD (`AES-GCM`) if confidentiality is required.
- Inside the handler, read verified state via `context.mcpReq.requestState<T>()`.

---

## 5. Cloudflare OAuth 2.1 Architecture (`@cloudflare/workers-oauth-provider`)

### 5.1 Topology A (Recommended): Split Workers via Service Binding

Separate the **Authorization Server (`OAuthAuthorizationServer`)** and **MCP Resource Server (`OAuthResourceServer`)** into two Workers connected by a Service Binding (`AUTH_SERVER`).

#### Authorization Server Worker

```typescript
import { AuthorizationError, OAuthAuthorizationServer, type AuthRequest } from "@cloudflare/workers-oauth-provider";
import { WorkerEntrypoint } from "cloudflare:workers";

const SCOPES = ["mcp:read", "mcp:write", "offline_access"];

function createAuthServer(env: AuthEnv): OAuthAuthorizationServer<AuthEnv> {
  return new OAuthAuthorizationServer<AuthEnv>({
    issuer: env.ISSUER,
    resources: [env.MCP_SERVER_URL],
    scopesSupported: SCOPES,
    clientIdMetadataDocumentEnabled: true,
    // Omit clientRegistrationEndpoint for modern-only CIMD + pre-registered clients.
  });
}

export default class AuthServer extends WorkerEntrypoint<AuthEnv> {
  async fetch(request: Request): Promise<Response> {
    const authServer = createAuthServer(this.env);
    const { pathname } = new URL(request.url);

    if (pathname === "/authorize") {
      try {
        return await handleAuthorize(request, authServer, this.env);
      } catch (error) {
        if (!(error instanceof AuthorizationError)) throw error;
        if (error.redirectTo) return Response.redirect(error.redirectTo, 302);
        return new Response(error.description, { status: 400 });
      }
    }

    return authServer.fetch(request, this.env, this.ctx);
  }

  validateToken(resource: string, token: string) {
    return createAuthServer(this.env).validateToken(resource, token, this.env);
  }
}
```

#### MCP Resource Server Worker

```typescript
import { OAuthResourceServer, insufficientScope, type AuthorizationServerBinding } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";

type AuthProps = { userId: string };

interface ResourceEnv {
  AUTH_SERVER: AuthorizationServerBinding<AuthProps>;
  AUTH_SERVER_URL: string;
  MCP_SERVER_URL: string;
}

const mcpHandler = createMcpHandler(createServer, {
  route: "/mcp",
  legacy: "reject",
});

export default new OAuthResourceServer<ResourceEnv, AuthProps>({
  resourceMetadata: {
    resource: env.MCP_SERVER_URL, // Exact URL clients connect to; tokens for other resources are rejected.
    authorization_servers: [env.AUTH_SERVER_URL],
  },
  requiredScopes: ["mcp:read"], // Advertised in RFC 9728 + 401; NOT automatically enforced!
  validateToken: (workerEnv) => workerEnv.AUTH_SERVER.validateToken,
  handler: {
    fetch(request, workerEnv, ctx) {
      if (!ctx.auth.scope.includes("mcp:read")) {
        return insufficientScope(ctx.auth, ["mcp:read"]);
      }
      return mcpHandler(request, workerEnv, ctx);
    },
  },
});
```

**Critical Cloudflare OAuth Invariants**:

1. **`requiredScopes` Is Advertised, Not Enforced**: `OAuthResourceServer` publishes `requiredScopes` in RFC 9728 metadata and `401` challenges, but **does not enforce scopes on requests**. Always check `ctx.auth.scope` inside `handler.fetch` (honoring any scope hierarchy) and return `insufficientScope(ctx.auth, requiredScopesForOp)` to trigger `403` step-up authorization.
2. **Exact Resource URI Match**: `resourceMetadata.resource` (`MCP_SERVER_URL`) **MUST** exactly equal the canonical HTTPS URL MCP clients connect to (`http://` is accepted only for loopback hosts during local development).
3. **`offline_access` Separation**: List `offline_access` only in `OAuthAuthorizationServer.scopesSupported`, never in resource `requiredScopes` (the library strips it from resource metadata automatically).
4. **No `:` in `userId`**: The `userId` passed to `completeAuthorization()` **MUST NOT** contain `:` (internal separator in issued opaque tokens). Encode or hash external subject IDs (e.g., emails) before passing them as `userId`.

### 5.2 Topology B: Single-Worker Co-Hosted (`OAuthProvider` or Co-Hosted Classes)

When running both Authorization Server and MCP Resource Server in one Worker:

- Use `OAuthProvider` (or `OAuthAuthorizationServer` + `OAuthResourceServer` with `validateToken: (env) => (resource, token) => authServer.validateToken(resource, token, env)`).
- Set `clientIdMetadataDocumentEnabled: true`, ensure `global_fetch_strictly_public` is enabled in `wrangler.jsonc`, and omit `clientRegistrationEndpoint` for modern-only compliance.

### 5.3 Mandatory Secure Consent Page Harness

Never trust raw query/form parameters or render unescaped client metadata on `/authorize`. Use `workers-oauth-provider` consent helpers from `authServer.getOAuthApi(env)` (or `env.OAUTH_PROVIDER`):

| Helper                                                | Purpose                                                                                                                                                                                             |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parseAuthRequest(request)`                           | Validates `client_id`, `redirect_uri`, `resource`, and PKCE. Throws `AuthorizationError`.                                                                                                           |
| `describeConsent(authRequest)`                        | Returns `clientName`, `clientDomain` (verified CIMD domain), `redirectHost`, `redirectIsLoopback`, `scope`. **MUST** HTML-escape every string and show a warning if `redirectIsLoopback` is `true`. |
| `beginConsent(authRequest)`                           | Stores the request server-side and returns a single-use `handle` + `headers` (`__Host-` browser-bound cookie + anti-framing headers). Render **only** `handle` in the HTML form.                    |
| `approveConsent(request, handle, options?)`           | Validates `handle` against the `__Host-` cookie and returns `{ request: storedAuthRequest, headers }`.                                                                                              |
| `denyConsent(request, handle)`                        | Returns redirect headers with `access_denied`.                                                                                                                                                      |
| `isConsentRemembered(request, authRequest, remember)` | Checks whether consent was previously remembered (`remember` passed to `approveConsent`).                                                                                                           |

- Pass `approved.request` (retrieved from server storage, **never** parsed from the POST body) to `completeAuthorization(...)`.
- Redirect on `AuthorizationError` **only** when `error.redirectTo` is populated; otherwise return a local `400` response.
- If calling `lookupClient` or `exchangeToken` directly, handle `CimdFetchError` explicitly.

### 5.4 Third-Party Upstream OAuth Sign-In (Confused Deputy Prevention)

When signing users in through an upstream IdP (GitHub, Google, Microsoft Entra ID):

1. **Consent First**: Always complete `beginConsent()` and `approveConsent()` **before** redirecting to the upstream IdP so an attacker's client cannot piggyback on an existing upstream session.
2. **Browser-Bound State**: Call `beginUpstream(approved.request, { data: { verifier }, headers: approved.headers })` with PKCE `S256`, and verify via `finishUpstream(request)` in `/callback` (binds `state` to the `__Host-` cookie).
3. **Refresh & Rate-Limit Errors**: Handle upstream token refresh inside `tokenExchangeCallback`:
   - Throw `new OAuthError("invalid_grant", { description: "..." })` when the upstream revokes access (auto-revokes the MCP grant).
   - Throw `new OAuthError("temporarily_unavailable", { statusCode: 429, headers: { "Retry-After": "..." }, description: "..." })` when upstream rate-limits.

---

## 6. Durable Cross-Request State on Cloudflare Workers

Because `createMcpHandler` isolates every request with a fresh `McpServer`, persist cross-request state using Cloudflare bindings keyed by authenticated `userId` (`getMcpAuthContext()?.props`) and an opaque handleâ€”never by an MCP session ID:

| Binding             | Use Case                                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Cloudflare D1**   | Relational/transactional records, audit trails, HITL approval workflows keyed by opaque handles and `userId`.                    |
| **Cloudflare KV**   | OAuth state (`OAUTH_KV`), low-latency config lookups, short-TTL caches.                                                          |
| **Durable Objects** | Strongly consistent per-user / per-handle coordination, serialized state machines, cross-isolate `subscriptions/listen` fan-out. |
| **Cloudflare R2**   | Large binary payloads, exported artifacts, build logs exposed via MCP Resources or opaque download handles.                      |

---

## 7. Local Development & Cloudflare Testing Harness

1. **Local Multi-Worker Dev**: Run `npx wrangler dev` in each Worker on distinct ports and configure `http://localhost:<port>` URLs in `.dev.vars` (`workers-oauth-provider` allows `http:` only on loopback hosts).
2. **MCP Inspector**:

   ```bash
   npx @modelcontextprotocol/inspector
   ```

   Connect to `http://localhost:8787/mcp` (or `https://<worker>.workers.dev/mcp`). For OAuth-protected servers, use **Open Auth settings -> Quick OAuth Flow** before connecting.

3. **Cloudflare Workers AI Playground & Clients**: Connect via `https://playground.ai.cloudflare.com/` or CLI clients (`claude mcp add --transport http <name> https://<worker>.workers.dev/mcp`).
4. **Protocol Conformance Gate**: Execute every verification case in [06-agent-verification-checklist.md](./06-agent-verification-checklist.md) (`server/discover`, `Mcp-Method`/`Mcp-Name` headers, `-32020`/`-32021`/`-32022`, `405` on `GET`/`DELETE /mcp`, RFC 9728/8414 discovery).
