import type { ActionRecord } from "../models/action-record.model";

/**
 * @description Outbound port contract defining Telegram notification and callback operations.
 */
export interface ITelegramNotifier {
  /**
   * @description Sends an interactive approval notification to the designated Telegram chat.
   * @param actionRecord Staged action record containing operation details.
   * @returns Promise resolving to the sent message identifier, or null if delivery fails or is not configured.
   * @throws Error if network delivery fails unexpectedly.
   */
  sendApprovalRequest(actionRecord: ActionRecord): Promise<number | null>;

  /**
   * @description Updates an existing Telegram approval message text (e.g., after approval, rejection, or failure).
   * @param telegramMessageId Unique identifier of the message to update.
   * @param updatedText New HTML-formatted text content.
   * @returns Promise resolving when the message edit completes.
   * @throws Error if network update fails.
   */
  updateApprovalMessage(telegramMessageId: number, updatedText: string): Promise<void>;

  /**
   * @description Acknowledges a Telegram callback query with a brief pop-up notification.
   * @param callbackQueryId Unique identifier of the callback query.
   * @param notificationText Text message displayed to the user in the Telegram client.
   * @returns Promise resolving when the acknowledgment is sent.
   * @throws Error if network operation fails.
   */
  answerCallbackQuery(callbackQueryId: string, notificationText: string): Promise<void>;
}
