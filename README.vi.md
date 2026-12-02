[ [English](README.md) | **Tiếng Việt** ]

<p align="center">
  <img src="assets/logo.jpg" alt="Azure DevOps MCP Server Logo" width="160" style="border-radius: 20px;" />
</p>

# Azure DevOps Remote MCP Server on Cloudflare Workers

> Dự án được chuyển đổi (port) và nâng cấp từ kho mã nguồn chính thức của Microsoft: [microsoft/azure-devops-mcp](https://github.com/microsoft/azure-devops-mcp), thiết kế lại thành dịch vụ serverless edge **phi trạng thái (stateless) hỗ trợ đồng thời hai chuẩn MCP** trên **Cloudflare Workers**.

Server triển khai **Model Context Protocol (MCP)** qua **Stateless Streamable HTTP** (`POST /mcp`), hỗ trợ song song cả **[MCP `2026-07-28`](docs/2026-07-28/README.md)** lẫn **[MCP `2025-11-25`](docs/2025-11-25/README.md)**. Kết nối trực tiếp đến **Azure DevOps Services** qua **Personal Access Token (PAT)** quản lý tập trung trên server mà không bị giới hạn bởi chính sách Microsoft Entra ID tenant.

---

## ⚡ Điểm nổi bật & Kiến trúc

1. **Hỗ trợ đồng thời MCP `2026-07-28` và `2025-11-25` (Stateless Edge):**
   - Một endpoint chuẩn duy nhất `POST /mcp` (`GET /mcp` và `DELETE /mcp` trả `405 Method Not Allowed`; không phát sinh `Mcp-Session-Id`, không dùng `/sse` cũ, chặn JSON-RPC batching `400 -32600`).
   - Cách ly `McpServer` theo từng lane giao thức: `2026-07-28` phục vụ `server/discover`, `_meta` envelope, `CacheableResult` và header `Mcp-Param-*`; `2025-11-25` phục vụ `initialize`, `notifications/initialized`, `ping`, `tools/list` và `tools/call`.
2. **Kiến trúc 2 Worker OAuth 2.1 & OpenID Connect Discovery 1.0:**
   - **Authorization Server Worker (`azure-devops-mcp-auth`)**: Phục vụ **RFC 8414** (`/.well-known/oauth-authorization-server`), **OpenID Connect Discovery 1.0** tách riêng (`/.well-known/openid-configuration*` gồm cả path-insertion/path-appending + `/.well-known/jwks.json`), **Client ID Metadata Documents (CIMD)** (`SEP-991`, tắt RFC 7591 `/oauth/register`), **PKCE `S256`**, giao diện consent `/oauth/authorize` chống CSRF/clickjacking và Service Binding `validateToken`.
   - **MCP Resource Server Worker (`azure-devops-mcp-worker`)**: Phục vụ **RFC 9728** (`/.well-known/oauth-protected-resource/mcp`), kiểm soát `Origin`/`Host`/CORS không dùng wildcard `*`, và cơ chế **step-up `403 insufficient_scope`** (`mcp:read` / `mcp:write`).
3. **Phê duyệt Human-in-the-Loop (HITL) qua Telegram & Cloudflare D1:**
   - Mọi công cụ ghi (`*_write`) đều lưu bản ghi `Hold` (TTL 15 phút) vào **Cloudflare D1** gắn với `owner_user_id` và mã `act_<16-hex>`, gửi nút `[✅ Phê duyệt]` / `[❌ Từ chối]` về **Telegram**.
   - Agent polling kết quả an toàn qua `action_get_status` mà không bị HTTP timeout.
4. **Bảo mật đa tầng cho Telegram Webhook & Dữ liệu đầu ra:**
   - So khớp hằng thời gian `X-Telegram-Bot-Api-Secret-Token` (`TELEGRAM_WEBHOOK_SECRET`), kiểm tra `TELEGRAM_CHAT_ID`, chuyển trạng thái nguyên tử `Hold -> Executing -> Approved`, và bọc ranh giới Spotlight cho mọi dữ liệu từ Azure DevOps.

---

## 📚 Tài liệu giao thức (Tách riêng theo phiên bản)

- **Thư mục tài liệu tổng quan**: [docs/README.md](docs/README.md)
- **MCP `2026-07-28`**: [docs/2026-07-28/README.md](docs/2026-07-28/README.md)
- **MCP `2025-11-25`**: [docs/2025-11-25/README.md](docs/2025-11-25/README.md)

---

## 📋 Biến môi trường, Secrets & Bindings

### Authorization Server Worker (`wrangler.auth.jsonc`)

| Tên biến              |         Loại         | Mục đích                                                                                        |
| :-------------------- | :------------------: | :---------------------------------------------------------------------------------------------- |
| `OAUTH_ISSUER`        | Biến thường (`vars`) | URL gốc của OAuth 2.1 Authorization Server (vd: `http://localhost:8788` hoặc `https://<auth>`). |
| `MCP_RESOURCE_URL`    | Biến thường (`vars`) | URL chuẩn của MCP Resource Server làm token audience (vd: `http://localhost:8787/mcp`).         |
| `OAUTH_ACCESS_SECRET` |    **Secret** 🔒     | Mật khẩu tùy chọn bảo vệ màn hình consent `/oauth/authorize` (`wrangler secret put`).           |
| `OAUTH_KV`            |    **KV Binding**    | Cloudflare KV lưu grant, giao dịch consent, token và bộ nhớ đệm CIMD.                           |

### MCP Resource Server Worker (`wrangler.jsonc`)

| Tên biến                       |         Loại         | Mục đích                                                                     |
| :----------------------------- | :------------------: | :--------------------------------------------------------------------------- |
| `AZURE_DEVOPS_ORG`             | Biến thường (`vars`) | Tên tổ chức Azure DevOps (vd: `example-org`).                                |
| `MCP_ENABLED_TOOLSETS`         | Biến thường (`vars`) | Danh sách nhóm công cụ được bật: `"repos,wit,core,pipelines"` hoặc `"all"`.  |
| `TELEGRAM_CHAT_ID`             | Biến thường (`vars`) | ID người dùng/nhóm Telegram được phép duyệt hoặc từ chối lệnh ghi.           |
| `OAUTH_ISSUER`                 | Biến thường (`vars`) | URL Authorization Server công bố trong RFC 9728 Protected Resource Metadata. |
| `MCP_RESOURCE_URL`             | Biến thường (`vars`) | URL chuẩn `/mcp` dùng cho RFC 9728 metadata và kiểm tra audience.            |
| `MCP_ALLOWED_HOSTNAMES`        | Biến thường (`vars`) | Danh sách hostname `Host` hợp lệ cho `/mcp` (phân tách dấu phẩy).            |
| `MCP_ALLOWED_ORIGIN_HOSTNAMES` | Biến thường (`vars`) | Danh sách hostname `Origin` hợp lệ cho `/mcp` (không chấp nhận `*`).         |
| `MCP_CORS_ORIGIN`              | Biến thường (`vars`) | Giá trị `Access-Control-Allow-Origin` cụ thể cho `/mcp` (không dùng `*`).    |
| `PERSONAL_ACCESS_TOKEN`        |    **Secret** 🔒     | Token PAT Azure DevOps có quyền đọc/ghi Repos, Boards, Pipelines.            |
| `TELEGRAM_BOT_TOKEN`           |    **Secret** 🔒     | Token Bot Telegram từ `@BotFather`.                                          |
| `TELEGRAM_WEBHOOK_SECRET`      |    **Secret** 🔒     | Chuỗi bí mật đối chiếu với header `X-Telegram-Bot-Api-Secret-Token`.         |
| `AUTH_SERVER`                  | **Service Binding**  | Kết nối RPC nội bộ tới `azure-devops-mcp-auth` (`validateToken`).            |
| `DB`                           |    **D1 Binding**    | Cơ sở dữ liệu Cloudflare D1 lưu bảng `actions` (kèm thư mục `migrations/`).  |

---

## 🛠️ Danh mục Công cụ (MCP Tools)

| Nhóm          | Tên Tool                         |    Scope    | Mô tả chức năng                                                                                         |
| :------------ | :------------------------------- | :---------: | :------------------------------------------------------------------------------------------------------ |
| **Repos**     | `repo_pull_request`              | `mcp:read`  | Lấy chi tiết Pull Request (tiêu đề, tác giả, trạng thái, nhánh source/target, review status).           |
| **Repos**     | `repo_file`                      | `mcp:read`  | Đọc nội dung file trực tiếp từ repository trên Azure DevOps Git.                                        |
| **Repos**     | `repo_pull_request_thread`       | `mcp:read`  | Đọc toàn bộ thread bình luận và review code trong Pull Request.                                         |
| **Repos**     | `repo_pull_request_thread_write` | `mcp:write` | Quản lý thread review: `create`, `reply`, `update`, `update_status` (Kiểm duyệt Telegram, TTL 15 phút). |
| **Repos**     | `repo_pull_request_write`        | `mcp:write` | Tạo mới (`create`) hoặc cập nhật (`update`) Pull Request (Kiểm duyệt Telegram, TTL 15 phút).            |
| **Boards**    | `wit_work_item`                  | `mcp:read`  | Truy xuất chi tiết User Story, Task, Bug, Epic theo ID hoặc theo danh sách ID.                          |
| **Boards**    | `wit_work_item_write`            | `mcp:write` | Tạo mới (`create`) hoặc cập nhật (`update`) Work Item (Kiểm duyệt Telegram, TTL 15 phút).               |
| **Boards**    | `wit_work_item_comment_write`    | `mcp:write` | Thêm bình luận vào Work Item (Kiểm duyệt Telegram, TTL 15 phút).                                        |
| **Boards**    | `wit_query`                      | `mcp:read`  | Truy vấn danh sách work items thông qua câu lệnh WIQL.                                                  |
| **HITL**      | `action_get_status`              | `mcp:read`  | Polling kết quả phê duyệt của lệnh ghi theo mã `tracingToken` (`act_*`, TTL 15 phút).                   |
| **Core**      | `core_list_projects`             | `mcp:read`  | Liệt kê danh sách tất cả các dự án trong Organization.                                                  |
| **Core**      | `core_list_project_teams`        | `mcp:read`  | Liệt kê các nhóm (teams) thuộc một dự án cụ thể.                                                        |
| **Pipelines** | `pipelines_build`                | `mcp:read`  | Kiểm tra lịch sử và trạng thái chạy của Build / CI Pipeline.                                            |
| **Pipelines** | `pipelines_build_log`            | `mcp:read`  | Đọc log chi tiết của từng bước chạy trong Build Pipeline.                                               |

---

## 🚀 Triển khai & Phát triển cục bộ

1. **Khởi tạo Cloudflare KV & D1**:
   - Tạo KV namespace `OAUTH_KV` và điền ID vào `wrangler.auth.jsonc`.
   - Tạo D1 database (`npx wrangler d1 create azure-devops-mcp-db`) và điền `database_id` vào `wrangler.jsonc`.
2. **Lưu Secrets**:
   ```bash
   npx wrangler secret put OAUTH_ACCESS_SECRET --config wrangler.auth.jsonc
   npx wrangler secret put PERSONAL_ACCESS_TOKEN --config wrangler.jsonc
   npx wrangler secret put TELEGRAM_BOT_TOKEN --config wrangler.jsonc
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET --config wrangler.jsonc
   ```
3. **Deploy cả 2 Worker**:
   ```bash
   npm run deploy
   ```
4. **Chạy cục bộ (Local Dev)**:
   ```bash
   npm run dev:auth
   npm run dev:mcp
   ```
5. **Kiểm định mã nguồn**:
   ```bash
   npm run lint && npm run format:check && npm run typecheck && npm test
   ```

---

## 📄 Giấy phép (License)

Dự án được phân phối dưới giấy phép mã nguồn mở **[MIT License](LICENSE)**.
