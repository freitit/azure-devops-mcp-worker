# 05 â€” Authorization and Security (`2026-07-28`)

This document defines the normative HTTP authorization, OAuth 2.1, and security requirements of MCP `2026-07-28`, mapped onto Cloudflare Workers and `@cloudflare/workers-oauth-provider` (`^1.4.0`).

---

## 1. OAuth 2.1 Roles and Standards Baseline

Remote MCP over Streamable HTTP acts as an **OAuth 2.1 Resource Server** paired with an **Authorization Server** (either co-hosted via `OAuthProvider` in [`src/index.ts`](../../src/index.ts) or external).

Mandatory standards profile:

- **OAuth 2.1** (`draft-ietf-oauth-v2-1-13`) â€” PKCE required; implicit and ROPC flows prohibited.
- **RFC 6750** â€” Bearer token usage (`Authorization: Bearer <token>`) and `WWW-Authenticate` challenges.
- **RFC 9728** â€” OAuth 2.0 Protected Resource Metadata.
- **RFC 8414** / **OIDC Discovery 1.0** â€” Authorization Server Metadata.
- **RFC 8707** â€” Resource Indicators (`resource` parameter & token audience binding).
- **RFC 9207** â€” Authorization Server Issuer Identification (`iss` response parameter).
- **OAuth Client ID Metadata Documents (CIMD)** (`draft-ietf-oauth-client-id-metadata-document-00`).

---

## 2. Discovery Endpoints and `WWW-Authenticate`

### 2.1 Protected Resource Metadata (RFC 9728)

The MCP server **MUST** expose Protected Resource Metadata:

- Endpoints: `/.well-known/oauth-protected-resource/mcp` and/or `/.well-known/oauth-protected-resource`.
- Required fields:
  - `resource`: Canonical URI of the MCP server (lowercase scheme/host, no `#fragment`, no trailing slash unless semantically required, e.g., `https://<worker-domain>/mcp`).
  - `authorization_servers`: Non-empty array of authoritative issuer URLs.
  - `scopes_supported`: Minimal baseline scopes (e.g., `["mcp"]`). **SHOULD NOT** include `offline_access` (refresh tokens are an AS concern, not a resource requirement).

### 2.2 `401 Unauthorized` Challenge

Unauthenticated, invalid, or expired token requests to `/mcp` **MUST** return `401 Unauthorized` with a `WWW-Authenticate` header referencing `resource_metadata` and minimal required `scope`:

```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource", scope="mcp"
```

### 2.3 Authorization Server Metadata (RFC 8414)

The Authorization Server **MUST** publish metadata at `/.well-known/oauth-authorization-server` (or `/.well-known/openid-configuration`) including:

- `"issuer"`: Exact issuer identifier matching the well-known URL origin/path.
- `"client_id_metadata_document_supported": true` (advertising CIMD support).
- `"authorization_response_iss_parameter_supported": true` (when emitting `iss` per RFC 9207).

---

## 3. Client Registration (Modern-Only: CIMD & Pre-Registration)

Dynamic Client Registration (`RFC 7591`) is **deprecated** in `2026-07-28` (`PR #2858`). New modern-only deployments **SHOULD NOT** enable `/oauth/register` unless a specific legacy OAuth client requires it.

### Client ID Metadata Documents (CIMD) Rules

When `clientIdMetadataDocumentEnabled: true` is active:

1. **URL-Formatted `client_id`**: A client's `client_id` is an `https:` URL with a non-empty path (e.g., `https://app.example.com/oauth/client-metadata.json`).
2. **Fetch & Exact Match Validation**: Fetch the JSON metadata document respecting HTTP cache headers, verify valid JSON containing `client_id`, `client_name`, and `redirect_uris`, and **MUST** verify that `document.client_id === requestedClientId` (exact string match).
3. **Redirect URI Validation**: **MUST** validate that the authorization request's `redirect_uri` is present in `document.redirect_uris`.
4. **SSRF Protections**: Because the AS fetches a client-supplied `https:` URL, **MUST** defend against Server-Side Request Forgery (block loopback, link-local, RFC 1918 private IP ranges, enforce strict timeouts and maximum response size, reject unsafe redirects). Note that Cloudflare Workers `global_fetch_strictly_public` compatibility flag in [`wrangler.jsonc`](../../wrangler.jsonc) helps enforce public-only outbound fetches.
5. **Localhost Redirect Warnings**: CIMD cannot prevent `localhost` impersonation on its own. Consent UI (`/oauth/authorize`) **MUST** clearly display the redirect host and **SHOULD** render an explicit warning for `localhost` / `127.0.0.1` / `[::1]` redirect URIs (as implemented in [`OAuthAuthorizeController`](../../src/presentation/controllers/oauth-authorize.controller.ts)).
6. **Domain Trust Policies**: Authorization servers **MAY** enforce an allowlist/trust policy over CIMD domains.

---

## 4. Authorization Flow, RFC 9207 `iss`, and RFC 8707 `resource`

- **PKCE Mandatory**: All authorization code flows **MUST** use PKCE (`S256`).
- **Issuer Identification (`iss`)**: Authorization responses (including error redirects) **SHOULD** (expected `MUST` in the next MCP revision) include `iss` per RFC 9207 Â§2 and advertise `authorization_response_iss_parameter_supported: true`. Clients perform exact un-normalized RFC 3986 Â§6.2.1 string comparison against the recorded issuer.
- **Resource Binding (`resource`)**: Clients send `resource` (RFC 8707) on authorization and token requests. Issued access tokens **MUST** be bound to the canonical MCP server URI (`aud` / `resource` claim).
- **State & Redirect Safety**: Enforce exact `state` matching and never open-redirect to unvalidated `redirect_uri` targets; render a local error page when `redirect_uri` is untrusted or invalid.

---

## 5. Access Token Enforcement, Zero Passthrough, and Step-Up Auth

1. **Header Only**: Accept access tokens **ONLY** via `Authorization: Bearer <access-token>`. **MUST NOT** accept tokens in URL query strings.
2. **Audience & Token Validation**: Validate token signature/lookup, expiration, and intended audience (`MCP_RESOURCE_URL` / canonical `/mcp` URL) on every `/mcp` request. Reject invalid, expired, or foreign-audience tokens with **`401 Unauthorized`**.
3. **Zero Token Passthrough (Strict Isolation)**:
   - MCP servers **MUST NOT** forward the client's MCP Bearer token to upstream APIs.
   - In `azure-devops-mcp-workers`, upstream Azure DevOps requests use server-managed credentials (`PERSONAL_ACCESS_TOKEN` or a dedicated server-held upstream OAuth token) strictly isolated inside [`AzureDevOpsClient`](../../src/infrastructure/adapters/azure-devops/azure-devops-client.ts).
4. **Runtime Insufficient Scope (`403 Forbidden`)**:
   - When an authenticated token lacks required scopes for an operation, return **`403 Forbidden`** with:

```http
HTTP/1.1 403 Forbidden
WWW-Authenticate: Bearer error="insufficient_scope",
                         scope="mcp:write",
                         resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource",
                         error_description="Write scope required for this operation"
```

- Emit **all** scopes required for the current operation in a single challenge (avoid incremental multi-round challenges) and honor scope hierarchies.

---

## 6. Project Security Guardrails Checklist

| Threat Surface                                  | Mandatory Control                                                                                                                                                                                                                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Interactive Consent UI (`/oauth/authorize`)** | Escape all rendered client metadata (`escapeHtml`), emit `Cache-Control: no-store` and `X-Frame-Options: DENY`, compare `OAUTH_ACCESS_SECRET` in constant time over SHA-256 digests, and require explicit user approval per client grant (prevents confused-deputy attacks). |
| **DNS Rebinding**                               | Validate both `Host` and `Origin` headers on `/mcp`; reject invalid `Origin` with **`403 Forbidden`**. Never deploy `allowedOriginHostnames: "*"` in production.                                                                                                             |
| **Self-Reported Metadata**                      | Treat `io.modelcontextprotocol/clientInfo`, `io.modelcontextprotocol/serverInfo`, and tool `annotations` as **untrusted**. Never use them for auth, rate-limit exemptions, or access decisions.                                                                              |
| **Telegram HITL Webhook (`/telegram/webhook`)** | Verify `X-Telegram-Bot-Api-Secret-Token` against `TELEGRAM_WEBHOOK_SECRET` in constant time and verify the callback sender matches `TELEGRAM_CHAT_ID`.                                                                                                                       |
| **HITL Handles (`act_*`)**                      | Generate with cryptographic randomness (`crypto.randomUUID()`), enforce 15-minute TTL expiration, and verify caller authorization on `action_get_status` in multi-user setups.                                                                                               |
| **MRTR `requestState`**                         | Protect with HMAC or AEAD; bind principal `sub`, short TTL, and request digest; enforce single-use in D1/KV when needed.                                                                                                                                                     |
| **JSON Schema `$ref` & Composition**            | Never auto-fetch remote `$ref` URLs; bound composition recursion depth/time to prevent ReDoS/schema DoS.                                                                                                                                                                     |
| **Tool Input/Output Hygiene**                   | Validate all tool arguments against `inputSchema` (Zod), sanitize tool outputs, rate-limit tool/completion invocations, and never expose secrets via `x-mcp-header` or error stack traces.                                                                                   |
