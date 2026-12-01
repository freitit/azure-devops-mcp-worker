import type { HitlOrchestratorService } from "../../application/services/hitl-orchestrator.service";
import type { IActionRepository } from "../../domain/contracts/action-repository.contract";
import type { ITelegramNotifier } from "../../domain/contracts/telegram-notifier.contract";
import type { McpWorkerEnvironment } from "../../domain/models/environment.model";
import type { SecretVerifier } from "./oauth-authorize.controller";

/**
 * @description Structure representing the Telegram user sending a callback query.
 */
interface TelegramWebhookUser {
  /**
   * @description Unique numeric Telegram user identifier.
   */
  id: number;
}

/**
 * @description Structure representing the Telegram message containing the interactive inline keyboard.
 */
interface TelegramWebhookMessage {
  /**
   * @description Unique Telegram message identifier within the chat.
   */
  message_id: number;
}

/**
 * @description Structure representing an incoming interactive callback query from an inline keyboard button press.
 */
interface TelegramCallbackQuery {
  /**
   * @description Unique identifier for this callback query.
   */
  id: string;

  /**
   * @description Sender of the callback query.
   */
  from?: TelegramWebhookUser;

  /**
   * @description Data associated with the callback button (e.g., 'approve:act_123' or 'reject:act_123').
   */
  data?: string;

  /**
   * @description Message containing the inline keyboard that originated the query.
   */
  message?: TelegramWebhookMessage;
}

/**
 * @description Structure of an incoming Telegram webhook update payload for callback queries.
 */
interface TelegramWebhookUpdate {
  /**
   * @description Incoming callback query triggered by an inline keyboard interaction.
   */
  callback_query?: TelegramCallbackQuery;
}

/**
 * @description Controller handling Telegram Webhook callback queries for Human-in-the-Loop approval events.
 * Enforces constant-time transport secret verification via `X-Telegram-Bot-Api-Secret-Token` and strict
 * sender identity authorization against `TELEGRAM_CHAT_ID`.
 */
export class TelegramWebhookController {
  /**
   * @description Initializes a new TelegramWebhookController instance.
   * @param hitlOrchestrator Application service managing action approvals and execution.
   * @param actionRepository Persistence repository for retrieving action record details.
   * @param telegramNotifier Adapter for answering Telegram callback popups.
   * @param verifySecret Constant-time secret verifier injected from the worker composition root.
   */
  public constructor(
    private readonly hitlOrchestrator: HitlOrchestratorService,
    private readonly actionRepository: IActionRepository,
    private readonly telegramNotifier: ITelegramNotifier,
    private readonly verifySecret: SecretVerifier,
  ) {}

  /**
   * @description Handles `POST /telegram/webhook` requests from the Telegram Bot API.
   * Requires a non-empty `TELEGRAM_WEBHOOK_SECRET` (failing closed with HTTP 503 when unset),
   * verifies `X-Telegram-Bot-Api-Secret-Token` in constant time, enforces trimmed `TELEGRAM_CHAT_ID` sender matching,
   * and ensures all callback queries are acknowledged.
   * @param request Incoming HTTP request from Telegram.
   * @param environment MCP Worker environment bindings containing Telegram security settings.
   * @returns Promise resolving to HTTP 200 OK or an HTTP 400/401/403/503 security error response.
   * @throws Never throws directly unless underlying persistence or notification adapters raise unrecoverable errors.
   */
  public async handleWebhook(request: Request, environment: McpWorkerEnvironment): Promise<Response> {
    const configuredWebhookSecret = (environment.TELEGRAM_WEBHOOK_SECRET ?? "").trim();
    if (!configuredWebhookSecret) {
      return new Response("Service Unavailable: Telegram webhook secret is not configured", { status: 503 });
    }

    const secretTokenHeader = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    const isValidSecret = await this.verifySecret(secretTokenHeader ?? "", configuredWebhookSecret);
    if (!isValidSecret) {
      return new Response("Unauthorized: Invalid secret token", { status: 401 });
    }

    let webhookUpdate: TelegramWebhookUpdate;
    try {
      webhookUpdate = (await request.json()) as TelegramWebhookUpdate;
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }

    if (webhookUpdate.callback_query) {
      const callbackQuery = webhookUpdate.callback_query;

      // Require sender identity whenever TELEGRAM_CHAT_ID is configured so missing `from` cannot bypass authorization.
      const configuredChatId = (environment.TELEGRAM_CHAT_ID ?? "").trim();
      if (configuredChatId) {
        const senderUserId = callbackQuery.from ? String(callbackQuery.from.id).trim() : "";
        if (!callbackQuery.from || senderUserId !== configuredChatId) {
          await this.telegramNotifier.answerCallbackQuery(callbackQuery.id, "⛔ Bạn không có quyền phê duyệt thao tác này!");
          return new Response("Forbidden: Unauthorized user", { status: 403 });
        }
      }

      const callbackData = callbackQuery.data || "";
      const [actionCommand, actionId] = callbackData.split(":");

      if (actionCommand !== "approve" && actionCommand !== "reject") {
        await this.telegramNotifier.answerCallbackQuery(callbackQuery.id, "Lệnh thao tác không hợp lệ!");
        return new Response("ok", { status: 200 });
      }

      if (!actionId) {
        await this.telegramNotifier.answerCallbackQuery(callbackQuery.id, "Mã thao tác không hợp lệ!");
        return new Response("ok", { status: 200 });
      }

      const actionRecord = await this.actionRepository.getActionById(actionId);
      if (!actionRecord) {
        await this.telegramNotifier.answerCallbackQuery(callbackQuery.id, "Mã thao tác không tồn tại hoặc đã hết hạn!");
        return new Response("ok", { status: 200 });
      }

      if (actionRecord.status !== "Hold") {
        await this.telegramNotifier.answerCallbackQuery(callbackQuery.id, `Thao tác này đã ở trạng thái '${actionRecord.status}'!`);
        return new Response("ok", { status: 200 });
      }

      const telegramMessageId = callbackQuery.message?.message_id;

      if (actionCommand === "reject") {
        const rejectResult = await this.hitlOrchestrator.rejectAction(actionId, telegramMessageId);
        const notificationMessage = rejectResult.success ? "❌ Đã từ chối thao tác!" : `⚠️ ${rejectResult.error ?? "Không thể từ chối thao tác!"}`;
        await this.telegramNotifier.answerCallbackQuery(callbackQuery.id, notificationMessage);
        return new Response("ok", { status: 200 });
      }

      await this.telegramNotifier.answerCallbackQuery(callbackQuery.id, "⏳ Đang thực thi lên Azure DevOps...");
      await this.hitlOrchestrator.approveAction(actionId, telegramMessageId);
      return new Response("ok", { status: 200 });
    }

    return new Response("ok", { status: 200 });
  }
}
