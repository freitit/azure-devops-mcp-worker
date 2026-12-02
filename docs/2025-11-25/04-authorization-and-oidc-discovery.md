# 04 — Authorization and OpenID Connect Discovery 1.0 (`2025-11-25`)

This document specifies the **MCP `2025-11-25`** authorization profile implemented by `azure-devops-mcp-auth` and `azure-devops-mcp-worker`.

---

## 1. Standards Profile

- **OAuth 2.1** with mandatory **PKCE (`S256`)**
- **RFC 9728** — OAuth 2.0 Protected Resource Metadata (`/.well-known/oauth-protected-resource/mcp`)
- **RFC 8414** — OAuth 2.0 Authorization Server Metadata (`/.well-known/oauth-authorization-server`)
- **OpenID Connect Discovery 1.0** — Dedicated provider metadata (`/.well-known/openid-configuration*`) + JWKS (`/.well-known/jwks.json`)
- **OAuth Client ID Metadata Documents (CIMD)** (`SEP-991`) — URL-formatted `client_id` metadata documents (`client_id_metadata_document_supported: true`)
- **Incremental Scope Consent (`SEP-835`)** — Step-up `403 Forbidden` with `WWW-Authenticate: Bearer error="insufficient_scope", scope="mcp:write", resource_metadata="..."`
- **RFC 8707 & RFC 9207** — Token audience binding (`resource`) and authorization response `iss` parameter

---

## 2. Dedicated OpenID Connect Discovery 1.0 (`OpenIdDiscoveryController`)

Per MCP `2025-11-25`, clients discovering an Authorization Server attempt both RFC 8414 and OpenID Connect Discovery 1.0 endpoints—including **path-insertion** and **path-appending** forms when the issuer URL contains a path component.

[`OpenIdDiscoveryController`](../../src/presentation/controllers/openid-discovery.controller.ts) serves OpenID Connect Discovery 1.0 independently from RFC 8414 (without URL rewriting), while sharing canonical constants from [`oauth-discovery.constants.ts`](../../src/presentation/constants/oauth-discovery.constants.ts):

### 2.1 Supported Discovery Routes

| Issuer Configuration Example       | Supported OIDC Discovery Endpoints                                                                                                                       |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `https://auth.example.com`         | `/.well-known/openid-configuration` and `/.well-known/jwks.json`                                                                                         |
| `https://auth.example.com/tenant1` | `/.well-known/openid-configuration/tenant1` (path-insertion), `/tenant1/.well-known/openid-configuration` (path-appending), and `/.well-known/jwks.json` |

### 2.2 Required OIDC Discovery 1.0 & MCP `2025-11-25` Fields

The JSON document returned at `/.well-known/openid-configuration*` includes:

- **OpenID Connect Discovery 1.0 §3 Required Fields**:
  - `issuer`: Exact canonical `OAUTH_ISSUER`
  - `authorization_endpoint`: `${origin}/oauth/authorize`
  - `token_endpoint`: `${origin}/oauth/token`
  - `jwks_uri`: `${origin}/.well-known/jwks.json`
  - `response_types_supported`: `["code"]`
  - `subject_types_supported`: `["public"]`
  - `id_token_signing_alg_values_supported`: `["RS256"]`
- **MCP `2025-11-25` & OAuth 2.1 Fields**:
  - `code_challenge_methods_supported`: `["S256"]` (mandatory for MCP `2025-11-25` clients)
  - `scopes_supported`: `["mcp:read", "mcp:write", "offline_access"]`
  - `grant_types_supported`: `["authorization_code", "refresh_token"]`
  - `token_endpoint_auth_methods_supported`: `["client_secret_basic", "client_secret_post", "none", "private_key_jwt"]`
  - `token_endpoint_auth_signing_alg_values_supported`: `["RS256", "ES256"]`
  - `revocation_endpoint`: `${origin}/oauth/token`
  - `authorization_response_iss_parameter_supported`: `true`
  - `client_id_metadata_document_supported`: `true`
- **HTTP Semantics**: Supports `GET`, `HEAD` (empty body), `OPTIONS` (`204 No Content` with CORS headers when `Origin` is present), and returns `405 Method Not Allowed` (`Allow: GET, HEAD, OPTIONS`) for write methods.

---

## 3. CIMD-Only Client Registration & Incremental Scope Consent

- **CIMD-Only (`SEP-991`)**: `clientIdMetadataDocumentEnabled: true` is active on `OAuthAuthorizationServer` with Cloudflare's `global_fetch_strictly_public` SSRF guard in [`wrangler.auth.jsonc`](../../wrangler.auth.jsonc). Dynamic Client Registration (`RFC 7591` `/oauth/register`) remains disabled (`registration_endpoint` omitted; `/oauth/register` returns `404`).
- **Incremental Scope Consent (`SEP-835`)**:
  - Baseline `mcp:read` token calling `tools/list`, read tools, or `action_get_status` succeeds (`200 OK`).
  - `mcp:read` token calling any `*_write` tool receives `403 Forbidden` with `WWW-Authenticate: Bearer error="insufficient_scope", scope="mcp:write", resource_metadata="..."`.
  - `mcp:write` implies `mcp:read` via [`hasRequiredScope`](../../src/workers/mcp-server.ts).
