# MCP `2026-07-28` Specification & Implementation Harness

## 1. Purpose and Scope

This directory contains the **Model Context Protocol (MCP) `2026-07-28`** specification contract and Cloudflare Workers implementation harness for `azure-devops-mcp-workers`.

- **Authoritative Spec**: Derived from the [MCP `2026-07-28` Specification](https://modelcontextprotocol.io/specification/2026-07-28).
- **Engineering Standards**: All code changes must simultaneously satisfy [`AGENTS.md`](../../AGENTS.md).
- **Sibling Version Docs**: For backward-compatible `2025-11-25` rules and OpenID Connect Discovery 1.0, see [`docs/2025-11-25/`](../2025-11-25/README.md) (kept strictly separate from this `2026-07-28` specification suite).

---

## 2. `2026-07-28` Lane Baseline

| Dimension                  | `2026-07-28` Lane Contract                                                                                                                                  |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Protocol Version**       | `"2026-07-28"` (`McpProtocolVersion.Modern20260728`)                                                                                                        |
| **Transport**              | Stateless Streamable HTTP on `POST /mcp` (`GET /mcp` and `DELETE /mcp` return `405 Method Not Allowed`)                                                     |
| **Request Envelope**       | Per-request `params._meta["io.modelcontextprotocol/protocolVersion"]` and `params._meta["io.modelcontextprotocol/clientCapabilities"]`, plus mirror headers |
| **Discovery RPC**          | `server/discover` returning `supportedVersions: ["2026-07-28"]`, `capabilities`, `instructions`, `ttlMs`, `cacheScope`, and `serverInfo`                    |
| **JSON Schema Dialect**    | JSON Schema `2020-12`                                                                                                                                       |
| **Authorization**          | OAuth 2.1 Resource Server + RFC 9728 + RFC 8414 + RFC 9207 `iss` + RFC 8707 `resource` + Client ID Metadata Documents (CIMD)                                |
| **Automated Verification** | [`tests/mcp-protocol-2026-07-28.test.ts`](../../tests/mcp-protocol-2026-07-28.test.ts)                                                                      |

---

## 3. Document Map (`2026-07-28`)

| Document                                                                                             | Scope                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [01-protocol-core-and-stateless-contract.md](./01-protocol-core-and-stateless-contract.md)           | Stateless invariant, JSON-RPC 2.0 envelopes, `resultType`, `_meta`, `server/discover`, version negotiation, error codes, `io.modelcontextprotocol/tasks`.      |
| [02-streamable-http-transport.md](./02-streamable-http-transport.md)                                 | `POST /mcp` framing, `MCP-Protocol-Version`/`Mcp-Method`/`Mcp-Name`, `x-mcp-header` (`Mcp-Param-*`), Base64 sentinel encoding, SSE, cancellation, CORS/Origin. |
| [03-message-patterns-and-interactions.md](./03-message-patterns-and-interactions.md)                 | Client-initiated invariant, Multi Round-Trip Requests (`InputRequiredResult`), `requestState` HMAC/AEAD, `elicitation/create`, `subscriptions/listen`.         |
| [04-server-primitives-and-utilities.md](./04-server-primitives-and-utilities.md)                     | Tools (`tools/list`, `tools/call`), `structuredContent`/`outputSchema`, error separation, HITL `act_*` handles, JSON Schema 2020-12, `CacheableResult`, icons. |
| [05-authorization-and-security.md](./05-authorization-and-security.md)                               | OAuth 2.1 roles, RFC 9728/8414 discovery, CIMD registration, RFC 9207 `iss`, RFC 8707 `resource`, step-up `403`, consent UI, DNS rebinding, webhook security.  |
| [06-agent-verification-checklist.md](./06-agent-verification-checklist.md)                           | Static checks (`lint`, `format:check`, `typecheck`), `2026-07-28` verification matrix, OAuth checks, and anti-legacy regression grep gate.                     |
| [07-cloudflare-workers-implementation-harness.md](./07-cloudflare-workers-implementation-harness.md) | Cloudflare Workers wiring: `wrangler.jsonc`, `createMcpHandler`, `getMcpAuthContext`, `createRequestStateCodec`, split-Worker OAuth 2.1, D1 state.             |
