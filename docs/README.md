# Model Context Protocol (MCP) Documentation Hub

This repository serves a **dual-protocol stateless MCP server** on Cloudflare Workers supporting both **MCP `2026-07-28`** and **MCP `2025-11-25`** over `POST /mcp`. Each protocol revision is documented in its own isolated directory so wire contracts and normative rules are never conflated.

---

## 1. Per-Version Documentation Suites

| Protocol Revision | Directory                                    | Key Characteristics                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`2026-07-28`**  | [`docs/2026-07-28/`](./2026-07-28/README.md) | Modern stateless envelope (`_meta`), `server/discover`, `CacheableResult` (`ttlMs`/`cacheScope`), mirror headers (`Mcp-Method`, `Mcp-Name`, `Mcp-Param-*`), MRTR `InputRequiredResult`, JSON Schema `2020-12`.                                         |
| **`2025-11-25`**  | [`docs/2025-11-25/`](./2025-11-25/README.md) | Stateless Streamable HTTP (`initialize`, `notifications/initialized`, `ping`), strict `"2025-11-25"` gating, no batching, icons (`SEP-973`), dedicated OpenID Connect Discovery 1.0 (`/.well-known/openid-configuration*` + `/.well-known/jwks.json`). |

---

## 2. Shared Engineering Standards & Deployment Architecture

- **Engineering Standards**: All TypeScript code, Clean Architecture boundaries, exhaustive English TSDoc comments, zero-abbreviation naming, centralized `constants/`, and formatting rules MUST satisfy [`AGENTS.md`](../AGENTS.md).
- **Two-Worker OAuth 2.1 Topology**:
  - **Authorization Server Worker (`azure-devops-mcp-auth`)** ([`src/workers/auth-server.ts`](../src/workers/auth-server.ts)): Serves RFC 8414 metadata, dedicated OpenID Connect Discovery 1.0 ([`OpenIdDiscoveryController`](../src/presentation/controllers/openid-discovery.controller.ts)), CIMD (`SEP-991`, no `/oauth/register`), PKCE `S256`, `/oauth/authorize` consent UI, and Service Binding RPC `validateToken(resource, token)`.
  - **MCP Resource Server Worker (`azure-devops-mcp-worker`)** ([`src/workers/mcp-server.ts`](../src/workers/mcp-server.ts)): Wraps `OAuthResourceServer` (RFC 9728), enforces `Origin`/`Host`/CORS guards, blocks JSON-RPC batch arrays (`400 -32600`), enforces `mcp:read` / `mcp:write` step-up scopes, and routes `/mcp` through [`McpProtocolController`](../src/presentation/controllers/mcp-protocol.controller.ts) with era-scoped `supportedProtocolVersions` (`["2026-07-28"]` vs `["2025-11-25"]`).
- **Mandatory Cloudflare D1 HITL**: All mutating `*_write` tools stage a `Hold` action record (15-minute TTL) in Cloudflare D1 keyed by `owner_user_id` and opaque `act_<16-hex>` handles, awaiting Telegram webhook approval (`action_get_status` polling).
