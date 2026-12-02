# 02 â€” Streamable HTTP Transport (`2026-07-28`)

This document specifies the normative Streamable HTTP transport rules for MCP `2026-07-28` and how they map onto Cloudflare Workers, `@modelcontextprotocol/server`, and `agents/mcp/server`.

---

## 1. Single Canonical Endpoint

- The server **MUST** expose a **single canonical HTTP endpoint path** for MCP traffic: **`/mcp`**.
- Only **`POST /mcp`** carries JSON-RPC requests and notifications.
- **`GET /mcp` and `DELETE /mcp`**: **MUST** return **`405 Method Not Allowed`**. Standalone GET SSE streams and session-deletion DELETE requests were removed in `2026-07-28`.
- **Legacy Path Aliases Forbidden**: Do **NOT** expose or rewrite `/sse`, `GET /sse`, or `POST /` as MCP endpoints. Keep non-MCP routes (`/healthz`, `/oauth/authorize`, `/telegram/webhook`, `/.well-known/*`, static logo assets) strictly separate in [`Router`](../../src/presentation/router.ts).

---

## 2. HTTP Framing and Content Negotiation

Every JSON-RPC message sent by a client **MUST** be its own HTTP `POST /mcp` request:

1. **Request `Content-Type`**: Media type **MUST** be `application/json` (UTF-8). Reject any other `Content-Type` with **`415 Unsupported Media Type`**.
2. **Request `Accept` Header**: Clients **MUST** include both `application/json` and `text/event-stream` in `Accept`.
3. **Request Body**: **MUST** be a single JSON-RPC _request_ or _notification_ object (never a JSON-RPC _response_, never a batch array).
4. **Notification Handling**:
   - If accepted: return **`202 Accepted`** with an empty body.
   - If rejected: return an HTTP `4xx` status (e.g. `400 Bad Request`), optionally with a JSON-RPC error response without `id`.
   - Note: Core `2026-07-28` defines **no** client-to-server notifications over Streamable HTTP (cancellation uses stream closure, not `notifications/cancelled`).
5. **Request Handling**:
   - Server **MUST** respond with either `Content-Type: application/json` (single JSON-RPC response) or `Content-Type: text/event-stream` (request-scoped SSE stream).

---

## 3. Server-Sent Events (SSE) Response Streams

When responding with `Content-Type: text/event-stream`:

- **Request-Scoped Notifications Only**: A request's SSE stream **MAY** emit `notifications/progress` (and, only if legacy logging was requested, `notifications/message`) related to **that exact request**, followed by the final JSON-RPC response which **SHOULD** terminate and close the stream.
- **No Server-Initiated Requests**: The server **MUST NOT** emit independent JSON-RPC _requests_ on any SSE stream. Server-to-client interactions use MRTR (`InputRequiredResult`) inside the response.
- **Long-Lived `subscriptions/listen` Streams**: Subscription change notifications (`notifications/tools/list_changed`, `notifications/resources/updated`, etc.) are served exclusively on the SSE response stream of a `POST /mcp` `subscriptions/listen` request, never on a `GET` endpoint.
- **Proxy Buffering Header**: SSE responses **MUST** include `X-Accel-Buffering: no` (alongside `Cache-Control: no-cache, no-transform`) so reverse proxies do not buffer events.
- **Keep-Alive Comments**: Long-lived streams (`subscriptions/listen`) **SHOULD** periodically emit an SSE comment line (`:\r\n`) to prevent idle connection drops.
- **No Resumability / No Session Headers**:
  - **MUST NOT** emit SSE `id:` fields or support `Last-Event-ID` redelivery. Ignore `Last-Event-ID` if sent.
  - **MUST NOT** mint, require, or echo `Mcp-Session-Id`. Ignore `Mcp-Session-Id` if sent.

---

## 4. Mandatory HTTP Request Headers and Validation

Streamable HTTP mirrors selected JSON-RPC body fields into HTTP headers so gateways, WAFs, and edge routers can inspect/route requests without parsing JSON bodies.

### 4.1 Standard Headers

| Header Name            | Body Source                                               | Required For                                  |
| ---------------------- | --------------------------------------------------------- | --------------------------------------------- |
| `MCP-Protocol-Version` | `params._meta["io.modelcontextprotocol/protocolVersion"]` | **All** POST requests                         |
| `Mcp-Method`           | `method`                                                  | **All** requests                              |
| `Mcp-Name`             | `params.name` or `params.uri`                             | `tools/call`, `resources/read`, `prompts/get` |

- Header **names** are case-insensitive (RFC 9110); header **values** are case-sensitive.
- `Mcp-Name` values outside safe HTTP ASCII **MUST** use the Base64 sentinel encoding defined below.

### 4.2 Custom Parameter Headers (`x-mcp-header` -> `Mcp-Param-{Name}`)

Servers **MAY** annotate specific tool input properties with `"x-mcp-header": "{Name}"` in a tool's `inputSchema` so clients mirror those argument values into `Mcp-Param-{Name}` HTTP headers on `tools/call`.

**Schema Constraints on `x-mcp-header`** (violating any rule causes conforming clients to exclude the tool from `tools/list`):

1. Value **MUST NOT** be empty and **MUST** match HTTP field-name token syntax (`1*tchar`, RFC 9110 Â§5.1) with zero control characters (`\r`, `\n`).
2. Value **MUST** be case-insensitively unique across all `x-mcp-header` annotations within the same tool's `inputSchema`.
3. **Primitive Types Only**: Allowed ONLY on `string`, `integer` (within IEEE-754 safe integer bounds: `-(2^53 - 1)` to `2^53 - 1`), and `boolean`. **Forbidden** on `number`, `object`, or `array`.
4. **Static Reachability Only**: Property **MUST** be reachable from schema root strictly through a chain of `properties` keys. **MUST NOT** pass through `items`, `oneOf`, `anyOf`, `allOf`, `not`, `if`/`then`/`else`, or `$ref`.
5. **Sensitive Data Prohibition**: **MUST NOT** apply `x-mcp-header` to secrets, PATs, API keys, passwords, or PII, because HTTP headers are visible to network intermediaries and logs.

**Presence Semantics**:

| Argument State in `tools/call` | Client Requirement               | Server Validation Requirement             |
| ------------------------------ | -------------------------------- | ----------------------------------------- |
| Present (non-`null`)           | **MUST** send `Mcp-Param-{Name}` | **MUST** verify header matches body value |
| `null` or omitted              | **MUST** omit `Mcp-Param-{Name}` | **MUST NOT** expect header                |
| In body, header omitted        | Non-conforming client            | **MUST** reject with `400` + `-32020`     |

### 4.3 Value Encoding & Decoding (RFC 9110 + Base64 Sentinel)

- **Stringification**: `string` -> raw string; `integer` -> decimal string (`42`, `-7`); `boolean` -> lowercase `"true"` / `"false"`.
- **Plain ASCII**: Allowed only if all characters are visible ASCII (`0x21`â€“`0x7E`), space (`0x20`), or tab (`0x09`), with **no** leading/trailing whitespace and **not** matching the sentinel pattern.
- **Base64 Sentinel Format**: Whenever a value contains non-ASCII characters, control characters (`\n`, `\r`), leading/trailing whitespace, or literally starts with `=?base64?` and ends with `?=`, it **MUST** be UTF-8 Base64-encoded as:

```text
=?base64?{Base64EncodedUtf8Value}?=
```

- Markers `=?base64?` and `?=` are **case-sensitive and lowercase**.
- Servers **MUST** decode sentinel values on `Mcp-Name` and `Mcp-Param-{Name}` before comparing against body values.
- For integer parameters, servers **SHOULD** compare header and body values numerically (`"42"` matches `42` and `42.0`).

### 4.4 Server Validation Errors

- **Header Validation Failure**: Missing required standard header, missing required `Mcp-Param-*` header, invalid header characters, or headerâ€“body mismatch **MUST** return HTTP **`400 Bad Request`** with JSON-RPC error **`-32020` (`HeaderMismatch`)**:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "error": {
    "code": -32020,
    "message": "Header mismatch: Mcp-Name header value 'foo' does not match body value 'bar'"
  }
}
```

- **Protocol Version Unsupported**: HTTP **`400 Bad Request`** with JSON-RPC **`-32022` (`UnsupportedProtocolVersion`)**.
- **Unknown RPC Method / Unadvertised Capability**: HTTP **`404 Not Found`** with JSON-RPC **`-32601` (`Method not found`)**.

---

## 5. Cancellation over Streamable HTTP

- Closing the HTTP request/SSE response stream **IS** the cancellation signal.
- Servers **MUST** wire `request.signal` (and stream reader cancellation) to abort in-flight work as soon as practical and **MUST NOT** emit further messages for a cancelled request.

---

## 6. Transport Security (Origin, Host, CORS)

1. **`Origin` Validation (DNS Rebinding Protection)**:
   - Validate the `Origin` header on incoming connections. If `Origin` is present and not on the explicit allowlist, reject immediately with **`403 Forbidden`**.
   - **Never** leave `allowedOriginHostnames: "*"` in production. Configure explicit allowed origins/hostnames or use `originValidationResponse(...)`.
2. **`Host` Validation**:
   - Validate the `Host` header against expected production hostnames (or `localhostAllowedHostnames()` during local `wrangler dev`).
3. **CORS Headers (Modern-Only)**:
   - `Access-Control-Allow-Methods`: `POST, OPTIONS` (do **not** advertise `GET, DELETE`).
   - `Access-Control-Allow-Headers`: `Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name` (plus any custom `Mcp-Param-*` headers declared by tools).
   - **Do NOT** include `mcp-session-id` in `Access-Control-Allow-Headers` or `Access-Control-Expose-Headers`.

---

## 7. Cloudflare Workers & SDK Harness Rules

When using `@modelcontextprotocol/server` (`^2.4.0`) or `agents/mcp/server` (`^0.34.1`):

1. **Era-Scoped `supportedProtocolVersions`**: In dual-protocol deployments serving `2026-07-28` alongside `2025-11-25` (see [`docs/2025-11-25/`](../2025-11-25/README.md)), configure `legacy: "stateless"` ONLY when the `McpServer` factory isolates `supportedProtocolVersions` per `requestContext.era` (`["2026-07-28"]` for `modern`, `["2025-11-25"]` for `legacy`) and enforces upstream `Content-Type` (`415`) and JSON-RPC batch rejection (`400 -32600`). For pure `2026-07-28`-only servers, pass `legacy: "reject"`.
2. **Fresh `McpServer` Per Request**: The factory callback passed to `createMcpHandler((ctx) => createMcpServer(ctx.era, ...), ...)` **MUST** construct a brand-new `McpServer` instance on every invocation. Reusing an `McpServer` across concurrent requests throws or corrupts request state.
3. **Explicit Route & Host Guards**: Mount on `route: "/mcp"`, enforce `Host` and `Origin` checks before delegating to the handler, and pass `executionContext` so verified OAuth auth props propagate via `getMcpAuthContext()`.
