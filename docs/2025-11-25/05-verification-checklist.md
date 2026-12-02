# 05 — Agent Verification Checklist (`2025-11-25`)

Run these checks after modifying `2025-11-25` protocol routing, batch guards, OAuth scope checks, or OpenID Connect Discovery 1.0 endpoints.

---

## 1. Automated Verification Suites

```bash
npm run lint
npm run format:check
npm run typecheck
npm test
```

Primary test suites covering `2025-11-25` and OIDC Discovery 1.0:

- [`tests/mcp-protocol-2025-11-25.test.ts`](../../tests/mcp-protocol-2025-11-25.test.ts)
- [`tests/oauth-auth-server.test.ts`](../../tests/oauth-auth-server.test.ts)
- [`tests/hitl-and-security.test.ts`](../../tests/hitl-and-security.test.ts)

---

## 2. MCP `2025-11-25` & OIDC Discovery 1.0 Contract Matrix

| #   | Test Case                                  | Request Setup                                                                                     | Expected Result                                                                                         |
| --- | ------------------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | **`initialize` (`2025-11-25`)**            | `POST /mcp` with `method: "initialize"`, `params.protocolVersion: "2025-11-25"` (no `_meta`)      | `200 OK`; `result.protocolVersion === "2025-11-25"`; `serverInfo.icons` present; NO `Mcp-Session-Id`.   |
| 2   | **`notifications/initialized` & `ping`**   | `MCP-Protocol-Version: 2025-11-25` notification, then `ping` request                              | Notification -> `202 Accepted` empty body; `ping` -> `200 OK` `{}`.                                     |
| 3   | **Older `initialize` Counter-Offer**       | `POST /mcp` `initialize` requesting `"2024-11-05"` or `"2025-06-18"`                              | `200 OK`; server counter-offers `protocolVersion: "2025-11-25"`; NO `Mcp-Session-Id`.                   |
| 4   | **Pre-`2025-11-25` Header Rejection**      | `POST /mcp` `tools/list` with `MCP-Protocol-Version: 2024-11-05` / `2025-03-26` / `2025-06-18`    | `400 Bad Request`.                                                                                      |
| 5   | **`server/discover` Isolation**            | `POST /mcp` `server/discover` without `2026-07-28` `_meta` envelope                               | JSON-RPC `-32601` (`Method not found`).                                                                 |
| 6   | **`tools/list` & `tools/call`**            | `MCP-Protocol-Version: 2025-11-25`, without `Mcp-Method`/`Mcp-Name`/`Mcp-Param-*` headers         | `tools/list` returns 14 sorted tools (no `resultType`); `tools/call` succeeds with Spotlight wrapping.  |
| 7   | **JSON-RPC Batch Array Blocked**           | `POST /mcp` sending `[ ... ]` (including `wit_work_item_write` inside batch with `mcp:read`)      | `400 Bad Request`; JSON-RPC `-32600` (`Invalid Request`).                                               |
| 8   | **HTTP Framing (`405`/`406`/`415`/`413`)** | `GET`/`DELETE /mcp`; missing `text/event-stream` `Accept`; `text/plain` `Content-Type`; `> 4 MiB` | `405` (no `Mcp-Session-Id`); `406`; `415`; `413`.                                                       |
| 9   | **OIDC Discovery 1.0 & JWKS**              | `GET /.well-known/openid-configuration` (root, path-insertion, path-appending) & `jwks.json`      | `200 OK` with `jwks_uri`, `subject_types_supported`, `id_token_signing_alg_values_supported`, `"S256"`. |
| 10  | **Step-Up `403` & Telegram HITL E2E**      | `mcp:read` calls `wit_work_item_write`; step up to `mcp:write` -> Telegram approve -> poll        | `403 insufficient_scope` -> `Hold` (`act_*`) -> `Approved` via `action_get_status`.                     |

---

## 3. Sample `initialize` (`2025-11-25`) Verification Payload

```bash
curl -i -X POST http://localhost:8787/mcp \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": "init-2025-1",
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-11-25",
      "capabilities": {},
      "clientInfo": { "name": "VerifyHarness", "version": "1.0.0" }
    }
  }'
```
