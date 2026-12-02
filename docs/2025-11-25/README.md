# MCP `2025-11-25` Specification & Implementation Harness

## 1. Purpose and Scope

This directory defines the **Model Context Protocol (MCP) `2025-11-25`** compliance profile for `azure-devops-mcp-workers`.

- **Authoritative Spec**: Derived from the [MCP `2025-11-25` Specification](https://modelcontextprotocol.io/specification/2025-11-25).
- **Engineering Standards**: All code changes must simultaneously satisfy [`AGENTS.md`](../../AGENTS.md).
- **Sibling Version Docs**: For MCP `2026-07-28` (`_meta` envelope, `server/discover`, `CacheableResult`, MRTR `InputRequiredResult`), see [`docs/2026-07-28/`](../2026-07-28/README.md).

---

## 2. `2025-11-25` Lane Baseline

| Dimension                  | `2025-11-25` Lane Contract                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Supported Revision**     | `"2025-11-25"` (`McpProtocolVersion.Legacy20251125`) via `agents/mcp/server` (`legacy: "stateless"`)                                                                |
| **Version Gating**         | `initialize` negotiates `"2025-11-25"` (counter-offering `"2025-11-25"` on older versions); `MCP-Protocol-Version` headers older than `2025-11-25` fail `400`       |
| **Deployment Posture**     | Stateless Streamable HTTP on `POST /mcp` (no `Mcp-Session-Id`; `GET /mcp` and `DELETE /mcp` return `405 Method Not Allowed`)                                        |
| **JSON-RPC Batching**      | Prohibited (`400 Bad Request` with JSON-RPC `-32600`), matching MCP `2025-11-25` and preventing scope-bypass batches                                                |
| **Authorization**          | OAuth 2.1 Resource Server + RFC 9728 + RFC 8414 + **Dedicated OpenID Connect Discovery 1.0** (`/.well-known/openid-configuration*`, `/.well-known/jwks.json`)       |
| **Client Registration**    | Client ID Metadata Documents (`SEP-991`, `clientIdMetadataDocumentEnabled: true`); RFC 7591 `/oauth/register` disabled                                              |
| **Automated Verification** | [`tests/mcp-protocol-2025-11-25.test.ts`](../../tests/mcp-protocol-2025-11-25.test.ts) & [`tests/oauth-auth-server.test.ts`](../../tests/oauth-auth-server.test.ts) |

---

## 3. Document Map (`2025-11-25`)

| Document                                                                           | Scope                                                                                                                                 |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| [01-protocol-core-and-lifecycle.md](./01-protocol-core-and-lifecycle.md)           | JSON-RPC 2.0 wire rules (no batching), `initialize`, `notifications/initialized`, `ping`, version negotiation, stateless isolation.   |
| [02-streamable-http-transport.md](./02-streamable-http-transport.md)               | Single `POST /mcp` endpoint, `MCP-Protocol-Version`, `Accept` (`406`) & `Content-Type` (`415`), `405` on `GET`/`DELETE`, Origin/CORS. |
| [03-server-primitives-and-tools.md](./03-server-primitives-and-tools.md)           | `tools/list`, `tools/call`, titles, annotations, icons (`SEP-973`), JSON Schema validation, Spotlight wrapping, D1 HITL (`act_*`).    |
| [04-authorization-and-oidc-discovery.md](./04-authorization-and-oidc-discovery.md) | OAuth 2.1, RFC 9728, RFC 8414, dedicated OpenID Connect Discovery 1.0 + JWKS, CIMD (`SEP-991`), incremental `403` scope consent.      |
| [05-verification-checklist.md](./05-verification-checklist.md)                     | Normative `2025-11-25` verification matrix, sample `initialize` / `tools/call` payloads, and OIDC Discovery 1.0 checks.               |
