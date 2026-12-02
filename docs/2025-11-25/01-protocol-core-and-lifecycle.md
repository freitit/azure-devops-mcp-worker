# 01 — Protocol Core and Lifecycle (`2025-11-25`)

This document defines the JSON-RPC 2.0 wire contract, capability negotiation lifecycle (`initialize`, `notifications/initialized`, `ping`), and stateless Worker isolation rules for **MCP `2025-11-25`**.

---

## 1. JSON-RPC 2.0 Wire Contract (No Batching)

All MCP `2025-11-25` messages are UTF-8 encoded JSON-RPC 2.0 objects:

- **Requests**: `{ "jsonrpc": "2.0", "id": string | number, "method": string, "params"?: object }` (`id` MUST NOT be `null`).
- **Notifications**: `{ "jsonrpc": "2.0", "method": string, "params"?: object }` (no `id`; server answers accepted notifications with HTTP `202 Accepted` and an empty body).
- **No JSON-RPC Batching**: In accordance with MCP `2025-11-25` (which removed JSON-RPC batch support), batch arrays (`[...]`) are **rejected** upstream in [`src/workers/mcp-server.ts`](../../src/workers/mcp-server.ts) and [`McpProtocolController`](../../src/presentation/controllers/mcp-protocol.controller.ts) with HTTP `400 Bad Request` and JSON-RPC error `-32600`.
- **No `resultType` or `_meta` Envelope**: Unlike `2026-07-28`, `2025-11-25` requests and responses do not require `params._meta["io.modelcontextprotocol/protocolVersion"]` or `result.resultType`.

---

## 2. Lifecycle Handshake (`initialize` -> `notifications/initialized`)

### 2.1 `initialize` Request and Response

Clients initiate capability negotiation by sending `initialize`:

```json
{
  "jsonrpc": "2.0",
  "id": "init-1",
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-11-25",
    "capabilities": {},
    "clientInfo": {
      "name": "ExampleClient",
      "version": "1.0.0"
    }
  }
}
```

The server responds with HTTP `200 OK`:

```json
{
  "jsonrpc": "2.0",
  "id": "init-1",
  "result": {
    "protocolVersion": "2025-11-25",
    "capabilities": {
      "tools": {
        "listChanged": true
      }
    },
    "serverInfo": {
      "name": "Azure DevOps MCP",
      "title": "Azure DevOps MCP",
      "version": "1.0.0",
      "icons": [
        { "src": "https://example.workers.dev/logo.png", "mimeType": "image/png", "sizes": ["192x192"] },
        { "src": "https://example.workers.dev/logo.jpg", "mimeType": "image/jpeg", "sizes": ["384x384"] }
      ]
    },
    "instructions": "Azure DevOps MCP server (protocols 2026-07-28 and 2025-11-25)..."
  }
}
```

### 2.2 `notifications/initialized` and `ping`

- **`notifications/initialized`**: Accepted over `POST /mcp` with HTTP `202 Accepted` and an empty body.
- **`ping`**: Returns HTTP `200 OK` with `{ "jsonrpc": "2.0", "id": ..., "result": {} }`.

---

## 3. Version Negotiation and Strict `2025-11-25` Gating

[`McpProtocolController`](../../src/presentation/controllers/mcp-protocol.controller.ts) configures the legacy lane `McpServer` with `supportedProtocolVersions: ["2025-11-25"]`:

1. **Matching `initialize` (`"2025-11-25"`)**: Server responds with `protocolVersion: "2025-11-25"`.
2. **Older `initialize` (e.g., `"2024-11-05"`, `"2025-06-18"`)**: Per MCP `2025-11-25` negotiation rules, the server counter-offers `protocolVersion: "2025-11-25"`; clients that do not support `2025-11-25` disconnect cleanly.
3. **Post-Initialize `MCP-Protocol-Version` Header**: Every subsequent request carrying `MCP-Protocol-Version` MUST specify `"2025-11-25"`. Requests sending older revisions (`2024-11-05`, `2025-03-26`, `2025-06-18`) are rejected with HTTP `400 Bad Request`.
4. **No Modern RPC Leakage**: Modern-only methods such as `server/discover` are not registered on the `2025-11-25` `McpServer` instance and return JSON-RPC `-32601` (`Method not found`) if called without a `2026-07-28` `_meta` envelope.

---

## 4. Stateless Worker Execution Model

- Each HTTP `POST /mcp` request is handled by a brand-new `McpServer` instance constructed inside `createMcpHandler(..., { legacy: "stateless" })`.
- No connection state or `Mcp-Session-Id` is stored in V8 isolate memory or Durable Objects.
- Long-running Human-in-the-Loop approvals use explicit D1-persisted `tracingToken` handles (`act_<16-hex>`) polled via `action_get_status`.
