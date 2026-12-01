import type { IActionRepository } from "../../../domain/contracts/action-repository.contract";
import type { ActionRecord, ActionStatus } from "../../../domain/models/action-record.model";

/**
 * @description Outbound persistence adapter backed by Cloudflare D1 SQLite database with automatic
 * schema initialization, legacy column migration, and per-user ownership query support.
 */
export class D1ActionRepository implements IActionRepository {
  /**
   * @description Tracks Cloudflare D1 database instances whose actions table schema and indexes have been verified.
   */
  private static readonly initializedDatabases = new WeakSet<D1Database>();

  /**
   * @description Mandatory Cloudflare D1 Database binding instance.
   */
  private readonly database: D1Database;

  /**
   * @description Initializes a new D1ActionRepository instance.
   * @param database Mandatory Cloudflare D1 database binding instance.
   * @throws Error if the D1Database binding is missing or invalid.
   */
  public constructor(database: D1Database) {
    if (!database || typeof database.prepare !== "function") {
      throw new Error("D1ActionRepository requires a valid Cloudflare D1Database binding ('DB').");
    }
    this.database = database;
  }

  /**
   * @description Ensures the `owner_user_id` column exists on pre-existing `actions` tables created before migration 0002.
   * @param database The target Cloudflare D1 database.
   * @returns Promise resolving when column verification or migration completes.
   * @throws Error if adding the column fails for any reason other than the column already existing.
   */
  private async ensureOwnerUserIdColumn(database: D1Database): Promise<void> {
    try {
      await database.prepare("ALTER TABLE actions ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT 'authorized-operator'").run();
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      // SQLite throws "duplicate column name: owner_user_id" when the column already exists on the table.
      if (errorMessage.toLowerCase().includes("duplicate column")) {
        return;
      }
      throw error;
    }
  }

  /**
   * @description Determines whether a D1 error indicates a missing `owner_user_id` column on an unmigrated table.
   * @param error Caught error from a D1 statement execution.
   * @returns True when the error matches a missing `owner_user_id` column condition.
   */
  private isMissingOwnerUserIdColumnError(error: unknown): boolean {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return /no such column.*owner_user_id/i.test(errorMessage);
  }

  /**
   * @description Ensures the actions table, `owner_user_id` column, and performance indexes exist in Cloudflare D1 storage.
   * @param database The target Cloudflare D1 database.
   * @returns Promise resolving when table verification and indexing completes.
   * @throws Error if table creation, column migration, or index creation fails.
   */
  private async ensureActionsTable(database: D1Database): Promise<void> {
    if (D1ActionRepository.initializedDatabases.has(database)) {
      return;
    }

    await database
      .prepare(
        `CREATE TABLE IF NOT EXISTS actions (
          id TEXT PRIMARY KEY,
          owner_user_id TEXT NOT NULL DEFAULT 'authorized-operator',
          tool_name TEXT NOT NULL,
          action_type TEXT NOT NULL,
          target_id TEXT,
          preview_summary TEXT NOT NULL,
          request_params TEXT NOT NULL,
          status TEXT NOT NULL,
          ado_response TEXT,
          telegram_message_id INTEGER,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        )`,
      )
      .run();

    // Ensure legacy tables created by migration 0001 receive owner_user_id before creating idx_actions_owner_user_id.
    await this.ensureOwnerUserIdColumn(database);

    await database.prepare("CREATE INDEX IF NOT EXISTS idx_actions_status ON actions(status)").run();
    await database.prepare("CREATE INDEX IF NOT EXISTS idx_actions_expires_at ON actions(expires_at)").run();
    await database.prepare("CREATE INDEX IF NOT EXISTS idx_actions_owner_user_id ON actions(owner_user_id)").run();

    D1ActionRepository.initializedDatabases.add(database);
  }

  /**
   * @description Executes the parameterized SQL insert/replace for an action record.
   * @param actionRecord Action record entity to persist.
   * @returns Promise resolving when the D1 insert completes.
   * @throws Error if the D1 statement fails.
   */
  private async executeSaveActionStatement(actionRecord: ActionRecord): Promise<void> {
    await this.database
      .prepare(
        `INSERT OR REPLACE INTO actions (id, owner_user_id, tool_name, action_type, target_id, preview_summary, request_params, status, ado_response, telegram_message_id, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        actionRecord.id,
        actionRecord.owner_user_id,
        actionRecord.tool_name,
        actionRecord.action_type,
        actionRecord.target_id,
        actionRecord.preview_summary,
        actionRecord.request_params,
        actionRecord.status,
        actionRecord.ado_response,
        actionRecord.telegram_message_id,
        actionRecord.created_at,
        actionRecord.expires_at,
      )
      .run();
  }

  /**
   * @description Persists an action record into Cloudflare D1 storage.
   * @param actionRecord Action record entity to persist.
   * @returns Promise resolving when persistence is complete.
   * @throws Error if `owner_user_id` is missing or if Cloudflare D1 persistence fails.
   */
  public async saveAction(actionRecord: ActionRecord): Promise<void> {
    if (!actionRecord.owner_user_id || actionRecord.owner_user_id.trim().length === 0) {
      throw new Error("ActionRecord.owner_user_id is required.");
    }

    await this.ensureActionsTable(this.database);

    try {
      await this.executeSaveActionStatement(actionRecord);
    } catch (error: unknown) {
      // Recover once if an already-cached database handle lacked the owner_user_id column.
      if (this.isMissingOwnerUserIdColumnError(error)) {
        await this.ensureOwnerUserIdColumn(this.database);
        await this.executeSaveActionStatement(actionRecord);
        return;
      }
      throw error;
    }
  }

  /**
   * @description Executes the parameterized SQL query for retrieving an action record by ID and optional owner.
   * @param actionId Unique tracing token identifier.
   * @param ownerUserId Optional authenticated owner user identifier filter.
   * @returns Promise resolving to the matching ActionRecord or null.
   * @throws Error if the D1 query fails.
   */
  private async executeGetActionQuery(actionId: string, ownerUserId?: string): Promise<ActionRecord | null> {
    const baseQuery =
      "SELECT id, owner_user_id, tool_name, action_type, target_id, preview_summary, request_params, status, ado_response, telegram_message_id, created_at, expires_at FROM actions WHERE id = ?";

    if (ownerUserId !== undefined) {
      return await this.database.prepare(`${baseQuery} AND owner_user_id = ?`).bind(actionId, ownerUserId).first<ActionRecord>();
    }

    return await this.database.prepare(baseQuery).bind(actionId).first<ActionRecord>();
  }

  /**
   * @description Retrieves an action record by ID (and optional owner user ID), automatically transitioning expired Hold records.
   * @param actionId Unique tracing token identifier.
   * @param ownerUserId Optional authenticated owner user identifier filter.
   * @returns Promise resolving to the ActionRecord if found, or null otherwise.
   * @throws Error if Cloudflare D1 query or expiration update fails.
   */
  public async getActionById(actionId: string, ownerUserId?: string): Promise<ActionRecord | null> {
    await this.ensureActionsTable(this.database);

    let actionRecord: ActionRecord | null;
    try {
      actionRecord = await this.executeGetActionQuery(actionId, ownerUserId);
    } catch (error: unknown) {
      if (this.isMissingOwnerUserIdColumnError(error)) {
        await this.ensureOwnerUserIdColumn(this.database);
        actionRecord = await this.executeGetActionQuery(actionId, ownerUserId);
      } else {
        throw error;
      }
    }

    if (!actionRecord) {
      return null;
    }

    if (!actionRecord.owner_user_id) {
      actionRecord.owner_user_id = "authorized-operator";
    }

    if (actionRecord.status === "Hold" && Date.now() > actionRecord.expires_at) {
      const transitionedToExpired = await this.expireHoldAction(actionId);
      if (transitionedToExpired) {
        actionRecord.status = "Expired";
      } else {
        const refreshedRecord = await this.executeGetActionQuery(actionId, ownerUserId);
        if (refreshedRecord) {
          actionRecord = refreshedRecord;
          if (!actionRecord.owner_user_id) {
            actionRecord.owner_user_id = "authorized-operator";
          }
        }
      }
    }

    return actionRecord;
  }

  /**
   * @description Atomically claims and transitions an action record from `'Hold'` to `'Executing'` or `'Rejected'`
   * using a conditional `UPDATE ... WHERE id = ? AND status = 'Hold' AND expires_at >= ?` statement.
   * @param actionId Unique tracing token identifier.
   * @param targetStatus Target status (`'Executing'` or `'Rejected'`).
   * @param currentTimestampMilliseconds Current Unix epoch timestamp in milliseconds for expiration validation.
   * @returns Promise resolving to `true` when exactly one row was transitioned (`meta.changes === 1`); `false` otherwise.
   * @throws Error if Cloudflare D1 update execution fails.
   */
  public async claimHoldAction(actionId: string, targetStatus: Extract<ActionStatus, "Executing" | "Rejected">, currentTimestampMilliseconds: number = Date.now()): Promise<boolean> {
    await this.ensureActionsTable(this.database);

    const updateResult = await this.database
      .prepare("UPDATE actions SET status = ? WHERE id = ? AND status = 'Hold' AND expires_at >= ?")
      .bind(targetStatus, actionId, currentTimestampMilliseconds)
      .run();

    return (updateResult.meta?.changes ?? 0) === 1;
  }

  /**
   * @description Atomically transitions an action record from `'Hold'` to `'Expired'`
   * using a conditional `UPDATE actions SET status = 'Expired' WHERE id = ? AND status = 'Hold'` statement,
   * ensuring concurrent clock-boundary checks never overwrite an `'Executing'` or finalized action.
   * @param actionId Unique tracing token identifier.
   * @returns Promise resolving to `true` when the row transitioned (`meta.changes === 1`); `false` otherwise.
   * @throws Error if Cloudflare D1 update execution fails.
   */
  public async expireHoldAction(actionId: string): Promise<boolean> {
    await this.ensureActionsTable(this.database);

    const updateResult = await this.database.prepare("UPDATE actions SET status = 'Expired' WHERE id = ? AND status = 'Hold'").bind(actionId).run();

    return (updateResult.meta?.changes ?? 0) === 1;
  }

  /**
   * @description Updates status, ADO response, and Telegram message ID of an existing action record in Cloudflare D1.
   * @param actionId Unique tracing token identifier.
   * @param status Updated action status ('Hold', 'Executing', 'Approved', 'Rejected', 'Expired').
   * @param azureDevOpsResponse Optional serialized JSON response from Azure DevOps execution.
   * @param telegramMessageId Optional interactive Telegram message identifier.
   * @returns Promise resolving when update completes.
   * @throws Error if Cloudflare D1 update fails.
   */
  public async updateActionStatus(actionId: string, status: ActionStatus, azureDevOpsResponse: string | null = null, telegramMessageId: number | null = null): Promise<void> {
    await this.ensureActionsTable(this.database);

    let updateQuery = "UPDATE actions SET status = ?";
    const queryBinds: (string | number | null)[] = [status];

    if (azureDevOpsResponse !== null) {
      updateQuery += ", ado_response = ?";
      queryBinds.push(azureDevOpsResponse);
    }
    if (telegramMessageId !== null) {
      updateQuery += ", telegram_message_id = ?";
      queryBinds.push(telegramMessageId);
    }

    updateQuery += " WHERE id = ?";
    queryBinds.push(actionId);

    await this.database
      .prepare(updateQuery)
      .bind(...queryBinds)
      .run();
  }
}
