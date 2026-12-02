# 06 â€” Agent Verification Checklist (`2026-07-28`)

Agents **MUST** run and pass all applicable checks in this checklist after modifying protocol, transport, tool, or OAuth code before reporting completion.

---

## 1. Static Code Quality & Repository Standards Gate

Run in the repository root (`<repo-root>`):

```bash
npm run lint
npm run format:check
npx tsc --noEmit
```

Verify compliance with [`AGENTS.md`](../../AGENTS.md):

- Clean Architecture boundaries preserved (`domain` -> zero transport/HTTP/SDK leaks; `application` -> orchestration/ports; `infrastructure` -> concrete clients/D1/crypto; `presentation` -> HTTP/MCP/OAuth controllers).
- Exhaustive English TSDoc (`/** ... */`) on all new/modified classes, interfaces, types, methods, functions, properties, and constants (including `private`).
- Zero abbreviations (`pullRequestId`, `repositoryId`, `actionRecord`, `commentContent`, `configuration`, `parameter`).
- Strict TypeScript (`no any`, strict null checks).

---

## 2. MCP `2026-07-28` Protocol & Transport Contract Matrix

Start a local Worker (`npm run dev`, typically `http://localhost:8787`) or execute equivalent Worker fetch unit/integration tests against `/mcp`. All authenticated requests require a valid `Authorization: Bearer <token>` header.

| #   | Test Case                                | Request Setup                                                                                                  | Expected Result                                                                                                                                                                                            |
| --- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **`server/discover`**                    | `POST /mcp`, headers `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method: server/discover`, valid `_meta`          | `200 OK`; `result.resultType === "complete"`; `supportedVersions` equals `["2026-07-28"]`; `ttlMs >= 0`; `cacheScope` is `"public"` or `"private"`; `_meta["io.modelcontextprotocol/serverInfo"]` present. |
| 2   | **`tools/list`**                         | `POST /mcp`, `Mcp-Method: tools/list`, valid `_meta`                                                           | `200 OK`; `result.resultType === "complete"`; deterministic tool order across repeated calls; `ttlMs >= 0`; `cacheScope` set; valid JSON Schema `2020-12` `inputSchema`.                                   |
| 3   | **`tools/call` (Valid)**                 | `POST /mcp`, `Mcp-Method: tools/call`, `Mcp-Name: core_list_projects`, valid `_meta`                           | `200 OK`; `result.resultType === "complete"`; `content` array returned (`isError` false/omitted on success).                                                                                               |
| 4   | **Header Mismatch (`-32020`)**           | `POST /mcp` `tools/call` with missing `Mcp-Name` or `Mcp-Name: wrong_name`                                     | `400 Bad Request`; JSON-RPC error `code: -32020` (`HeaderMismatch`).                                                                                                                                       |
| 5   | **`Mcp-Param-*` & Base64 Sentinel**      | `tools/call` on any tool with `x-mcp-header` using plain ASCII and non-ASCII (`=?base64?...?=`)                | Plain and decoded Base64 values match body; mismatched/missing `Mcp-Param-*` returns `400` + `-32020`.                                                                                                     |
| 6   | **Missing Required `_meta` (`-32602`)**  | `POST /mcp` omitting `io.modelcontextprotocol/protocolVersion` or `io.modelcontextprotocol/clientCapabilities` | `400 Bad Request`; JSON-RPC error `code: -32602`.                                                                                                                                                          |
| 7   | **Unsupported Version (`-32022`)**       | `POST /mcp` with `MCP-Protocol-Version: 2025-11-25` and matching `_meta`                                       | `400 Bad Request`; JSON-RPC error `code: -32022` with `error.data.supported` containing `["2026-07-28"]`.                                                                                                  |
| 8   | **Dual-Protocol `initialize` Handoff**   | `POST /mcp` sending `method: "initialize"` (`2025-11-25`, no `_meta` envelope)                                 | Routed to the backward-compatible `2025-11-25` stateless lane (`200 OK`, `protocolVersion: "2025-11-25"`, NO `Mcp-Session-Id`). See [`docs/2025-11-25/`](../2025-11-25/README.md).                         |
| 9   | **Unknown RPC Method (`-32601`)**        | `POST /mcp`, `Mcp-Method: foo/bar`, valid `_meta`                                                              | `404 Not Found`; JSON-RPC error `code: -32601`.                                                                                                                                                            |
| 10  | **Missing Client Capability (`-32021`)** | Request requiring `elicitation` without `clientCapabilities.elicitation`                                       | `400 Bad Request`; JSON-RPC error `code: -32021` with `error.data.requiredCapabilities`.                                                                                                                   |
| 11  | **`GET /mcp` & `DELETE /mcp`**           | `GET /mcp` and `DELETE /mcp`                                                                                   | `405 Method Not Allowed`; no `Mcp-Session-Id` header returned.                                                                                                                                             |
| 12  | **Wrong `Content-Type`**                 | `POST /mcp` with `Content-Type: text/plain`                                                                    | `415 Unsupported Media Type`.                                                                                                                                                                              |
| 13  | **Invalid `Origin`**                     | `POST /mcp` with `Origin: https://untrusted.example`                                                           | `403 Forbidden`.                                                                                                                                                                                           |
| 14  | **Unauthenticated Request**              | `POST /mcp` without `Authorization` header                                                                     | `401 Unauthorized` with `WWW-Authenticate: Bearer resource_metadata="..."`.                                                                                                                                |
| 15  | **Insufficient Scope (`403`)**           | Valid token missing required scope (when granular scopes enabled)                                              | `403 Forbidden` with `WWW-Authenticate: Bearer error="insufficient_scope", scope="...", resource_metadata="..."`.                                                                                          |

### Sample `server/discover` Verification Payload

```bash
curl -i -X POST http://localhost:8787/mcp \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: server/discover" \
  -d '{
    "jsonrpc": "2.0",
    "id": "verify-discover-1",
    "method": "server/discover",
    "params": {
      "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { "name": "VerifyHarness", "version": "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": {}
      }
    }
  }'
```

---

## 3. OAuth 2.1 Discovery Verification

1. **Protected Resource Metadata (`RFC 9728`)**:
   - `GET /.well-known/oauth-protected-resource` (and/or `/mcp` suffix) returns `200 OK` JSON containing `resource` (canonical URL, no trailing slash unless semantic, no fragment), non-empty `authorization_servers`, and `scopes_supported` without `offline_access`.
2. **Authorization Server Metadata (`RFC 8414`)**:
   - `GET /.well-known/oauth-authorization-server` returns `200 OK` JSON with `issuer`, `client_id_metadata_document_supported: true`, `authorization_response_iss_parameter_supported: true`, and `code_challenge_methods_supported` including `"S256"`.
   - For strict modern-only builds, verify deprecated Dynamic Client Registration (`registration_endpoint` / `/oauth/register`) is disabled unless explicitly required.

---

## 4. Anti-Legacy Regression Grep Gate

Before completing any MCP protocol refactoring or feature work, scan `src/` to confirm no deprecated or removed `2024-11-05`â€“`2025-11-25` artifacts remain or were accidentally introduced:

```powershell
Select-String -Path (Get-ChildItem -Recurse src -Filter *.ts).FullName -Pattern `
  "mcp-session-id|Mcp-Session-Id|Last-Event-ID|event: endpoint|logging/setLevel|roots/list|sampling/createMessage|notifications/elicitation/complete|elicitationId|-32002|-32042|/oauth/register"
```

- **Target Outcome**: Zero unexpected matches in production protocol handlers (`src/`). Note that [`McpProtocolController`](../../src/presentation/controllers/mcp-protocol.controller.ts) intentionally uses `legacy: "stateless"` with `supportedProtocolVersions: ["2025-11-25"]` exclusively for the `2025-11-25` lane documented in [`docs/2025-11-25/`](../2025-11-25/README.md).
