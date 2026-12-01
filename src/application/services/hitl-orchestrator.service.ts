import type { IActionRepository } from "../../domain/contracts/action-repository.contract";
import type { IAzureDevOpsClient } from "../../domain/contracts/azure-devops-client.contract";
import type { ITelegramNotifier } from "../../domain/contracts/telegram-notifier.contract";
import type { ActionRecord } from "../../domain/models/action-record.model";
import type { McpToolResult } from "../../domain/models/mcp-tool.model";
import { escapeHtml } from "../../domain/services/html.util";
import { createErrorResult, createTextResult } from "../../domain/services/spotlight.service";

/**
 * @description Result structure returned upon processing an action approval or rejection request.
 */
export interface HitlExecutionResult {
  /**
   * @description Whether the execution was completed successfully.
   */
  success: boolean;

  /**
   * @description Payload returned by Azure DevOps upon successful execution.
   */
  result?: unknown;

  /**
   * @description Error message description if execution failed.
   */
  error?: string;
}

/**
 * @description Application service orchestrating Human-in-the-Loop (HITL) approval lifecycles,
 * write action staging, Telegram interactive notifications, and approval execution.
 *
 * MECHANISM 8: Human-in-the-Loop (HITL) Action Staging & State Transitions
 * To safeguard production code and work items, all mutating operations (`wit_work_item_write`, `wit_work_item_comment_write`,
 * `repo_pull_request_write`, `repo_pull_request_thread_write`) are intercepted and transitioned into a staged `Hold` state
 * rather than executing immediately.
 *
 * Lifecycle State Machine:
 * 1. Staging (`Hold`): Generates an idempotency tracing token (`act_<16-hex>`), stores parameters and preview summary in D1,
 *    and sends an interactive message with approval/rejection buttons to the user's verified Telegram chat.
 * 2. Polling (`action_get_status`): The AI Agent receives instructions to poll status at progressive intervals (5s, 10s, 20s).
 * 3. Execution (`Approved`): When the authorized user taps 'Approve' in Telegram, `executeApprovedAction()` runs the Azure DevOps
 *    mutation, saves the result, and updates the Telegram message. The next polling query returns the concrete result.
 * 4. Cancellation (`Rejected` / `Expired`): If the user taps 'Reject' or 15 minutes elapse without interaction, the action transitions
 *    to `Rejected` or `Expired`, prohibiting execution.
 */
export class HitlOrchestratorService {
  /**
   * @description Action lifetime duration in milliseconds before expiration (15 minutes).
   */
  public static readonly ACTION_EXPIRATION_DURATION_MS = 15 * 60 * 1000;

  /**
   * @description Initializes a new HitlOrchestratorService instance.
   * @param actionRepository Repository port for persisting and querying action records.
   * @param telegramNotifier Notifier port for sending and updating Telegram approval requests.
   * @param azureDevOpsClient Azure DevOps client port for executing approved mutations.
   */
  public constructor(
    private readonly actionRepository: IActionRepository,
    private readonly telegramNotifier: ITelegramNotifier,
    private readonly azureDevOpsClient: IAzureDevOpsClient,
  ) {}

  /**
   * @description Stages a proposed write action in Hold state, dispatches an interactive Telegram prompt,
   * and returns structured guidance and a tracing token to the calling AI Agent.
   * @param toolName Name of the tool initiating the write action.
   * @param actionType Action sub-type (e.g., 'create', 'update', 'reply').
   * @param targetId Target entity identifier (e.g., 'PR #12921', 'US #100018').
   * @param previewSummary Human-readable summary of proposed changes.
   * @param requestParameters Original tool arguments dictionary.
   * @param ownerUserId Authenticated user identifier owning this staged action (defaults to `'authorized-operator'`).
   * @returns Promise resolving to an MCP tool result containing progressive polling instructions.
   */
  public async stageWriteAction(
    toolName: string,
    actionType: string,
    targetId: string | null,
    previewSummary: string,
    requestParameters: Record<string, unknown>,
    ownerUserId = "authorized-operator",
  ): Promise<McpToolResult> {
    const tracingToken = "act_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const actionRecord: ActionRecord = {
      id: tracingToken,
      owner_user_id: ownerUserId,
      tool_name: toolName,
      action_type: actionType,
      target_id: targetId,
      preview_summary: previewSummary,
      request_params: JSON.stringify(requestParameters),
      status: "Hold",
      ado_response: null,
      telegram_message_id: null,
      created_at: Date.now(),
      expires_at: Date.now() + HitlOrchestratorService.ACTION_EXPIRATION_DURATION_MS,
    };

    await this.actionRepository.saveAction(actionRecord);
    const telegramMessageId = await this.telegramNotifier.sendApprovalRequest(actionRecord);

    if (telegramMessageId) {
      actionRecord.telegram_message_id = telegramMessageId;
      await this.actionRepository.updateActionStatus(tracingToken, "Hold", null, telegramMessageId);
    }

    const agentInstruction = [
      `[HUMAN-IN-THE-LOOP GUARDRAIL ACTIVATED]`,
      `Yêu cầu ghi '${toolName}' đã được đưa vào hàng đợi kiểm duyệt an toàn (Trạng thái: HOLD).`,
      `Mã Tracing Token: ${tracingToken}`,
      `Một thông báo xác nhận kèm nút [✅ Phê duyệt] và [❌ Từ chối] đã được gửi tới Telegram của người dùng.`,
      `\nBản tóm tắt thay đổi:\n${previewSummary}`,
      `\n👉 HƯỚNG DẪN CHO AGENT:`,
      `1. Hãy gọi công cụ 'action_get_status' với tracingToken='${tracingToken}' để thăm dò (polling) kết quả theo các nhịp: 5 giây, 10 giây, 20 giây.`,
      `2. Nếu kết quả trả về status='Approved', bạn sẽ nhận được đầy đủ dữ liệu từ Azure DevOps để tiếp tục trả lời người dùng.`,
      `3. Nếu sau 3 lần thăm dò mà vẫn ở trạng thái 'Hold', hãy dừng polling và thông báo cho người dùng trên chat: "Yêu cầu của bạn đang chờ phê duyệt trên Telegram với mã '${tracingToken}'. Khi bạn bấm duyệt xong, hãy nhắn 'Đã duyệt mã ${tracingToken}' để tôi kiểm tra lại và tiếp tục nhé!"`,
    ].join("\n");

    return createTextResult(agentInstruction, "approval required");
  }

  /**
   * @description Checks the current approval status of a staged action using its tracing token, enforcing caller ownership.
   * @param tracingToken Unique action tracking identifier.
   * @param callerUserId Authenticated user identifier requesting the status check (defaults to `'authorized-operator'`).
   * @returns Promise resolving to an MCP tool result with current state and data, or an error result (`isError: true`).
   */
  public async getActionStatus(tracingToken: string, callerUserId = "authorized-operator"): Promise<McpToolResult> {
    if (!tracingToken) {
      return createErrorResult("tracingToken is required.");
    }

    const actionRecord = await this.actionRepository.getActionById(tracingToken);
    if (!actionRecord) {
      return createErrorResult(`Tracing token '${tracingToken}' was not found or has expired.`);
    }

    // Enforce per-user isolation so one OAuth caller cannot inspect or retrieve results of another user's staged action.
    if (actionRecord.owner_user_id !== callerUserId) {
      return createErrorResult(`Access denied: tracing token '${tracingToken}' belongs to another user.`);
    }

    if (actionRecord.status === "Hold") {
      return createTextResult(
        JSON.stringify(
          {
            status: "Hold",
            tracingToken: actionRecord.id,
            tool: actionRecord.tool_name,
            message: "Người dùng chưa bấm phê duyệt trên Telegram. Hãy tiếp tục chờ hoặc thông báo mã token cho người dùng.",
          },
          null,
          2,
        ),
        "pending approval",
      );
    }

    if (actionRecord.status === "Executing") {
      return createTextResult(
        JSON.stringify(
          {
            status: "Executing",
            tracingToken: actionRecord.id,
            tool: actionRecord.tool_name,
            message: "Thao tác đang được thực thi trên Azure DevOps. Hãy kiểm tra lại sau vài giây.",
          },
          null,
          2,
        ),
        "executing",
      );
    }

    if (actionRecord.status === "Approved") {
      let parsedResult: unknown = actionRecord.ado_response;
      try {
        parsedResult = JSON.parse(actionRecord.ado_response || "{}");
      } catch {
        // Retain raw string if parsing fails
      }

      // Surface failed Azure DevOps executions with isError: true even though approval succeeded.
      if (typeof parsedResult === "object" && parsedResult !== null && !Array.isArray(parsedResult) && "error" in parsedResult && Boolean((parsedResult as Record<string, unknown>).error)) {
        return createErrorResult(
          JSON.stringify(
            {
              status: "Approved",
              tracingToken: actionRecord.id,
              tool: actionRecord.tool_name,
              action: actionRecord.action_type,
              error: (parsedResult as Record<string, unknown>).error,
              message: "Thao tác đã được người dùng phê duyệt qua Telegram nhưng thực thi trên Azure DevOps thất bại.",
            },
            null,
            2,
          ),
        );
      }

      return createTextResult(
        JSON.stringify(
          {
            status: "Approved",
            tracingToken: actionRecord.id,
            tool: actionRecord.tool_name,
            action: actionRecord.action_type,
            result: parsedResult,
            message: "Thao tác đã được người dùng phê duyệt qua Telegram và thực thi thành công trên Azure DevOps!",
          },
          null,
          2,
        ),
        "approved",
      );
    }

    if (actionRecord.status === "Rejected") {
      return createErrorResult(
        JSON.stringify(
          {
            status: "Rejected",
            tracingToken: actionRecord.id,
            message: "Người dùng đã từ chối thao tác này qua Telegram.",
          },
          null,
          2,
        ),
      );
    }

    if (actionRecord.status === "Expired") {
      return createErrorResult(
        JSON.stringify(
          {
            status: "Expired",
            tracingToken: actionRecord.id,
            message: "Yêu cầu đã hết hạn sau 15 phút mà không có phản hồi từ người dùng.",
          },
          null,
          2,
        ),
      );
    }

    return createErrorResult(`Unknown status: ${actionRecord.status}`);
  }

  /**
   * @description Executes an approved write action against Azure DevOps based on the action record parameters.
   * @param actionRecord Approved action record to execute.
   * @returns Promise resolving to execution response payload.
   * @throws Error if tool or action sub-type is unsupported.
   */
  public async executeApprovedAction(actionRecord: ActionRecord): Promise<unknown> {
    const actionArguments = JSON.parse(actionRecord.request_params) as Record<string, unknown>;

    switch (actionRecord.tool_name) {
      case "wit_work_item_write": {
        if (actionRecord.action_type === "create") {
          const project = actionArguments.project as string;
          const workItemType = (actionArguments.workItemType as string) || "Task";
          const parentId = actionArguments.parentId as number | undefined;
          const fields = (actionArguments.fields as Record<string, unknown>) || {};

          const allFields: Record<string, unknown> = {
            title: actionArguments.title,
            description: actionArguments.description,
            assignedTo: actionArguments.assignedTo,
            areaPath: actionArguments.areaPath,
            iterationPath: actionArguments.iterationPath,
            priority: actionArguments.priority,
            remainingWork: actionArguments.remainingWork,
            activity: actionArguments.activity,
            ...fields,
          };
          return await this.azureDevOpsClient.createWorkItem(project, workItemType, allFields, parentId);
        }

        if (actionRecord.action_type === "update") {
          const workItemId = actionArguments.id as number;
          const project = actionArguments.project as string | undefined;
          const fields = (actionArguments.fields as Record<string, unknown>) || {};

          const allFields: Record<string, unknown> = {
            state: actionArguments.state,
            title: actionArguments.title,
            description: actionArguments.description,
            assignedTo: actionArguments.assignedTo,
            remainingWork: actionArguments.remainingWork,
            ...fields,
          };
          return await this.azureDevOpsClient.updateWorkItem(workItemId, allFields, project);
        }

        throw new Error(`Unsupported action_type: ${actionRecord.action_type}`);
      }

      case "wit_work_item_comment_write": {
        const project = actionArguments.project as string;
        const workItemId = actionArguments.id as number;
        const commentText = actionArguments.text as string;
        return await this.azureDevOpsClient.addWorkItemComment(project, workItemId, commentText);
      }

      case "repo_pull_request_write": {
        if (actionRecord.action_type === "create") {
          const project = actionArguments.project as string;
          const repositoryId = actionArguments.repositoryId as string;
          const sourceRefName = actionArguments.sourceRefName as string;
          const targetRefName = actionArguments.targetRefName as string;
          const title = actionArguments.title as string;
          const description = actionArguments.description as string;
          const isDraft = actionArguments.isDraft as boolean | undefined;
          const workItemIds = actionArguments.workItemIds as number[] | undefined;

          return await this.azureDevOpsClient.createPullRequest(project, repositoryId, sourceRefName, targetRefName, title, description, isDraft, workItemIds);
        }

        if (actionRecord.action_type === "update") {
          const project = actionArguments.project as string;
          const repositoryId = actionArguments.repositoryId as string;
          const pullRequestId = actionArguments.pullRequestId as number;
          const status = actionArguments.status as string | undefined;
          const title = actionArguments.title as string | undefined;
          const description = actionArguments.description as string | undefined;

          return await this.azureDevOpsClient.updatePullRequest(project, repositoryId, pullRequestId, status, title, description);
        }

        throw new Error(`Unsupported action_type: ${actionRecord.action_type}`);
      }

      case "repo_pull_request_thread_write": {
        const action = (actionArguments.action as string) || "create";
        const project = actionArguments.project as string;
        const repositoryId = actionArguments.repositoryId as string;
        const pullRequestId = actionArguments.pullRequestId as number;
        const threadId = actionArguments.threadId as number;
        const commentId = actionArguments.commentId as number;
        const commentContent = actionArguments.commentContent as string;
        const filePath = actionArguments.filePath as string | undefined;
        const lineNumber = actionArguments.lineNumber as number | undefined;
        const status = actionArguments.status as string | number | undefined;
        const parentCommentId = actionArguments.parentCommentId as number | undefined;

        if (action === "create") {
          return await this.azureDevOpsClient.createPullRequestThread(project, repositoryId, pullRequestId, commentContent, filePath, lineNumber, status);
        }
        if (action === "reply") {
          return await this.azureDevOpsClient.replyPullRequestThread(project, repositoryId, pullRequestId, threadId, commentContent, parentCommentId);
        }
        if (action === "update") {
          return await this.azureDevOpsClient.updatePullRequestComment(project, repositoryId, pullRequestId, threadId, commentId, commentContent);
        }
        if (action === "update_status") {
          return await this.azureDevOpsClient.updatePullRequestThreadStatus(project, repositoryId, pullRequestId, threadId, status || 1);
        }

        throw new Error(`Unsupported action in thread_write: ${action}`);
      }

      default:
        throw new Error(`Unknown tool: ${actionRecord.tool_name}`);
    }
  }

  /**
   * @description Atomically claims a non-expired Hold action, executes it on Azure DevOps, records the result, and updates the Telegram message.
   * @param actionId Unique tracing token identifier.
   * @param telegramMessageId Optional Telegram message ID to update with the success or failure status.
   * @returns Promise resolving to an execution result object.
   */
  public async approveAction(actionId: string, telegramMessageId?: number | null): Promise<HitlExecutionResult> {
    const actionRecord = await this.actionRepository.getActionById(actionId);
    if (!actionRecord) {
      return { success: false, error: "Action record not found" };
    }

    if (actionRecord.status !== "Hold") {
      return { success: false, error: `Action '${actionId}' cannot be approved because its status is '${actionRecord.status}'.` };
    }

    const currentTimestampMilliseconds = Date.now();
    if (currentTimestampMilliseconds > actionRecord.expires_at) {
      const expired = await this.actionRepository.expireHoldAction(actionId);
      if (!expired) {
        return { success: false, error: `Action '${actionId}' is no longer in 'Hold' state or has already been claimed.` };
      }
      return { success: false, error: `Action '${actionId}' has expired.` };
    }

    // Atomically transition Hold -> Executing before calling Azure DevOps so concurrent webhook deliveries cannot double-execute.
    const claimed = await this.actionRepository.claimHoldAction(actionId, "Executing", currentTimestampMilliseconds);
    if (!claimed) {
      return { success: false, error: `Action '${actionId}' is no longer in 'Hold' state or has already been claimed.` };
    }

    try {
      const executionResult = await this.executeApprovedAction(actionRecord);
      const serializedResult = JSON.stringify(executionResult, null, 2);
      await this.actionRepository.updateActionStatus(actionId, "Approved", serializedResult);

      const targetMessageId = telegramMessageId ?? actionRecord.telegram_message_id;
      if (targetMessageId) {
        await this.telegramNotifier.updateApprovalMessage(
          targetMessageId,
          `✅ <b>[ĐÃ PHÊ DUYỆT & THỰC THI THÀNH CÔNG]</b>\n` +
            `━━━━━━━━━━━━━━━━━━\n` +
            `🛠 <b>Công cụ:</b> <code>${escapeHtml(actionRecord.tool_name)}</code>\n` +
            `📌 <b>Hành động:</b> <code>${escapeHtml(actionRecord.action_type)}</code>\n` +
            (actionRecord.target_id ? `🎯 <b>Mục tiêu:</b> <code>${escapeHtml(actionRecord.target_id)}</code>\n` : "") +
            `🆔 <b>Mã Token:</b> <code>${actionRecord.id}</code>\n` +
            `━━━━━━━━━━━━━━━━━━\n` +
            `🎉 Thao tác đã được thực thi thành công trên Azure DevOps!`,
        );
      }

      return { success: true, result: executionResult };
    } catch (executionError: unknown) {
      const errorMessage = executionError instanceof Error ? executionError.message : String(executionError);
      console.error("Execution failed:", executionError);
      const serializedError = JSON.stringify({ error: errorMessage });
      await this.actionRepository.updateActionStatus(actionId, "Approved", serializedError);

      const targetMessageId = telegramMessageId ?? actionRecord.telegram_message_id;
      if (targetMessageId) {
        await this.telegramNotifier.updateApprovalMessage(
          targetMessageId,
          `⚠️ <b>[ĐÃ PHÊ DUYỆT NHƯNG THỰC THI THẤT BẠI]</b>\n` +
            `━━━━━━━━━━━━━━━━━━\n` +
            `🛠 <b>Công cụ:</b> <code>${escapeHtml(actionRecord.tool_name)}</code>\n` +
            `🆔 <b>Mã Token:</b> <code>${actionRecord.id}</code>\n` +
            `━━━━━━━━━━━━━━━━━━\n` +
            `❌ Lỗi Azure DevOps: <code>${escapeHtml(errorMessage)}</code>`,
        );
      }

      return { success: false, error: errorMessage };
    }
  }

  /**
   * @description Atomically rejects a staged non-expired Hold action, marks it as Rejected, and updates the Telegram message.
   * @param actionId Unique tracing token identifier.
   * @param telegramMessageId Optional Telegram message ID to update with the rejection notice.
   * @returns Promise resolving to an execution result object.
   */
  public async rejectAction(actionId: string, telegramMessageId?: number | null): Promise<HitlExecutionResult> {
    const actionRecord = await this.actionRepository.getActionById(actionId);
    if (!actionRecord) {
      return { success: false, error: "Action record not found" };
    }

    if (actionRecord.status !== "Hold") {
      return { success: false, error: `Action '${actionId}' cannot be rejected because its status is '${actionRecord.status}'.` };
    }

    const currentTimestampMilliseconds = Date.now();
    if (currentTimestampMilliseconds > actionRecord.expires_at) {
      const expired = await this.actionRepository.expireHoldAction(actionId);
      if (!expired) {
        return { success: false, error: `Action '${actionId}' is no longer in 'Hold' state or has already been claimed.` };
      }
      return { success: false, error: `Action '${actionId}' has expired.` };
    }

    const claimed = await this.actionRepository.claimHoldAction(actionId, "Rejected", currentTimestampMilliseconds);
    if (!claimed) {
      return { success: false, error: `Action '${actionId}' is no longer in 'Hold' state or has already been claimed.` };
    }

    const targetMessageId = telegramMessageId ?? actionRecord.telegram_message_id;
    if (targetMessageId) {
      await this.telegramNotifier.updateApprovalMessage(
        targetMessageId,
        `❌ <b>[ĐÃ TỪ CHỐI THAO TÁC]</b>\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `🛠 <b>Công cụ:</b> <code>${escapeHtml(actionRecord.tool_name)}</code>\n` +
          `📌 <b>Hành động:</b> <code>${escapeHtml(actionRecord.action_type)}</code>\n` +
          (actionRecord.target_id ? `🎯 <b>Mục tiêu:</b> <code>${escapeHtml(actionRecord.target_id)}</code>\n` : "") +
          `🆔 <b>Mã Token:</b> <code>${actionRecord.id}</code>\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `Bạn đã từ chối thao tác này. Agent sẽ nhận được thông báo từ chối khi kiểm tra trạng thái.`,
      );
    }

    return { success: true };
  }
}
