# 04 â€” Server Primitives and Utilities (`2026-07-28`)

This document specifies the active MCP `2026-07-28` server primitives (**Tools**, **Resources**, **Prompts**) and cross-cutting utilities (**JSON Schema 2020-12**, **Caching**, **Pagination**, **Completion**, **Icons**), including how `azure-devops-mcp-workers` structures its tools and HITL approval handles.

---

## 1. Tools (`tools/list`, `tools/call`)

### 1.1 Capability & Listing Contract

- Servers exposing tools **MUST** advertise `capabilities.tools` (`{}` or `{ listChanged: true }`) in `server/discover`.
- **`tools/list` Determinism**: Servers **SHOULD** return tools in a deterministic, stable order across requests whenever the tool set has not changed. This maximizes client-side cache efficiency and LLM prompt-prefix cache hit rates.
- **Per-Request Invariance**: The tool list **MUST NOT** vary per connection or prior RPCs; it **MAY** filter by the caller's OAuth scopes on the current request.
- **`tools/list` Result**: **MUST** include `resultType: "complete"`, `tools`, `ttlMs`, and `cacheScope` (see [Section 3](#3-caching-cacheableresult)).

### 1.2 Tool Definition Fields

| Field          | Required      | Rules                                                                                                                                                                                                                                                                                                                                           |
| -------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`         | **Yes**       | 1â€“128 chars, case-sensitive, **SHOULD** use only `[A-Za-z0-9_.-]`, unique within the server.                                                                                                                                                                                                                                                  |
| `title`        | No            | Human-readable display title.                                                                                                                                                                                                                                                                                                                   |
| `description`  | No (`SHOULD`) | Clear behavioral description for the LLM, including any stateful handle TTLs.                                                                                                                                                                                                                                                                   |
| `icons`        | No            | Array of `Icon` objects (see [Section 7](#7-icons)).                                                                                                                                                                                                                                                                                            |
| `inputSchema`  | **Yes**       | Valid JSON Schema object (never `null`), defaulting to `2020-12`. For zero-argument tools, **RECOMMEND** `{ "type": "object", "additionalProperties": false }`. Properties **MAY** include `x-mcp-header` (see [02-streamable-http-transport.md](./02-streamable-http-transport.md#42-custom-parameter-headers-x-mcp-header---mcp-param-name)). |
| `outputSchema` | No            | JSON Schema defining `structuredContent` shape, defaulting to `2020-12`.                                                                                                                                                                                                                                                                        |
| `annotations`  | No            | Advisory behavioral hints; clients treat annotations as untrusted unless server is explicitly trusted.                                                                                                                                                                                                                                          |

### 1.3 Tool Results (`CallToolResult`)

A successful or tool-level error response **MUST** carry `resultType: "complete"` (or `resultType: "input_required"` when using MRTR):

- **Unstructured Content (`content`)**: Array of blocks (`text`, `image`, `audio`, `resource_link`, `resource`), each supporting optional `annotations` (`audience`: `["user" | "assistant"]`, `priority`: `0.0..1.0`, `lastModified`: ISO 8601).
- **Structured Content (`structuredContent`)**: Optional JSON value (object, array, primitive, or `null`).
  - If `outputSchema` is defined on the tool, the server **MUST** return `structuredContent` conforming strictly to `outputSchema`, and **SHOULD** also include the serialized JSON inside a `TextContent` block in `content`.

### 1.4 Error Separation: Protocol Errors vs. Tool Execution Errors

| Error Category           | Mechanism                                                                                   | When to Use                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Protocol Error**       | JSON-RPC `error` (`-32602` Invalid params, `-32603` Internal error)                         | Unknown tool name, malformed `CallToolRequest`, invalid argument schema structure, unhandled runtime exception.                                       |
| **Tool Execution Error** | JSON-RPC `result` with `resultType: "complete"`, `isError: true`, actionable `content` text | Azure DevOps REST API 4xx/5xx errors, invalid domain inputs (e.g., unknown branch/work item), business rule violations, expired/rejected HITL handle. |

Returning actionable feedback via `isError: true` enables the LLM to self-correct parameters and retry.

### 1.5 Stateful Tool Handles & HITL Pattern (`azure-devops-mcp-workers`)

Per MCP `2026-07-28` **Stateful Tools** guidance, because MCP has no protocol session, cross-call workflows use explicit server-minted handles:

- **Current HITL Pattern**: Mutating tools (`wit_work_item_write`, `wit_work_item_comment_write`, `repo_pull_request_write`, `repo_pull_request_thread_write`) stage an `ActionRecord` in Cloudflare D1 with `status: "Hold"`, mint an opaque high-entropy handle (`act_<16-hex>` via `crypto.randomUUID()`), dispatch Telegram buttons, and instruct the agent to poll `action_get_status(tracingToken)`.
- **2026-07-28 Compliance Requirements for Handles**:
  1. **Opacity**: Handles (`act_<16-hex>`) **MUST** remain opaque random identifiers without encoded internal structure.
  2. **Lifetime Visibility**: Tool descriptions for handle-creating and polling tools **SHOULD** explicitly state the retention TTL (`15 minutes` / `ACTION_EXPIRATION_DURATION_MS`).
  3. **Per-Call Authorization**: Verify caller authorization against the handle on every `action_get_status` invocation in authenticated deployments.
  4. **Clear Expiry Feedback**: Calls referencing an expired (`Expired`) or unknown handle **MUST** return an explicit actionable message so the agent can inform the user or stage a fresh action.

---

## 2. JSON Schema `2020-12` Rules

- **Default Dialect**: Any `inputSchema` or `outputSchema` without `$schema` defaults to **JSON Schema `2020-12`** (note: update legacy references to Draft-07 in `src/domain/models/mcp-tool.model.ts`).
- **Validation**: Implementations **MUST** support JSON Schema `2020-12` and reject unsupported explicit `$schema` dialects gracefully.
- **`$ref` SSRF Protection**: **MUST NOT** automatically dereference network `$ref` URIs. Unresolved external `$ref`s **SHOULD** cause schema validation failure rather than permissive pass-through.
- **Composition Resource Bounds**: Apply bounded recursion depth, maximum subschema count, and/or validation budgets on `anyOf`, `oneOf`, `allOf`, `if`/`then`/`else`, and `$defs` to prevent validator DoS.

---

## 3. Caching (`CacheableResult`)

### 3.1 Mandatory Fields

Servers **MUST** include both `ttlMs` and `cacheScope` on every `resultType: "complete"` response from:

- `server/discover`
- `tools/list`
- `prompts/list`
- `resources/list`
- `resources/templates/list`
- `resources/read`

| Field        | Type                    | Constraints & Semantics                                                                                                                                                                              |
| ------------ | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ttlMs`      | `integer`               | **MUST** be `>= 0`. Freshness hint in milliseconds (`0` = immediately stale). Not a guarantee against underlying mutations; clients invalidate early on `subscriptions/listen` change notifications. |
| `cacheScope` | `"public" \| "private"` | `"public"` = identical across all callers (safe for shared gateways/caches). `"private"` = user/token-specific; **MUST NOT** be shared across different authorization contexts.                      |

### 3.2 Caching Invariants

- **Never on `input_required` or MRTR Retries**: Interim `InputRequiredResult` responses and responses to requests carrying `inputResponses` or `requestState` are non-cacheable and **MUST** omit `ttlMs`/`cacheScope`.
- **Pagination Consistency**: All pages of a paginated list request **MUST** emit the exact same `cacheScope`. Individual pages **MAY** specify different `ttlMs` values.
- **Security**: Even on OAuth-protected endpoints, marking a result `cacheScope: "public"` permits caching across callers. Never rely on `cacheScope` for access control; enforce authorization on every request and use `"private"` whenever output varies by caller scopes or identity.

---

## 4. Pagination

Applies to `tools/list`, `resources/list`, `resources/templates/list`, and `prompts/list`:

- Use opaque string `cursor` (request) and `nextCursor` (response).
- Omit `nextCursor` when no further pages remain. Note: an empty string `""` is a valid non-null cursor and **MUST NOT** be treated as end-of-results.
- Invalid or expired cursors **SHOULD** fail with JSON-RPC `-32602` (`Invalid params`).

---

## 5. Resources & Prompts

- **Resources** (`capabilities.resources`: `{ listChanged?, subscribe? }`):
  - Identified by RFC 3986 URIs; supports `resources/list`, `resources/templates/list`, and `resources/read` (which supports MRTR `InputRequiredResult`).
  - Missing/unknown resource URI **MUST** return JSON-RPC **`-32602`** (`Invalid params`), **NEVER** `-32002`.
- **Prompts** (`capabilities.prompts`: `{ listChanged? }`):
  - Supports `prompts/list` and `prompts/get` (which supports MRTR `InputRequiredResult`).
  - Unknown prompt name or missing required prompt arguments **SHOULD** return `-32602`.

---

## 6. Completion (`completion/complete`)

- Advertise `capabilities.completions: {}` if implemented.
- Supports `ref/prompt` and `ref/resource` references with `{ argument: { name, value }, context?: { arguments } }`.
- Return at most **100** suggestion strings per response (`values`, optional `total`, `hasMore`).
- Validate inputs, rate-limit requests, and prevent completion-based information disclosure across unauthorized tenants/projects.

---

## 7. Icons

Icons can be attached to `Implementation` (`serverInfo`), `Tool`, `Prompt`, and `Resource`:

- **MIME Types**: Provide `image/png` and/or `image/jpeg` for guaranteed client compatibility (`image/svg+xml` and `image/webp` are optional on clients).
- **URI Rules**: `src` **MUST** be an `https:` URL (same-origin as the MCP server) or a `data:` URI. Never use `http:` in production, unsafe schemes (`javascript:`, `file:`), or cross-origin redirects. Clients fetch icon URLs without credentials.
