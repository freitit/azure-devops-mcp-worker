# 03 — Server Primitives and Tools (`2025-11-25`)

This document describes how MCP `2025-11-25` server primitives—**Tools**, **Icons (`SEP-973`)**, **Tool Annotations**, **Spotlight Security**, and **Telegram Human-in-the-Loop (HITL)**—operate in `azure-devops-mcp-workers`.

---

## 1. Tools (`tools/list` & `tools/call`)

### 1.1 `tools/list`

- Returns all active tools enabled by `MCP_ENABLED_TOOLSETS` (default: `repos,wit,core,pipelines`; `action_get_status` is always included), sorted deterministically alphabetically (`localeCompare(..., "en")`).
- Every tool includes:
  - `name`: Tool identifier (e.g., `core_list_projects`, `wit_work_item_write`).
  - `title`: Human-readable display title.
  - `description`: Behavioral guidance (noting the `15-minute TTL` on HITL tools).
  - `inputSchema`: Strict Zod-derived JSON Schema (`additionalProperties: false` for all fixed arguments; open `fields` object on `wit_work_item_write`).
  - `annotations`: `{ readOnlyHint, destructiveHint, idempotentHint, openWorldHint }`.
- In the `2025-11-25` lane, `tools/list` returns standard `ListToolsResult` (`{ tools: [...] }`) without `2026-07-28` fields (`resultType`, `ttlMs`, `cacheScope`).

### 1.2 `tools/call`

- Calls execute via [`ToolDispatcherService`](../../src/application/services/tool-dispatcher.service.ts) with fail-closed `callerUserId` extracted from the verified OAuth token context.
- Read-only tools wrap untrusted Azure DevOps repository, pull request, work item, and pipeline outputs in randomized boundary Spotlight delimiters (`<<hex>> [UNTRUSTED ...]`).
- Recoverable Azure DevOps API or parameter validation errors return `{ isError: true, content: [{ type: "text", text: "..." }] }` so the model can self-correct.

---

## 2. Server Icons (`SEP-973`)

Per MCP `2025-11-25` (`SEP-973`), `serverInfo` in `initialize` exposes PNG and JPEG server icons hosted on the Worker origin:

- `${requestOrigin}/logo.png` (`image/png`, `192x192`)
- `${requestOrigin}/logo.jpg` (`image/jpeg`, `384x384`)

---

## 3. Asynchronous Mutating Workflows (Telegram HITL + D1)

Because Cloudflare Workers HTTP exchanges are stateless and short-lived, mutating `*_write` tools (`wit_work_item_write`, `wit_work_item_comment_write`, `repo_pull_request_write`, `repo_pull_request_thread_write`) use an explicit D1-backed handle pattern rather than experimental `2025-11-25` tasks (`tasks/result` / `tasks/list`):

1. A `*_write` call (requiring `mcp:write` OAuth scope) creates an `ActionRecord` in Cloudflare D1 with `status: "Hold"`, `owner_user_id: callerUserId`, a 15-minute `expires_at` deadline, and an opaque `act_<16-hex>` `tracingToken`.
2. [`TelegramClient`](../../src/infrastructure/adapters/telegram/telegram-client.ts) sends an HTML-escaped notification to `TELEGRAM_CHAT_ID` with `[✅ Approve]` / `[❌ Reject]` inline buttons.
3. The client polls `action_get_status({ tracingToken })` (permitted under `mcp:read` or `mcp:write`), which enforces `owner_user_id === callerUserId` and returns `Hold`, `Executing`, `Approved` (with Azure DevOps mutation output), `Rejected` (`isError: true`), or `Expired` (`isError: true`).
