# 03 â€” Message Patterns and Interactions (`2026-07-28`)

This document defines the three core MCP `2026-07-28` interaction patternsâ€”**Request/Response**, **Multi Round-Trip Requests (MRTR)**, and **Subscribe and Notify (`subscriptions/listen`)**â€”together with **Elicitation**, **Progress**, and **Cancellation**.

---

## 1. Message Direction Invariant

Every interaction in MCP `2026-07-28` originates from the client:

- **Client -> Server**: JSON-RPC _requests_ and _notifications_ only. Clients **MUST NOT** send JSON-RPC _responses_.
- **Server -> Client**: JSON-RPC _responses_ and request-scoped / subscription _notifications_ only. Servers **MUST NEVER** initiate JSON-RPC _requests_.

---

## 2. Multi Round-Trip Requests (MRTR)

MRTR replaces server-initiated JSON-RPC requests (`SEP-2322`) so mid-call user interactions remain 100% stateless across Cloudflare Workers isolates without sticky sessions or shared server storage.

### 2.1 Where MRTR Is Allowed

Servers **MAY** return an `InputRequiredResult` (`resultType: "input_required"`) **ONLY** on:

- `tools/call`
- `resources/read`
- `prompts/get`

Servers **MUST NOT** return `InputRequiredResult` on any other method (including `server/discover`, `tools/list`, `resources/list`, or `prompts/list`).

### 2.2 `InputRequiredResult` Contract

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "resultType": "input_required",
    "inputRequests": {
      "confirm_target": {
        "method": "elicitation/create",
        "params": {
          "mode": "form",
          "message": "Confirm target branch for the pull request.",
          "requestedSchema": {
            "type": "object",
            "properties": {
              "targetBranch": { "type": "string" }
            },
            "required": ["targetBranch"]
          }
        }
      }
    },
    "requestState": "<AEAD-protected opaque token>"
  }
}
```

**Mandatory Server Rules**:

1. **At Least One Field**: Every `InputRequiredResult` **MUST** include at least one of `inputRequests` or `requestState`.
2. **Unique Keys & Active Request Types Only**: Keys in `inputRequests` are server-assigned strings unique within the request. Values **MUST** be `elicitation/create` (`ElicitRequest`). Do **NOT** emit deprecated `roots/list` or `sampling/createMessage`.
3. **Capability Gate (`-32021`)**: Before returning `inputRequests`, the server **MUST** inspect `_meta["io.modelcontextprotocol/clientCapabilities"]`. If the client did not declare the required capability (e.g., `elicitation.form` or `elicitation.url`), return HTTP `400 Bad Request` with `MissingRequiredClientCapabilityError` (`-32021`) and `data: { requiredCapabilities: { elicitation: { ... } } }`.
4. **No Assumption of Retry**: Servers **MUST NOT** assume the client will fulfill `inputRequests` or retry. Servers **MAY** return another `InputRequiredResult` if more data is still required.
5. **Never Cache**: `InputRequiredResult` responses and retried requests carrying `inputResponses` or `requestState` **MUST NOT** include `CacheableResult` fields and **MUST NOT** be cached.

### 2.3 `requestState` Security Contract

Because `requestState` round-trips through the client, treat any incoming `requestState` as **attacker-controlled input**:

- **Cryptographic Integrity**: Whenever `requestState` influences authorization, resource access, or business logic, protect it with **AEAD encryption or HMAC** (for example, `createRequestStateCodec` from `@modelcontextprotocol/server`) and **MUST** reject any value failing verification.
- **Anti-Replay Bindings**: Embed and verify inside the authenticated `requestState` payload:
  1. **Authenticated Principal**: Reject if the caller's `sub` / principal changed.
  2. **Short Expiry (TTL)**: Reject expired state.
  3. **Originating Request Digest**: Bind method name and digest of salient parameters (`name`, `arguments`), rejecting cross-request reuse.
- **Single-Use Enforcement**: If a `requestState` token must be consumed at most once (e.g., one-time action confirmation), enforce single-use consumption server-side (Cloudflare D1 / KV).

### 2.4 Handling the Client Retry

When the client retries the original request:

- The retry carries a **new** JSON-RPC `id`, the original parameters, `inputResponses` (keyed identically to `inputRequests`), and the exact unmodified `requestState` (if one was sent).
- Validate `inputResponses` against the requested schema/expectations.
- Ignore unexpected keys in `inputResponses`.
- If required information is still missing, respond with a new `InputRequiredResult` rather than failing abruptly.

---

## 3. Elicitation (`elicitation/create`)

Elicitation collects user input via two mutually distinct modes declared under `_meta["io.modelcontextprotocol/clientCapabilities"].elicitation`:

- `elicitation: {}` (empty object) means **`form` mode only**.
- `elicitation: { form: {}, url: {} }` declares both modes.
- Servers **MUST NOT** emit a mode the client did not declare.

### 3.1 Form Mode (`mode: "form"`)

Used for in-band structured non-sensitive inputs. `requestedSchema` **MUST** be a flat JSON object whose properties use only:

- `string` (optional `minLength`, `maxLength`, `format` in `["email", "uri", "date", "date-time"]`, `default`)
- `number` or `integer` (optional `minimum`, `maximum`, `default`)
- `boolean` (optional `default`)
- Single-select enum (`type: "string"` with `enum: [...]` or `oneOf: [{ const, title }, ...]`)
- Multi-select enum (`type: "array"`, optional `minItems`/`maxItems`, `items` with `enum` or `anyOf: [{ const, title }, ...]`)

**Form Mode Prohibitions**:

- **MUST NOT** use nested objects, arbitrary arrays, or complex JSON Schema composition beyond the flat enum patterns above.
- **MUST NOT** request sensitive secrets (passwords, Azure DevOps PATs, API keys, tokens) in form mode â€” form inputs pass through the MCP client and potentially LLM context.

### 3.2 URL Mode (`mode: "url"`)

Used for out-of-band sensitive input or third-party OAuth flows (e.g., entering a secret on a server-hosted HTTPS page) without exposing secrets to the MCP client:

- **MUST** set `mode: "url"`, `url` (valid `https:` URL), and `message`.
- **MUST NOT** emit removed `2025-11-25` fields (`elicitationId`) or `notifications/elicitation/complete` â€” encode correlation inside signed `requestState`.
- **MUST NOT** use URL mode elicitation as a substitute for MCP client-to-server OAuth 2.1 authorization (see [05-authorization-and-security.md](./05-authorization-and-security.md)).
- **Anti-Phishing Requirement**: The server **MUST** verify that the end-user completing the out-of-band web flow in the browser is the exact same authenticated principal (`sub`) who initiated the MCP request, using a mechanism tamper-resistant against URL modification.
- **Zero Credential Leakage**: Credentials/tokens collected out-of-band **MUST** stay on the server and **MUST NEVER** be returned to the MCP client.

### 3.3 Three-Action Response Model

Every `ElicitResult` contains `action`:

| Action      | Meaning                                                                    | Server Handling                                                                                |
| ----------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `"accept"`  | User confirmed/submitted (`content` present for `form`, omitted for `url`) | Validate `content` (or check out-of-band completion via `requestState` for `url`) and proceed. |
| `"decline"` | User explicitly rejected the request                                       | Do not execute the gated operation; return a clear decline result or offer safe alternatives.  |
| `"cancel"`  | User dismissed the prompt/dialog without deciding                          | Abort or defer; do not treat as approval.                                                      |

---

## 4. Subscribe and Notify (`subscriptions/listen`)

`subscriptions/listen` replaces `GET /mcp`, `resources/subscribe`, and `resources/unsubscribe`. It opens a long-lived `POST /mcp` SSE response stream scoped to that request.

### 4.1 Request & Filter

```json
{
  "jsonrpc": "2.0",
  "id": "sub-1",
  "method": "subscriptions/listen",
  "params": {
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {}
    },
    "notifications": {
      "toolsListChanged": true,
      "promptsListChanged": false,
      "resourcesListChanged": false,
      "resourceSubscriptions": ["ado://project/repo/readme.md"]
    }
  }
}
```

- Servers **MUST NOT** send notification types the client did not opt into.
- Request-scoped notifications (`notifications/progress`) **MUST NOT** be sent on a `subscriptions/listen` stream.

### 4.2 Acknowledgment & Delivery Rules

1. **Mandatory First Message**: The server **MUST** send `notifications/subscriptions/acknowledged` as the **very first message** on the stream, containing `_meta["io.modelcontextprotocol/subscriptionId"]` equal to the originating request's `id` and `notifications` echoing only the supported subset.
2. **No Early Events**: **MUST NOT** emit any subscription notification before `notifications/subscriptions/acknowledged`.
3. **Tag Every Event**: Every notification on the stream (`notifications/tools/list_changed`, `notifications/resources/updated`, etc.) **MUST** carry `_meta["io.modelcontextprotocol/subscriptionId"]` matching the request `id`.
4. **Graceful Server Closure**: When shutting down a subscription cleanly on its own initiative, the server **SHOULD** send a final JSON-RPC response (`id` matching request, `result: { resultType: "complete", _meta: { "io.modelcontextprotocol/subscriptionId": ... } }`) before closing the stream.
5. **Stateless Reconnect**: Streams are not resumable. If dropped, the client opens a new `subscriptions/listen` request.

---

## 5. Progress Tracking (`notifications/progress`)

- A client opts a request into progress updates by setting `_meta.progressToken` (`string | number`, unique across active requests).
- While that request is in flight, the server **MAY** emit `notifications/progress` on that request's SSE response stream:
  - `progressToken`: exact token from request `_meta`.
  - `progress`: number that **MUST** strictly increase with each notification.
  - `total`: optional number (may be floating-point).
  - `message`: optional human-readable status string.
- **Constraints**: Only emit for active tokens; rate-limit appropriately; **MUST** stop immediately once the final response is sent.

---

## 6. Cancellation

- **Streamable HTTP**: Client closes the SSE/HTTP response stream. Servers **MUST** treat stream closure as cancellation, abort processing via `AbortSignal` where practical, free resources, and send no further messages.
- **Race Conditions**: If processing already finished when cancellation arrives, handle gracefully without crashing or leaking unhandled promise rejections.
- **Server-Sent `notifications/cancelled`**: Servers **MUST NOT** send `notifications/cancelled` except when tearing down a `subscriptions/listen` stream.
