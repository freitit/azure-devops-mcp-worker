# 01 â€” Protocol Core and Stateless Contract (`2026-07-28`)

This document defines the mandatory wire protocol, statelessness invariants, metadata envelope (`_meta`), discovery RPC (`server/discover`), version negotiation, error code registry, and extension negotiation rules for MCP `2026-07-28`.

---

## 1. Statelessness Invariant

MCP `2026-07-28` is strictly **stateless**. Every request is self-contained and carries all protocol context required to process it.

- **No Connection or Session State**: Servers **MUST NOT** infer protocol version, client capabilities, client identity, or authorization context from prior requests, TCP/HTTP connections, or V8 isolate memory.
- **No `initialize` Handshake**: There is no `initialize` or `notifications/initialized` lifecycle phase. Every request is independently valid on arrival.
- **No Per-Connection List Variance**: Responses to `tools/list`, `resources/list`, `resources/templates/list`, and `prompts/list` **MUST NOT** vary per connection or as a side effect of prior requests. They **MAY** vary per request based on the caller's presented OAuth authorization scopes/credentials.
- **Explicit Handles for Cross-Call State**: Any application state that spans multiple requests (for example, pending Human-in-the-Loop approvals in `azure-devops-mcp-workers`) **MUST** be represented by an explicit, server-minted opaque handle (`tracingToken`, e.g. `act_<16-hex>`) persisted in durable storage (Cloudflare D1) and passed back by the caller as an ordinary tool argument.

---

## 2. JSON-RPC 2.0 Wire Contracts

All protocol messages **MUST** be UTF-8 encoded JSON-RPC 2.0 objects. Batch arrays **MUST NOT** be used on modern endpoints.

### 2.1 Requests (`JSONRPCRequest`)

```typescript
interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: string | number; // REQUIRED. MUST NOT be null.
  method: string;
  params?: {
    _meta: RequestMetaObject;
    [key: string]: unknown;
  };
}
```

- `id` **MUST** be a `string` or integer `number` and **MUST NOT** be `null`.
- `id` **MUST NOT** collide with any other currently in-flight request issued by the sender.
- For Multi Round-Trip Request (MRTR) retries, the client **MUST** assign a new `id` distinct from the initial request.

### 2.2 Result Responses (`JSONRPCResultResponse`)

```typescript
interface JsonRpcResultResponse {
  jsonrpc: "2.0";
  id: string | number;
  result: {
    resultType: "complete" | "input_required" | string;
    _meta?: ResultMetaObject;
    [key: string]: unknown;
  };
}
```

- Every `result` object **MUST** include `resultType`:
  - `"complete"`: The operation finished and `result` contains the final payload.
  - `"input_required"`: Interim MRTR result (`InputRequiredResult`) requesting additional client input before retrying (see [03-message-patterns-and-interactions.md](./03-message-patterns-and-interactions.md)).
  - Extension-defined values (such as `"task"` for `io.modelcontextprotocol/tasks`): **MUST NOT** be emitted unless the client explicitly declared that extension in `io.modelcontextprotocol/clientCapabilities.extensions`.
- Because this project serves `2026-07-28` exclusively, servers **MUST NEVER** omit `resultType`.

### 2.3 Error Responses (`JSONRPCErrorResponse`)

```typescript
interface JsonRpcErrorResponse {
  jsonrpc: "2.0";
  id?: string | number;
  error: {
    code: number; // Integer
    message: string; // Concise single-sentence description
    data?: unknown;
  };
}
```

- Echo the originating request `id` whenever it can be parsed from the request.

### 2.4 Notifications (`JSONRPCNotification`)

```typescript
interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: {
    [key: string]: unknown;
  };
}
```

- Notifications **MUST NOT** include an `id` field.
- Receivers **MUST NOT** send a JSON-RPC response to a notification.

---

## 3. `_meta` Key Naming and Protocol Envelope

### 3.1 Key Naming Rules

A `_meta` key has an optional **prefix** and a **name**:

- **Prefix**: Reverse-DNS labels separated by `.` and terminated by `/` (e.g., `com.example/`). Labels **MUST** start with an ASCII letter, end with an ASCII letter or digit, and contain only letters, digits, or `-`.
  - Any prefix whose second label is `modelcontextprotocol` or `mcp` (e.g., `io.modelcontextprotocol/`, `dev.mcp/`, `org.modelcontextprotocol.api/`) is **reserved exclusively for MCP**. Custom application keys **MUST NOT** use those prefixes.
- **Name**: Unless empty, **MUST** begin and end with `[a-z0-9A-Z]` and **MAY** contain `-`, `_`, `.`, and alphanumerics in between.

### 3.2 Per-Request `_meta` Fields

Every client request carries protocol metadata in `params._meta`:

| Key                                          | Type                 | Required      | Rule & Semantics                                                                                                                       |
| -------------------------------------------- | -------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `io.modelcontextprotocol/protocolVersion`    | `string`             | **Yes**       | Requested revision; **MUST** equal `"2026-07-28"` for this server.                                                                     |
| `io.modelcontextprotocol/clientCapabilities` | `ClientCapabilities` | **Yes**       | Client capabilities active for this single request.                                                                                    |
| `io.modelcontextprotocol/clientInfo`         | `Implementation`     | No (`SHOULD`) | Self-reported `{ name, version }`. Display/logging/debug only â€” **MUST NOT** be trusted for security, auth, or behavioral branching. |
| `progressToken`                              | `string \| number`   | No            | Opts this request into `notifications/progress` updates.                                                                               |
| `traceparent`, `tracestate`, `baggage`       | `string`             | No            | Reserved OpenTelemetry W3C Trace Context / W3C Baggage propagation keys.                                                               |

> **Deprecation Note**: `io.modelcontextprotocol/logLevel` is part of the deprecated Logging feature (`SEP-2577`). New implementations **SHOULD NOT** adopt protocol logging; servers **MUST NOT** emit `notifications/message` if `logLevel` is absent.

**Validation Rules**:

- Missing `params._meta`, `io.modelcontextprotocol/protocolVersion`, or `io.modelcontextprotocol/clientCapabilities` **MUST** be rejected with JSON-RPC error `-32602` (`Invalid params`) and HTTP `400 Bad Request`.
- If processing a request requires a client capability absent from `io.modelcontextprotocol/clientCapabilities` (for example, `elicitation`), the server **MUST** return `MissingRequiredClientCapabilityError` (`-32021`) with `data: { requiredCapabilities }` and HTTP `400 Bad Request`.

### 3.3 Per-Response `_meta` Fields

| Key                                      | Where                           | Required                          | Rule & Semantics                                                                                                                               |
| ---------------------------------------- | ------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `io.modelcontextprotocol/serverInfo`     | `result._meta`                  | No (`SHOULD`)                     | Server `{ name, version }` included on every result. Self-reported; clients must not rely on it for security decisions or tool disambiguation. |
| `io.modelcontextprotocol/subscriptionId` | `params._meta` / `result._meta` | **Yes** (on subscription streams) | Matches the JSON-RPC `id` of the originating `subscriptions/listen` request on ack, notifications, and graceful completion.                    |

---

## 4. Mandatory `server/discover` RPC

Servers **MUST** implement `server/discover`. Clients **MAY** call it before other requests to inspect server identity, capabilities, and supported versions, or invoke RPCs directly and handle `-32022`.

### Canonical Request

```json
{
  "jsonrpc": "2.0",
  "id": "discover-1",
  "method": "server/discover",
  "params": {
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": {
        "name": "ExampleClient",
        "version": "1.0.0"
      },
      "io.modelcontextprotocol/clientCapabilities": {}
    }
  }
}
```

### Canonical Response (`CacheableResult`)

`server/discover` **MUST** return `resultType: "complete"`, `supportedVersions`, `capabilities`, `ttlMs`, and `cacheScope`:

```json
{
  "jsonrpc": "2.0",
  "id": "discover-1",
  "result": {
    "resultType": "complete",
    "supportedVersions": ["2026-07-28"],
    "capabilities": {
      "tools": {
        "listChanged": false
      }
    },
    "_meta": {
      "io.modelcontextprotocol/serverInfo": {
        "name": "Azure DevOps MCP",
        "version": "1.0.0"
      }
    },
    "instructions": "Azure DevOps MCP server. Mutating write tools stage a Hold token (15-minute TTL) for Telegram HITL approval; poll with action_get_status.",
    "ttlMs": 3600000,
    "cacheScope": "public"
  }
}
```

---

## 5. Version Negotiation and Modern-Only Rejection

- **Supported Versions**: Only `["2026-07-28"]` is supported.
- **Unsupported Version Error**: If `io.modelcontextprotocol/protocolVersion` (or `MCP-Protocol-Version`) is anything other than `"2026-07-28"`, the server **MUST** respond with HTTP `400 Bad Request` and `UnsupportedProtocolVersionError` (`-32022`):

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "error": {
    "code": -32022,
    "message": "Unsupported protocol version",
    "data": {
      "supported": ["2026-07-28"],
      "requested": "2025-11-25"
    }
  }
}
```

- **Legacy `initialize` Requests**: Modern-only servers **MUST NOT** implement `initialize`. Per `2026-07-28`, when rejecting an `initialize` request, the error message **SHOULD** explicitly name `"2026-07-28"` as the supported protocol version so legacy clients surface an actionable diagnostic.

---

## 6. Normative Error Code Registry & Allocation Policy

### 6.1 Active Error Codes

| Code     | Name                              | HTTP Status | When to Return                                                                                                     | `error.data` Shape                                 |
| -------- | --------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `-32700` | Parse error                       | `400`       | Malformed JSON body                                                                                                | Optional diagnostic                                |
| `-32600` | Invalid Request                   | `400`       | Invalid JSON-RPC structure (e.g. `id: null`, batch array, missing `method`)                                        | Optional diagnostic                                |
| `-32601` | Method not found                  | `404`       | Unknown RPC method or method gated by unadvertised server capability                                               | `{ reason?: string }`                              |
| `-32602` | Invalid params                    | `400`       | Missing required `_meta` fields, unknown tool name, invalid cursor, missing resource URI, invalid prompt/arguments | Optional diagnostic                                |
| `-32603` | Internal error                    | `500`       | Unexpected unhandled server failure                                                                                | Optional diagnostic                                |
| `-32020` | `HeaderMismatch`                  | `400`       | Missing/invalid standard or `Mcp-Param-*` HTTP headers, or headerâ€“body mismatch                                  | Optional diagnostic                                |
| `-32021` | `MissingRequiredClientCapability` | `400`       | Request requires a capability not declared in `io.modelcontextprotocol/clientCapabilities`                         | `{ requiredCapabilities: ClientCapabilities }`     |
| `-32022` | `UnsupportedProtocolVersion`      | `400`       | Requested `protocolVersion` is not `"2026-07-28"`                                                                  | `{ supported: ["2026-07-28"], requested: string }` |

### 6.2 JSON-RPC Server-Error Partitioning Policy

- **`-32000` to `-32019` (Legacy Sub-Range)**: **MUST NOT** allocate or emit codes in this range.
- **`-32020` to `-32099` (MCP Spec Reserved)**: Reserved exclusively for MCP specification error codes (`-32020`, `-32021`, `-32022`). Implementations **MUST NOT** invent custom codes in this range.
- **Retired Codes**:
  - `-32002` (legacy Resource Not Found) **MUST NOT** be emitted â€” use `-32602`.
  - `-32042` (legacy `2025-11-25` URL Elicitation Required) **MUST NOT** be emitted â€” use MRTR `InputRequiredResult`.
- **Custom Application Codes**: If ever needed outside tool execution `isError: true`, allocate **outside** `-32768` to `-32000`.

---

## 7. Extensions Framework & `io.modelcontextprotocol/tasks`

Optional capabilities beyond the core protocol use the `extensions` map inside `ClientCapabilities` and `ServerCapabilities`:

- **Identifier Format**: `{vendor-prefix}/{extension-name}` following `_meta` prefix rules (e.g., `io.modelcontextprotocol/tasks`, `io.modelcontextprotocol/ui`).
- **Opt-In Invariant**: A server **MUST NOT** return extension-specific `resultType` values or extension payloads unless the client declared support for that extension in `_meta["io.modelcontextprotocol/clientCapabilities"].extensions` on **that specific request**.
- **Tasks Extension (`io.modelcontextprotocol/tasks`)**:
  - Replaces the experimental `2025-11-25` core tasks feature (`SEP-2663`).
  - If a future phase migrates HITL approvals from `act_*` tool polling (`action_get_status`) to protocol-level Tasks:
    - Advertise `"extensions": { "io.modelcontextprotocol/tasks": {} }` in `server/discover`.
    - Check `_meta["io.modelcontextprotocol/clientCapabilities"]?.extensions?.["io.modelcontextprotocol/tasks"]` per request before returning `resultType: "task"`.
    - Persist the `Task` (`taskId`, `status`, `ttlMs`, `pollIntervalMs`) durably in D1 before returning `CreateTaskResult`.
    - Implement `tasks/get` (polling), `tasks/update` (delivering `inputResponses` when `status === "input_required"`), and `tasks/cancel` (cooperative cancellation).
    - Valid terminal statuses: `"completed"`, `"failed"`, `"cancelled"`; non-terminal: `"working"`, `"input_required"`.
    - If a client does **not** declare `io.modelcontextprotocol/tasks`, **MUST** fall back to core protocol behavior (`resultType: "complete"` with explicit `act_*` handle or MRTR `InputRequiredResult`).
