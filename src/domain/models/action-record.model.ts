/**
 * @description Valid action status states for the Human-in-the-Loop approval lifecycle.
 */
export type ActionStatus = "Hold" | "Executing" | "Approved" | "Rejected" | "Expired";

/**
 * @description Domain entity representing a staged Human-in-the-Loop write action.
 */
export interface ActionRecord {
  /**
   * @description Unique tracing token identifier (e.g., 'act_1234567890abcdef').
   */
  id: string;

  /**
   * @description Authenticated user identifier (`AuthenticatedUserProps.userId`) owning this staged action record.
   */
  owner_user_id: string;

  /**
   * @description Name of the MCP tool that triggered this write action.
   */
  tool_name: string;

  /**
   * @description Action sub-type (e.g., 'create', 'update', 'reply').
   */
  action_type: string;

  /**
   * @description Target entity identifier (e.g., 'PR #12921', 'US #100018', or null if creating new entity).
   */
  target_id: string | null;

  /**
   * @description Formatted preview summary of the proposed mutation presented for user confirmation.
   */
  preview_summary: string;

  /**
   * @description Serialized JSON representation of original request arguments.
   */
  request_params: string;

  /**
   * @description Current approval status of the action record.
   */
  status: ActionStatus;

  /**
   * @description Serialized JSON response returned by Azure DevOps after execution, or null if not executed.
   */
  ado_response: string | null;

  /**
   * @description Message identifier of the interactive Telegram message for subsequent status updates.
   */
  telegram_message_id: number | null;

  /**
   * @description Unix timestamp in milliseconds when the action was staged.
   */
  created_at: number;

  /**
   * @description Unix timestamp in milliseconds when the action expires (e.g., 15 minutes after creation).
   */
  expires_at: number;
}
