import type { ActionRecord, ActionStatus } from "../models/action-record.model";

/**
 * @description Driven port contract defining persistence operations for Human-in-the-Loop action records.
 */
export interface IActionRepository {
  /**
   * @description Persists a new or updated action record into storage.
   * @param actionRecord Action record entity containing staged details.
   * @returns Promise resolving when persistence is complete.
   * @throws Error if persistence operation fails.
   */
  saveAction(actionRecord: ActionRecord): Promise<void>;

  /**
   * @description Retrieves an action record by its unique tracing token identifier, optionally scoped to an owner user ID.
   * @param actionId Unique tracing token identifier of the action record.
   * @param ownerUserId Optional authenticated owner user identifier filter.
   * @returns Promise resolving to the action record if found, or null otherwise.
   * @throws Error if query operation fails.
   */
  getActionById(actionId: string, ownerUserId?: string): Promise<ActionRecord | null>;

  /**
   * @description Atomically claims and transitions an action record from `'Hold'` to a target state
   * if and only if the record is currently `'Hold'` and has not passed `expires_at`.
   * @param actionId Unique tracing token identifier of the action record.
   * @param targetStatus Target status to transition into (`'Executing'` or `'Rejected'`).
   * @param currentTimestampMilliseconds Current Unix epoch timestamp in milliseconds used for expiration validation.
   * @returns Promise resolving to `true` when this caller claimed the record (`changes === 1`); `false` otherwise.
   * @throws Error if the atomic persistence operation fails.
   */
  claimHoldAction(actionId: string, targetStatus: Extract<ActionStatus, "Executing" | "Rejected">, currentTimestampMilliseconds?: number): Promise<boolean>;

  /**
   * @description Atomically transitions a `'Hold'` action record to `'Expired'` if and only if its current status is still `'Hold'`,
   * preventing concurrent expiration checks from overwriting an in-flight `'Executing'` or finalized record.
   * @param actionId Unique tracing token identifier of the action record.
   * @returns Promise resolving to `true` when the record transitioned from `'Hold'` to `'Expired'` (`changes === 1`); `false` otherwise.
   * @throws Error if the conditional persistence operation fails.
   */
  expireHoldAction(actionId: string): Promise<boolean>;

  /**
   * @description Updates the status, optional execution response, and optional Telegram message ID of an action record.
   * @param actionId Unique tracing token identifier of the action record.
   * @param status Updated action status state ('Hold', 'Executing', 'Approved', 'Rejected', or 'Expired').
   * @param azureDevOpsResponse Optional serialized JSON response from Azure DevOps execution.
   * @param telegramMessageId Optional interactive Telegram message identifier.
   * @returns Promise resolving when update is complete.
   * @throws Error if update operation fails.
   */
  updateActionStatus(actionId: string, status: ActionStatus, azureDevOpsResponse?: string | null, telegramMessageId?: number | null): Promise<void>;
}
