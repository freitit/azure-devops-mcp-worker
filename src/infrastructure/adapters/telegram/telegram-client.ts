import type { ITelegramNotifier } from "../../../domain/contracts/telegram-notifier.contract";
import type { ActionRecord } from "../../../domain/models/action-record.model";
import { escapeHtml } from "./telegram-html.helper";

/**
 * @description Structure of a standard Telegram Bot API response wrapper.
 * @template TResult The expected payload type contained in the result field upon success.
 */
interface TelegramApiResponse<TResult> {
  /**
   * @description Whether the Telegram Bot API request succeeded.
   */
  ok: boolean;

  /**
   * @description Result payload returned by Telegram upon successful execution.
   */
  result?: TResult;

  /**
   * @description Human-readable failure description returned by Telegram when ok is false.
   */
  description?: string;
}

/**
 * @description Message result returned upon successful sendMessage invocation.
 */
interface TelegramMessageResult {
  /**
   * @description Unique identifier of the dispatched message within the target chat.
   */
  message_id: number;
}

/**
 * @description Outbound adapter communicating with the Telegram Bot API for HITL approval notifications and callbacks.
 */
export class TelegramClient implements ITelegramNotifier {
  /**
   * @description Telegram Bot API authentication token.
   */
  private readonly botToken?: string;

  /**
   * @description Target Telegram Chat ID / User ID authorized for Human-in-the-Loop approval workflows.
   */
  private readonly targetChatId?: string;

  /**
   * @description Initializes a new TelegramClient adapter instance.
   * @param botToken Optional Telegram Bot token from environment bindings.
   * @param targetChatId Optional target user/chat ID authorized for approvals.
   */
  public constructor(botToken?: string, targetChatId?: string) {
    this.botToken = botToken;
    this.targetChatId = targetChatId;
  }

  /**
   * @description Sends an interactive approval notification with inline buttons to the configured Telegram chat.
   * @param actionRecord Staged action record containing details of the proposed mutation.
   * @returns Promise resolving to the sent message identifier, or null if skipped/failed.
   */
  public async sendApprovalRequest(actionRecord: ActionRecord): Promise<number | null> {
    if (!this.botToken || !this.targetChatId) {
      console.warn("TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is missing. Skipping Telegram message.", {
        hasBotToken: Boolean(this.botToken),
        hasChatId: Boolean(this.targetChatId),
      });
      return null;
    }

    const expirationTimeString = new Date(actionRecord.expires_at).toLocaleTimeString("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh",
    });

    const notificationMessage =
      `🔔 <b>[YÊU CẦU PHÊ DUYỆT THAO TÁC GHI]</b>\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `🛠 <b>Công cụ:</b> <code>${escapeHtml(actionRecord.tool_name)}</code>\n` +
      `📌 <b>Hành động:</b> <code>${escapeHtml(actionRecord.action_type)}</code>\n` +
      (actionRecord.target_id ? `🎯 <b>Mục tiêu:</b> <code>${escapeHtml(actionRecord.target_id)}</code>\n` : "") +
      `📝 <b>Chi tiết:</b>\n${escapeHtml(actionRecord.preview_summary)}\n\n` +
      `🆔 <b>Mã Token:</b> <code>${actionRecord.id}</code>\n` +
      `⏰ <b>Hết hạn lúc:</b> ${expirationTimeString} (15 phút)\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `Bạn có cho phép thực thi lên Azure DevOps?`;

    const inlineKeyboard = {
      inline_keyboard: [
        [
          { text: "✅ Phê duyệt", callback_data: `approve:${actionRecord.id}` },
          { text: "❌ Từ chối", callback_data: `reject:${actionRecord.id}` },
        ],
      ],
    };

    try {
      const apiUrl = `https://api.telegram.org/bot${this.botToken}/sendMessage`;
      const response = await fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: this.targetChatId,
          text: notificationMessage,
          parse_mode: "HTML",
          reply_markup: inlineKeyboard,
        }),
      });

      if (response.ok) {
        const responseData = (await response.json()) as TelegramApiResponse<TelegramMessageResult>;
        return responseData.result?.message_id || null;
      } else {
        const errorText = await response.text();
        console.error("Telegram sendMessage error:", errorText);
      }
    } catch (error: unknown) {
      console.error("Error sending Telegram message:", error);
    }

    return null;
  }

  /**
   * @description Edits an existing Telegram message to reflect state changes (e.g. Approved, Rejected, Error).
   * @param telegramMessageId Unique identifier of the message to update.
   * @param updatedText New HTML-formatted text content.
   * @returns Promise resolving when update request finishes.
   */
  public async updateApprovalMessage(telegramMessageId: number, updatedText: string): Promise<void> {
    if (!this.botToken || !this.targetChatId) {
      return;
    }

    try {
      const apiUrl = `https://api.telegram.org/bot${this.botToken}/editMessageText`;
      const response = await fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: this.targetChatId,
          message_id: telegramMessageId,
          text: updatedText,
          parse_mode: "HTML",
        }),
      });
      if (!response.ok) {
        const errorText = await response.text();
        console.error(`Telegram editMessageText error (${response.status}):`, errorText);
      }
    } catch (error: unknown) {
      console.error("Error updating Telegram message:", error);
    }
  }

  /**
   * @description Acknowledges a Telegram callback query with a brief alert pop-up.
   * @param callbackQueryId Identifier of the callback query event.
   * @param notificationText Brief message text displayed on user's device.
   * @returns Promise resolving when callback answer finishes.
   */
  public async answerCallbackQuery(callbackQueryId: string, notificationText: string): Promise<void> {
    if (!this.botToken) {
      return;
    }

    try {
      const apiUrl = `https://api.telegram.org/bot${this.botToken}/answerCallbackQuery`;
      const response = await fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          callback_query_id: callbackQueryId,
          text: notificationText,
        }),
      });
      if (!response.ok) {
        const errorText = await response.text();
        console.error(`Telegram answerCallbackQuery error (${response.status}):`, errorText);
      }
    } catch (error: unknown) {
      console.error("Error answering callback query:", error);
    }
  }
}
