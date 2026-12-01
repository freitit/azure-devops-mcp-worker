[ [English](README.md) | **Tiếng Việt** ]

<p align="center">
  <img src="assets/logo.jpg" alt="Azure DevOps MCP Server Logo" width="160" style="border-radius: 20px;" />
</p>

# Azure DevOps Remote MCP Server on Cloudflare Workers

> Dự án này được chuyển đổi (port) và nâng cấp từ kho mã nguồn chính thức của Microsoft: [microsoft/azure-devops-mcp](https://github.com/microsoft/azure-devops-mcp), được thiết kế lại để chạy siêu nhẹ không cần server (Serverless Edge) trên nền tảng **Cloudflare Workers**.

Server cung cấp giao thức **Model Context Protocol (MCP)** chuẩn quốc tế (hỗ trợ cả **Streamable HTTP** lẫn **Server-Sent Events - SSE**), tương thích hoàn toàn với **Gemini Web**, Claude Desktop, Cursor, v.v., kết nối trực tiếp đến **Azure DevOps Services** thông qua **Personal Access Token (PAT)** mà không bị giới hạn bởi chính sách Microsoft Entra ID (Azure AD).

---

## ⚡ Điểm nổi bật & Cải tiến so với bản gốc

1. **Chạy trên Cloudflare Workers Edge (Serverless):**
   - Miễn phí **100.000 requests/ngày** (3 triệu requests/tháng).
   - Khởi động **0ms (Zero Cold Start)** với V8 Isolates, không cần chạy container Docker hay tốn chi phí thuê máy chủ lưu trữ.
2. **Cơ chế Human-in-the-Loop (Phê duyệt qua Telegram & D1):**
   - Không thực thi tùy tiện: Mọi thao tác ghi (`*_write`) đều được tự động đưa vào trạng thái chờ (`Hold`), lưu trữ vào cơ sở dữ liệu **Cloudflare D1** và bắn thông báo kèm nút duyệt `[✅ Phê duyệt]` / `[❌ Từ chối]` về ứng dụng **Telegram** của bạn.
   - Cơ chế Polling an toàn (`action_get_status`) giúp Agent không bị timeout khi chờ con người xác nhận.
3. **Bảo mật kép cho Telegram Webhook:**
   - Xác thực token header bí mật `X-Telegram-Bot-Api-Secret-Token` từ Telegram.
   - Kiểm duyệt định danh `from.id`, chỉ cho phép duy nhất chủ sở hữu (`TELEGRAM_CHAT_ID`) bấm duyệt.
4. **Tương thích toàn diện với Gemini Web & OAuth:**
   - Tích hợp sẵn endpoint cấp quyền chuẩn **OAuth 2.1** và **HTTP Basic Auth**, bảo vệ server an toàn trước các truy cập trái phép từ Internet.
5. **Tự động khởi tạo cơ sở dữ liệu (Auto-provisioning):**
   - Bảng và chỉ mục SQLite trên Cloudflare D1 được tự động kiểm tra và tạo ngay trong runtime (`CREATE TABLE IF NOT EXISTS`), không cần chạy file migration thủ công.

---

## 📋 Danh sách biến môi trường & Cấu hình Secrets

Hệ thống kết hợp cấu hình mở trong file `wrangler.jsonc` và các khóa bí mật được mã hóa trên Cloudflare Secret Store:

| Tên biến                  |         Loại         | Mục đích                                                                | Cách cấu hình                                     |
| :------------------------ | :------------------: | :---------------------------------------------------------------------- | :------------------------------------------------ |
| `AZURE_DEVOPS_ORG`        | Biến thường (`vars`) | Tên tổ chức Azure DevOps của bạn (ví dụ: `example-org`).                | Đặt trong `wrangler.jsonc`                        |
| `MCP_ENABLED_TOOLSETS`    | Biến thường (`vars`) | Danh sách nhóm công cụ được bật (mặc định: `repos,wit,core,pipelines`). | Đặt trong `wrangler.jsonc`                        |
| `CLIENT_ID`               | Biến thường (`vars`) | Mã định danh client dùng cho Gemini Web OAuth (ví dụ: `my-client`).     | Đặt trong `wrangler.jsonc`                        |
| `TELEGRAM_CHAT_ID`        | Biến thường (`vars`) | ID tài khoản cá nhân Telegram nhận tin nhắn phê duyệt.                  | Đặt trong `wrangler.jsonc`                        |
| `PERSONAL_ACCESS_TOKEN`   |    **Secret** 🔒     | Token PAT từ Azure DevOps có quyền đọc/ghi Work Items, Repos, Builds.   | `npx wrangler secret put PERSONAL_ACCESS_TOKEN`   |
| `CLIENT_SECRET`           |    **Secret** 🔒     | Mật khẩu client dùng xác thực OAuth giữa Gemini Web và Worker.          | `npx wrangler secret put CLIENT_SECRET`           |
| `TELEGRAM_BOT_TOKEN`      |    **Secret** 🔒     | Token xác thực Telegram Bot nhận từ `@BotFather`.                       | `npx wrangler secret put TELEGRAM_BOT_TOKEN`      |
| `TELEGRAM_WEBHOOK_SECRET` |    **Secret** 🔒     | Chuỗi bí mật chống giả mạo khi Telegram gọi webhook phê duyệt.          | `npx wrangler secret put TELEGRAM_WEBHOOK_SECRET` |
| `DB`                      |    **D1 Binding**    | Liên kết tới cơ sở dữ liệu Cloudflare D1 lưu trạng thái phê duyệt.      | Cấu hình `d1_databases` trong `wrangler.jsonc`    |

---

## 🛠️ Danh mục Công cụ (MCP Tools)

| Nhóm          | Tên Tool                         | Mô tả chức năng                                                                                                                                   |
| :------------ | :------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Repos**     | `repo_pull_request`              | Lấy chi tiết Pull Request (tiêu đề, tác giả, trạng thái, nhánh source/target, review status).                                                     |
| **Repos**     | `repo_file`                      | Đọc nội dung file trực tiếp từ repository trên Azure DevOps Git.                                                                                  |
| **Repos**     | `repo_pull_request_thread`       | Đọc toàn bộ thread bình luận và review code trong Pull Request.                                                                                   |
| **Repos**     | `repo_pull_request_thread_write` | Quản lý thread review: tạo mới (`create`), trả lời (`reply`), sửa comment (`update`), đổi trạng thái (`update_status`) (Kiểm duyệt qua Telegram). |
| **Repos**     | `repo_pull_request_write`        | Tạo mới hoặc cập nhật Pull Request (Kiểm duyệt an toàn qua Telegram).                                                                             |
| **Boards**    | `wit_work_item`                  | Truy xuất chi tiết User Story, Task, Bug, Epic theo ID hoặc theo danh sách ID.                                                                    |
| **Boards**    | `wit_work_item_write`            | Tạo mới (`create`) hoặc cập nhật (`update`) Work Item (Kiểm duyệt an toàn qua Telegram).                                                          |
| **Boards**    | `wit_work_item_comment_write`    | Thêm thảo luận/bình luận vào Work Item (Kiểm duyệt an toàn qua Telegram).                                                                         |
| **Boards**    | `wit_query`                      | Truy vấn danh sách work items thông qua câu lệnh truy vấn WIQL.                                                                                   |
| **HITL**      | `action_get_status`              | Polling kết quả phê duyệt của lệnh ghi theo mã `tracingToken`.                                                                                    |
| **Core**      | `core_list_projects`             | Liệt kê danh sách tất cả các dự án trong Organization.                                                                                            |
| **Core**      | `core_list_project_teams`        | Liệt kê các nhóm (teams) thuộc một dự án cụ thể.                                                                                                  |
| **Pipelines** | `pipelines_build`                | Kiểm tra lịch sử và trạng thái chạy của Build / CI Pipeline.                                                                                      |
| **Pipelines** | `pipelines_build_log`            | Đọc log chi tiết của từng bước chạy trong Build Pipeline.                                                                                         |

---

## 🚀 Hướng dẫn Triển khai (Deploy) Nhanh

### Bước 1: Khởi tạo Database Cloudflare D1

> 💡 Bảng dữ liệu sẽ được Worker tự động tạo khi chạy, bạn chỉ cần tạo Database instance 1 lần:

- **Cách 1 (Qua Cloudflare Dashboard - Khuyên dùng):**
  Vào Dashboard -> **Workers & Pages** -> chọn Worker `azure-devops-mcp-workers` -> **Settings** -> **Bindings** -> Chọn **Add** -> **D1 Database**:
  - Variable name: `DB`
  - D1 database: Bấm **Create new database** đặt tên `azure-devops-mcp-db` -> **Save & Deploy**.
- **Cách 2 (Qua CLI):**
  ```bash
  npx wrangler d1 create azure-devops-mcp-db
  ```
  Dán `database_id` nhận được vào `wrangler.jsonc`.

### Bước 2: Tạo Telegram Bot & Lưu Secrets

1. Mở Telegram, chat với `@BotFather` gõ `/newbot` để tạo bot và lấy `TELEGRAM_BOT_TOKEN`.
2. Chat với `@userinfobot` để lấy `id` của bạn và điền vào `TELEGRAM_CHAT_ID` trong `wrangler.jsonc`.
3. Chạy các lệnh lưu Secret lên Cloudflare:

   ```bash
   npx wrangler secret put PERSONAL_ACCESS_TOKEN
   # Dán mã Personal Access Token Azure DevOps của bạn

   npx wrangler secret put CLIENT_SECRET
   # Dán mật khẩu bí mật bạn muốn dùng để kết nối Gemini Web

   npx wrangler secret put TELEGRAM_BOT_TOKEN
   # Dán token Bot Telegram

   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
   # Nhập chuỗi secret ngẫu nhiên dùng để xác thực webhook
   ```

4. Đăng ký Webhook cho Telegram Bot:
   ```bash
   curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{
       "url": "https://<your-worker-domain>/telegram/webhook",
       "secret_token": "<TELEGRAM_WEBHOOK_SECRET>"
     }'
   ```

### Bước 3: Deploy Worker

```bash
npm run deploy
```

---

## 🤖 Kết nối với Gemini Web

Vào mục **Settings** -> **Connected Apps** -> **Connect to an MCP Server**:

- **MCP server URL:** `https://<your-worker-domain>/mcp`
- **Client ID:** Điền đúng giá trị `CLIENT_ID` đã cấu hình trong `wrangler.jsonc` (ví dụ: `my-client`).
- **Client secret:** Điền đúng giá trị bạn đã nhập ở `npx wrangler secret put CLIENT_SECRET`.
- Bấm **Next** để hoàn tất liên kết!

---

## 📄 Giấy phép (License)

Dự án được phân phối dưới giấy phép mã nguồn mở **[MIT License](LICENSE)**.
