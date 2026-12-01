-- Cloudflare D1 Migration: Actions Table for Human-in-the-Loop Tracing
CREATE TABLE IF NOT EXISTS actions (
    id TEXT PRIMARY KEY,                 -- Tracing Token: act_<uuid>
    tool_name TEXT NOT NULL,             -- wit_work_item_write, repo_pull_request_write...
    action_type TEXT NOT NULL,           -- create_task, update_state, add_comment, create_pr...
    target_id TEXT,                      -- US #100018, PR #12921, repo ID...
    preview_summary TEXT NOT NULL,       -- Bản tóm tắt tiếng Việt hiển thị trên Telegram
    request_params TEXT NOT NULL,        -- Toàn bộ JSON tham số do AI gửi lên
    status TEXT NOT NULL DEFAULT 'Hold', -- 'Hold' | 'Approved' | 'Rejected' | 'Expired'
    ado_response TEXT,                   -- JSON phản hồi từ ADO API sau khi thực thi
    telegram_message_id INTEGER,         -- ID tin nhắn Telegram (để update UI sau khi bấm nút)
    created_at INTEGER NOT NULL,         -- Unix timestamp mili-giây
    expires_at INTEGER NOT NULL          -- Hết hạn sau 15 phút
);

CREATE INDEX IF NOT EXISTS idx_actions_status ON actions(status);
