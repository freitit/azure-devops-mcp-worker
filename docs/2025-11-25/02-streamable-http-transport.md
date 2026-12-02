# 02 — Streamable HTTP Transport (`2025-11-25`)

This document specifies the **Stateless Streamable HTTP** transport contract for **MCP `2025-11-25`** on Cloudflare Workers.

---

## 1. Canonical Endpoint and Stateless Posture

- **Canonical Endpoint**: `POST /mcp` handles all MCP `2025-11-25` JSON-RPC requests and notifications.
- **No Session Management**: The server runs in stateless mode (`sessionIdGenerator: undefined`). It never mints, requires, or echoes `Mcp-Session-Id`.
- **`GET /mcp` and `DELETE /mcp`**: Return **`405 Method Not Allowed`** without `Mcp-Session-Id`.
- **No Legacy `/sse` Alias**: `GET /sse` returns `404 Not Found`.

---

## 2. HTTP Framing, Headers, and Status Codes

1. **`Content-Type` (`415`)**:
   - Every `POST /mcp` request MUST use `Content-Type: application/json` (validated via `isJsonContentType(...)` in [`McpProtocolController`](../../src/presentation/controllers/mcp-protocol.controller.ts) before transport `Accept` negotiation).
   - Non-JSON `Content-Type` values return **`415 Unsupported Media Type`**.
2. **`Accept` (`406`)**:
   - Clients MUST send `Accept: application/json, text/event-stream`.
   - Requests missing `text/event-stream` or `application/json` on the `2025-11-25` lane are rejected by `WebStandardStreamableHTTPServerTransport` with **`406 Not Acceptable`**.
3. **Body Size Limit (`413`)**:
   - Requests exceeding `4 MiB` (`4,194,304` bytes) are rejected with **`413 Payload Too Large`**.
4. **No Custom Mirror Headers Required**:
   - Unlike `2026-07-28`, `2025-11-25` clients do **not** need to send `Mcp-Method`, `Mcp-Name`, or `Mcp-Param-*` headers.
   - `MCP-Protocol-Version: 2025-11-25` SHOULD be sent on all requests after `initialize`; when present, any value other than `"2025-11-25"` returns **`400 Bad Request`**.
5. **No JSON-RPC Batching (`400 -32600`)**:
   - Batch arrays (`[...]`) are rejected upstream in [`src/workers/mcp-server.ts`](../../src/workers/mcp-server.ts) and [`McpProtocolController`](../../src/presentation/controllers/mcp-protocol.controller.ts) with **`400 Bad Request`** and JSON-RPC error **`-32600`**.
6. **JSON-RPC Notifications (`202`)**:
   - Accepted notifications (e.g., `notifications/initialized`) return **`202 Accepted`** with an empty body.

---

## 3. Transport Security (`Origin`, `Host`, and Strict CORS)

- **`Origin` Validation (`403`)**: All requests to `/mcp` carrying an `Origin` header not matching `MCP_ALLOWED_ORIGIN_HOSTNAMES`, `MCP_CORS_ORIGIN`, `MCP_RESOURCE_URL`, or loopback defaults are rejected with **`403 Forbidden`** before OAuth processing.
- **`Host` Validation (`403`)**: Validates `Host` against `MCP_ALLOWED_HOSTNAMES` (plus loopback and `MCP_RESOURCE_URL` hostnames).
- **Non-Wildcard CORS**:
  - `Access-Control-Allow-Methods: POST, OPTIONS`
  - `Access-Control-Allow-Headers: Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Param-project`
  - `Access-Control-Expose-Headers: ""` (never exposes `mcp-session-id`)
  - `Vary: Origin`
