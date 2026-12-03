import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HitlOrchestratorService } from "../src/application/services/hitl-orchestrator.service";
import { ToolDispatcherService } from "../src/application/services/tool-dispatcher.service";
import type { IAzureDevOpsClient } from "../src/domain/contracts/azure-devops-client.contract";
import type { ITelegramNotifier } from "../src/domain/contracts/telegram-notifier.contract";
import type { ActionRecord } from "../src/domain/models/action-record.model";
import type { AuthWorkerEnvironment, McpWorkerEnvironment } from "../src/domain/models/environment.model";
import { AzureDevOpsClient } from "../src/infrastructure/adapters/azure-devops/azure-devops-client";
import { buildJsonPatch } from "../src/infrastructure/adapters/azure-devops/json-patch.builder";
import { D1ActionRepository } from "../src/infrastructure/adapters/persistence/d1-action.repository";
import { TelegramClient } from "../src/infrastructure/adapters/telegram/telegram-client";
import { verifySecretConstantTime } from "../src/infrastructure/security/constant-time.util";
import { convertInputSchemaToZodObject } from "../src/presentation/adapters/json-schema-to-zod.adapter";
import { TelegramWebhookController } from "../src/presentation/controllers/telegram-webhook.controller";
import type { AuthServerEntrypoint } from "../src/workers/auth-server";
import type mcpServerDefaultExport from "../src/workers/mcp-server";
import {
  type ControlledFetchController,
  createAuthWorkerEnvironment,
  createMcpPostRequest,
  createMcpWorkerEnvironment,
  createMockExecutionContext,
  installControlledFetchMock,
  issueOAuthTokenViaConsentFlow,
  loadAuthServerEntrypoint,
  loadMcpServerWorker,
  MockD1Database,
  parseMcpResponseBody,
} from "./helpers/cloudflare-test-harness";

vi.mock("cloudflare:workers", async () => {
  const shimModule = await import("./helpers/cloudflare-workers-shim");
  return {
    WorkerEntrypoint: shimModule.installCloudflareWorkersRuntimeShim(),
  };
});

/**
 * @description Loaded `AuthServerEntrypoint` class bound to the Node-compatible `WorkerEntrypoint` shim.
 */
let AuthServerEntrypointClass: typeof AuthServerEntrypoint;

/**
 * @description Loaded default export of the MCP Resource Server Worker (`src/workers/mcp-server.ts`).
 */
let mcpServerWorker: typeof mcpServerDefaultExport;

/**
 * @description Records calls made to `ITelegramNotifier` during HITL and webhook unit tests.
 */
class RecordingTelegramNotifier implements ITelegramNotifier {
  /**
   * @description Captured `sendApprovalRequest` action records.
   */
  public readonly sentApprovalRequests: ActionRecord[] = [];

  /**
   * @description Captured `updateApprovalMessage` calls.
   */
  public readonly updatedApprovalMessages: Array<{ telegramMessageId: number; updatedText: string }> = [];

  /**
   * @description Captured `answerCallbackQuery` calls.
   */
  public readonly answeredCallbackQueries: Array<{ callbackQueryId: string; notificationText: string }> = [];

  /**
   * @description Synthetic Telegram message identifier returned on `sendApprovalRequest`.
   */
  public nextMessageId = 5001;

  /**
   * @description Records an approval request dispatch and returns a synthetic Telegram message ID.
   * @param actionRecord Staged action record.
   * @returns Promise resolving to the synthetic Telegram message ID.
   */
  public async sendApprovalRequest(actionRecord: ActionRecord): Promise<number | null> {
    this.sentApprovalRequests.push({ ...actionRecord });
    return this.nextMessageId++;
  }

  /**
   * @description Records a Telegram approval message edit.
   * @param telegramMessageId Existing Telegram message identifier.
   * @param updatedText New HTML-formatted message body.
   * @returns Promise resolving immediately.
   */
  public async updateApprovalMessage(telegramMessageId: number, updatedText: string): Promise<void> {
    this.updatedApprovalMessages.push({ telegramMessageId, updatedText });
  }

  /**
   * @description Records a Telegram callback query pop-up answer.
   * @param callbackQueryId Telegram callback query identifier.
   * @param notificationText Notification message presented to the Telegram user.
   * @returns Promise resolving immediately.
   */
  public async answerCallbackQuery(callbackQueryId: string, notificationText: string): Promise<void> {
    this.answeredCallbackQueries.push({ callbackQueryId, notificationText });
  }
}

/**
 * @description Configurable fake `IAzureDevOpsClient` tracking executed mutations and supporting error injection.
 */
class RecordingAzureDevOpsClient implements IAzureDevOpsClient {
  /**
   * @description Captured write operations invoked after HITL approval.
   */
  public readonly executedMutations: Array<{ operation: string; payload: Record<string, unknown> }> = [];

  /**
   * @description Optional error message thrown on mutating calls to verify failure handling.
   */
  public mutationErrorMessage: string | null = null;

  /**
   * @description Mock `getPullRequest` implementation supporting PR project/repository auto-resolution.
   * @param project Optional project name.
   * @param repositoryId Optional repository ID.
   * @param pullRequestId Pull request identifier.
   * @returns Mock pull request metadata object.
   */
  public async getPullRequest(project: string | undefined, repositoryId: string | undefined, pullRequestId: number): Promise<unknown | null> {
    return {
      pullRequestId,
      repository: {
        id: repositoryId ?? "repo-resolved-1",
        name: repositoryId ?? "backend-api",
        project: {
          id: "project-uuid-1",
          name: project ?? "ExampleProject",
        },
      },
    };
  }

  /**
   * @description Mock `getPullRequestChanges` returning null for HITL unit tests.
   * @returns Null payload.
   */
  public async getPullRequestChanges(): Promise<null> {
    return null;
  }

  /**
   * @description Mock `listPullRequests` returning empty list.
   * @returns Empty array.
   */
  public async listPullRequests(): Promise<unknown | null> {
    return [];
  }

  /**
   * @description Mock `getPullRequestThreads` returning empty list.
   * @returns Empty array.
   */
  public async getPullRequestThreads(): Promise<unknown | null> {
    return [];
  }

  /**
   * @description Mock `getFileContent` returning sample text.
   * @returns Sample file text.
   */
  public async getFileContent(): Promise<string | null> {
    return "sample-file-content";
  }

  /**
   * @description Mock `listDirectory` returning empty list.
   * @returns Empty array.
   */
  public async listDirectory(): Promise<unknown | null> {
    return [];
  }

  /**
   * @description Mock `getWorkItem` returning `null` when missing.
   * @returns `null` by default.
   */
  public async getWorkItem(): Promise<unknown | null> {
    return null;
  }

  /**
   * @description Mock `getWorkItemsBatch` returning empty list.
   * @returns Empty array.
   */
  public async getWorkItemsBatch(): Promise<unknown | null> {
    return [];
  }

  /**
   * @description Mock `executeWiql` returning empty work item matches.
   * @returns Empty object.
   */
  public async executeWiql(): Promise<unknown | null> {
    return { workItems: [] };
  }

  /**
   * @description Mock `listProjects` returning sample projects.
   * @returns Sample project array.
   */
  public async listProjects(): Promise<unknown | null> {
    return [{ id: "proj-1", name: "ExampleProject" }];
  }

  /**
   * @description Mock `listProjectTeams` returning empty list.
   * @returns Empty array.
   */
  public async listProjectTeams(): Promise<unknown | null> {
    return [];
  }

  /**
   * @description Mock `listBuilds` returning empty list.
   * @returns Empty array.
   */
  public async listBuilds(): Promise<unknown | null> {
    return [];
  }

  /**
   * @description Mock `getBuildLog` returning `null`.
   * @returns `null` by default.
   */
  public async getBuildLog(): Promise<string | null> {
    return null;
  }

  /**
   * @description Records `createPullRequestThread` mutation or throws injected error.
   * @param project Project name.
   * @param repositoryId Repository identifier.
   * @param pullRequestId Pull request ID.
   * @param commentContent Comment body.
   * @returns Synthetic created thread payload.
   * @throws Error when `mutationErrorMessage` is set.
   */
  public async createPullRequestThread(project: string, repositoryId: string, pullRequestId: number, commentContent: string): Promise<unknown | null> {
    if (this.mutationErrorMessage) {
      throw new Error(this.mutationErrorMessage);
    }
    this.executedMutations.push({
      operation: "createPullRequestThread",
      payload: { project, repositoryId, pullRequestId, commentContent },
    });
    return { id: 801, status: "active" };
  }

  /**
   * @description Records `replyPullRequestThread` mutation.
   * @param project Project name.
   * @param repositoryId Repository identifier.
   * @param pullRequestId Pull request ID.
   * @param threadId Thread ID.
   * @param commentContent Reply body.
   * @returns Synthetic comment payload.
   */
  public async replyPullRequestThread(project: string, repositoryId: string, pullRequestId: number, threadId: number, commentContent: string): Promise<unknown | null> {
    this.executedMutations.push({
      operation: "replyPullRequestThread",
      payload: { project, repositoryId, pullRequestId, threadId, commentContent },
    });
    return { id: 802 };
  }

  /**
   * @description Records `updatePullRequestComment` mutation.
   * @param project Project name.
   * @param repositoryId Repository identifier.
   * @param pullRequestId Pull request ID.
   * @param threadId Thread ID.
   * @param commentId Comment ID.
   * @param commentContent Updated comment body.
   * @returns Synthetic comment payload.
   */
  public async updatePullRequestComment(project: string, repositoryId: string, pullRequestId: number, threadId: number, commentId: number, commentContent: string): Promise<unknown | null> {
    this.executedMutations.push({
      operation: "updatePullRequestComment",
      payload: { project, repositoryId, pullRequestId, threadId, commentId, commentContent },
    });
    return { id: commentId };
  }

  /**
   * @description Records `updatePullRequestThreadStatus` mutation.
   * @param project Project name.
   * @param repositoryId Repository identifier.
   * @param pullRequestId Pull request ID.
   * @param threadId Thread ID.
   * @param status Target thread status.
   * @returns Synthetic thread payload.
   */
  public async updatePullRequestThreadStatus(project: string, repositoryId: string, pullRequestId: number, threadId: number, status: string | number): Promise<unknown | null> {
    this.executedMutations.push({
      operation: "updatePullRequestThreadStatus",
      payload: { project, repositoryId, pullRequestId, threadId, status },
    });
    return { id: threadId, status };
  }

  /**
   * @description Records `createWorkItem` mutation or throws injected error.
   * @param project Project name.
   * @param workItemType Work item type.
   * @param fields Work item fields.
   * @param parentWorkItemId Optional parent ID.
   * @returns Synthetic created work item payload.
   * @throws Error when `mutationErrorMessage` is set.
   */
  public async createWorkItem(project: string, workItemType: string, fields: Record<string, unknown>, parentWorkItemId?: number): Promise<unknown> {
    if (this.mutationErrorMessage) {
      throw new Error(this.mutationErrorMessage);
    }
    this.executedMutations.push({
      operation: "createWorkItem",
      payload: { project, workItemType, fields, parentWorkItemId },
    });
    return { id: 99123, fields };
  }

  /**
   * @description Records `updateWorkItem` mutation.
   * @param workItemId Work item ID.
   * @param fields Updated fields.
   * @param project Optional project name.
   * @returns Synthetic updated work item payload.
   */
  public async updateWorkItem(workItemId: number, fields: Record<string, unknown>, project?: string): Promise<unknown> {
    this.executedMutations.push({
      operation: "updateWorkItem",
      payload: { workItemId, fields, project },
    });
    return { id: workItemId, fields };
  }

  /**
   * @description Records `addWorkItemComment` mutation.
   * @param project Project name.
   * @param workItemId Work item ID.
   * @param commentText Comment text.
   * @returns Synthetic created comment payload.
   */
  public async addWorkItemComment(project: string, workItemId: number, commentText: string): Promise<unknown> {
    this.executedMutations.push({
      operation: "addWorkItemComment",
      payload: { project, workItemId, commentText },
    });
    return { id: 555, text: commentText };
  }

  /**
   * @description Records `createPullRequest` mutation.
   * @param project Project name.
   * @param repositoryId Repository identifier.
   * @param sourceRefName Source branch ref.
   * @param targetRefName Target branch ref.
   * @param title PR title.
   * @param description PR description.
   * @returns Synthetic pull request payload.
   */
  public async createPullRequest(project: string, repositoryId: string, sourceRefName: string, targetRefName: string, title: string, description: string): Promise<unknown> {
    this.executedMutations.push({
      operation: "createPullRequest",
      payload: { project, repositoryId, sourceRefName, targetRefName, title, description },
    });
    return { pullRequestId: 4040, title };
  }

  /**
   * @description Records `updatePullRequest` mutation.
   * @param project Project name.
   * @param repositoryId Repository identifier.
   * @param pullRequestId Pull request ID.
   * @param status Optional PR status.
   * @param title Optional PR title.
   * @param description Optional PR description.
   * @returns Synthetic updated pull request payload.
   */
  public async updatePullRequest(project: string, repositoryId: string, pullRequestId: number, status?: string, title?: string, description?: string): Promise<unknown> {
    this.executedMutations.push({
      operation: "updatePullRequest",
      payload: { project, repositoryId, pullRequestId, status, title, description },
    });
    return { pullRequestId, status, title };
  }
}

/**
 * @description Creates a valid `ActionRecord` fixture for persistence and HITL lifecycle tests.
 * @param overrides Optional partial field overrides.
 * @returns Populated `ActionRecord` instance.
 */
function buildActionRecordFixture(overrides: Partial<ActionRecord> = {}): ActionRecord {
  const now = Date.now();
  return {
    id: "act_0123456789abcdef",
    owner_user_id: "authorized-operator",
    tool_name: "wit_work_item_write",
    action_type: "create",
    target_id: "Project ExampleProject",
    preview_summary: "Create Task <script>alert(1)</script>",
    request_params: JSON.stringify({
      action: "create",
      project: "ExampleProject",
      title: "Test Task",
    }),
    status: "Hold",
    ado_response: null,
    telegram_message_id: null,
    created_at: now,
    expires_at: now + HitlOrchestratorService.ACTION_EXPIRATION_DURATION_MS,
    ...overrides,
  };
}

describe("HITL Orchestration, D1 Persistence Ownership, Constant-Time Crypto & Telegram Webhook Security", () => {
  beforeAll(async () => {
    AuthServerEntrypointClass = await loadAuthServerEntrypoint();
    mcpServerWorker = await loadMcpServerWorker();
  });

  describe("D1ActionRepository Mandatory D1, Migration & Ownership Enforcement", () => {
    it("throws explicit error when DB binding is missing, falsy, or lacks prepare() (zero RAM fallback)", () => {
      expect(() => new D1ActionRepository(undefined as unknown as D1Database)).toThrow("D1ActionRepository requires a valid Cloudflare D1Database binding ('DB').");
      expect(() => new D1ActionRepository(null as unknown as D1Database)).toThrow("D1ActionRepository requires a valid Cloudflare D1Database binding ('DB').");
      expect(() => new D1ActionRepository({} as unknown as D1Database)).toThrow("D1ActionRepository requires a valid Cloudflare D1Database binding ('DB').");
    });

    it("requires non-empty owner_user_id when saving actions", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);

      await expect(repository.saveAction(buildActionRecordFixture({ owner_user_id: "" }))).rejects.toThrow("ActionRecord.owner_user_id is required.");
      await expect(repository.saveAction(buildActionRecordFixture({ owner_user_id: "   " }))).rejects.toThrow("ActionRecord.owner_user_id is required.");
    });

    it("persists owner_user_id and filters queries by ownerUserId when provided", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const record = buildActionRecordFixture({
        id: "act_aaaa1111bbbb2222",
        owner_user_id: "operator-alice",
      });

      await repository.saveAction(record);

      const ownerMatch = await repository.getActionById("act_aaaa1111bbbb2222", "operator-alice");
      expect(ownerMatch).not.toBeNull();
      expect(ownerMatch?.owner_user_id).toBe("operator-alice");

      const crossUserLookup = await repository.getActionById("act_aaaa1111bbbb2222", "operator-bob");
      expect(crossUserLookup).toBeNull();

      const unfilteredLookup = await repository.getActionById("act_aaaa1111bbbb2222");
      expect(unfilteredLookup?.owner_user_id).toBe("operator-alice");
    });

    it("safely migrates legacy D1 tables lacking owner_user_id and ignores duplicate column errors", async () => {
      // Case A: Legacy DB missing owner_user_id during ensureActionsTable
      const legacyDatabase = new MockD1Database({ simulateLegacyMissingOwnerColumn: true });
      const legacyRepository = new D1ActionRepository(legacyDatabase);
      const record = buildActionRecordFixture({ id: "act_legacy1234567890" });

      await legacyRepository.saveAction(record);
      expect(legacyDatabase.isOwnerUserIdColumnPresent()).toBe(true);
      expect(legacyDatabase.executedSqlStatements.some((sql) => sql.includes("ALTER TABLE actions ADD COLUMN owner_user_id"))).toBe(true);

      // Case B: Modern DB already has owner_user_id -> ALTER TABLE throws duplicate column and is safely ignored
      const modernDatabase = new MockD1Database({ simulateLegacyMissingOwnerColumn: false });
      const modernRepository = new D1ActionRepository(modernDatabase);
      await modernRepository.saveAction(buildActionRecordFixture({ id: "act_modern1234567890" }));
      expect((await modernRepository.getActionById("act_modern1234567890"))?.id).toBe("act_modern1234567890");

      // Case C: Already-cached DB handle encounters missing owner_user_id column on saveAction and getActionById
      modernDatabase.setOwnerUserIdColumnPresent(false);
      await modernRepository.saveAction(buildActionRecordFixture({ id: "act_recover_save_01" }));
      expect(modernDatabase.isOwnerUserIdColumnPresent()).toBe(true);

      modernDatabase.setOwnerUserIdColumnPresent(false);
      const recovered = await modernRepository.getActionById("act_recover_save_01");
      expect(modernDatabase.isOwnerUserIdColumnPresent()).toBe(true);
      expect(recovered?.id).toBe("act_recover_save_01");
    });

    it("auto-transitions Hold records past expires_at to Expired in D1 on read", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const expiredRecord = buildActionRecordFixture({
        id: "act_expired_00000001",
        status: "Hold",
        created_at: Date.now() - 20 * 60 * 1000,
        expires_at: Date.now() - 1000,
      });

      await repository.saveAction(expiredRecord);

      const loadedRecord = await repository.getActionById("act_expired_00000001");
      expect(loadedRecord?.status).toBe("Expired");
      expect(database.getStoredActionRecord("act_expired_00000001")?.status).toBe("Expired");
    });

    it("falls back to authorized-operator when legacy D1 row has empty owner_user_id and enforces atomic claimHoldAction", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);

      database.seedActionRecord(
        buildActionRecordFixture({
          id: "act_empty_owner_001",
          owner_user_id: "",
          status: "Hold",
        }),
      );

      const loadedRecord = await repository.getActionById("act_empty_owner_001");
      expect(loadedRecord?.owner_user_id).toBe("authorized-operator");

      expect(await repository.claimHoldAction("act_empty_owner_001", "Executing")).toBe(true);
      expect(await repository.claimHoldAction("act_empty_owner_001", "Executing")).toBe(false);
      expect(database.getStoredActionRecord("act_empty_owner_001")?.status).toBe("Executing");
    });
  });

  describe("HitlOrchestratorService, ToolDispatcherService & Constant-Time Secret Verification", () => {
    it("verifySecretConstantTime validates exact secrets and rejects wrong or mismatched-length secrets", async () => {
      expect(await verifySecretConstantTime("secret-value-123", "secret-value-123")).toBe(true);
      expect(await verifySecretConstantTime("secret-value-124", "secret-value-123")).toBe(false);
      expect(await verifySecretConstantTime("short", "secret-value-123")).toBe(false);
      expect(await verifySecretConstantTime("", "secret-value-123")).toBe(false);
      expect(await verifySecretConstantTime("", "")).toBe(false);
    });

    it("stages Hold action with act_<16-hex>, 15-minute TTL, owner_user_id, and Telegram message ID", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const telegramNotifier = new RecordingTelegramNotifier();
      const azureDevOpsClient = new RecordingAzureDevOpsClient();
      const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, azureDevOpsClient);

      const beforeStage = Date.now();
      const toolResult = await orchestrator.stageWriteAction(
        "wit_work_item_write",
        "create",
        "Project ExampleProject",
        "Create Task",
        { action: "create", project: "ExampleProject", title: "Task" },
        "operator-alpha",
      );
      const afterStage = Date.now();

      expect(Boolean(toolResult.isError)).toBe(false);
      expect(telegramNotifier.sentApprovalRequests).toHaveLength(1);
      const stagedRecord = telegramNotifier.sentApprovalRequests[0];
      expect(stagedRecord.id).toMatch(/^act_[0-9a-f]{16}$/);
      expect(stagedRecord.owner_user_id).toBe("operator-alpha");
      expect(stagedRecord.status).toBe("Hold");

      const expirationDurationMilliseconds = stagedRecord.expires_at - stagedRecord.created_at;
      expect(expirationDurationMilliseconds).toBeGreaterThanOrEqual(HitlOrchestratorService.ACTION_EXPIRATION_DURATION_MS - (afterStage - beforeStage));
      expect(expirationDurationMilliseconds).toBeLessThanOrEqual(HitlOrchestratorService.ACTION_EXPIRATION_DURATION_MS + (afterStage - beforeStage));

      const persistedRecord = database.getStoredActionRecord(stagedRecord.id);
      expect(persistedRecord?.telegram_message_id).toBe(5001);
      expect(persistedRecord?.owner_user_id).toBe("operator-alpha");
    });

    it("getActionStatus returns isError: true for empty token, not-found, ownership mismatch, Rejected, Expired, and unknown status; non-error for Hold/Approved", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const telegramNotifier = new RecordingTelegramNotifier();
      const azureDevOpsClient = new RecordingAzureDevOpsClient();
      const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, azureDevOpsClient);

      // Empty token -> isError: true
      const emptyResult = await orchestrator.getActionStatus("", "operator-alpha");
      expect(emptyResult.isError).toBe(true);
      expect(emptyResult.content[0].text).toContain("tracingToken is required");

      // Not found -> isError: true
      const notFoundResult = await orchestrator.getActionStatus("act_missing00000000", "operator-alpha");
      expect(notFoundResult.isError).toBe(true);

      // Ownership mismatch -> isError: true
      await repository.saveAction(buildActionRecordFixture({ id: "act_owned_alpha_001", owner_user_id: "operator-alpha", status: "Hold" }));
      const crossOwnerResult = await orchestrator.getActionStatus("act_owned_alpha_001", "operator-beta");
      expect(crossOwnerResult.isError).toBe(true);
      expect(crossOwnerResult.content[0].text).toContain("Access denied");

      // Hold -> isError omitted/false
      const holdResult = await orchestrator.getActionStatus("act_owned_alpha_001", "operator-alpha");
      expect(Boolean(holdResult.isError)).toBe(false);
      expect(holdResult.content[0].text).toContain('"status": "Hold"');

      // Approved -> isError omitted/false + parsed result
      await repository.saveAction(
        buildActionRecordFixture({
          id: "act_approved_000001",
          owner_user_id: "operator-alpha",
          status: "Approved",
          ado_response: JSON.stringify({ id: 42 }),
        }),
      );
      const approvedResult = await orchestrator.getActionStatus("act_approved_000001", "operator-alpha");
      expect(Boolean(approvedResult.isError)).toBe(false);
      expect(approvedResult.content[0].text).toContain('"status": "Approved"');
      expect(approvedResult.content[0].text).toContain('"id": 42');

      // Rejected -> isError: true
      await repository.saveAction(buildActionRecordFixture({ id: "act_rejected_000001", owner_user_id: "operator-alpha", status: "Rejected" }));
      const rejectedResult = await orchestrator.getActionStatus("act_rejected_000001", "operator-alpha");
      expect(rejectedResult.isError).toBe(true);
      expect(rejectedResult.content[0].text).toContain('"status": "Rejected"');

      // Expired -> isError: true
      await repository.saveAction(
        buildActionRecordFixture({
          id: "act_expired_0000002",
          owner_user_id: "operator-alpha",
          status: "Hold",
          expires_at: Date.now() - 500,
        }),
      );
      const expiredResult = await orchestrator.getActionStatus("act_expired_0000002", "operator-alpha");
      expect(expiredResult.isError).toBe(true);
      expect(expiredResult.content[0].text).toContain('"status": "Expired"');

      // Unknown status -> isError: true
      database.seedActionRecord(
        buildActionRecordFixture({
          id: "act_unknown_0000001",
          owner_user_id: "operator-alpha",
          status: "CorruptedStatus" as unknown as ActionRecord["status"],
        }),
      );
      const unknownResult = await orchestrator.getActionStatus("act_unknown_0000001", "operator-alpha");
      expect(unknownResult.isError).toBe(true);
      expect(unknownResult.content[0].text).toContain("Unknown status");
    });

    it("approveAction executes Azure DevOps mutation, HTML-escapes Telegram updates, and handles ADO failures safely", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const telegramNotifier = new RecordingTelegramNotifier();
      const azureDevOpsClient = new RecordingAzureDevOpsClient();
      const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, azureDevOpsClient);

      await repository.saveAction(
        buildActionRecordFixture({
          id: "act_approve_escape1",
          target_id: 'Project <ExampleProject> & "Ops"',
          telegram_message_id: 7100,
        }),
      );

      const successExecution = await orchestrator.approveAction("act_approve_escape1");
      expect(successExecution.success).toBe(true);
      expect(azureDevOpsClient.executedMutations).toHaveLength(1);
      expect(azureDevOpsClient.executedMutations[0].operation).toBe("createWorkItem");
      expect(database.getStoredActionRecord("act_approve_escape1")?.status).toBe("Approved");
      expect(telegramNotifier.updatedApprovalMessages[0].updatedText).toContain("Project &lt;ExampleProject&gt; &amp; &quot;Ops&quot;");

      // ADO mutation error still transitions record to Approved with serialized error and HTML-escaped Telegram message
      azureDevOpsClient.mutationErrorMessage = 'ADO failure <500> & "quota"';
      await repository.saveAction(
        buildActionRecordFixture({
          id: "act_approve_fail_01",
          telegram_message_id: 7101,
        }),
      );
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const failedExecution = await orchestrator.approveAction("act_approve_fail_01");
      consoleErrorSpy.mockRestore();

      expect(failedExecution.success).toBe(false);
      expect(database.getStoredActionRecord("act_approve_fail_01")?.status).toBe("Approved");
      expect(database.getStoredActionRecord("act_approve_fail_01")?.ado_response).toContain("ADO failure");
      expect(telegramNotifier.updatedApprovalMessages[1].updatedText).toContain("ADO failure &lt;500&gt; &amp; &quot;quota&quot;");
    });

    it("rejectAction transitions to Rejected without invoking Azure DevOps and returns isError: true on ToolDispatcherService validation failures", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const telegramNotifier = new RecordingTelegramNotifier();
      const azureDevOpsClient = new RecordingAzureDevOpsClient();
      const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, azureDevOpsClient);
      const dispatcher = new ToolDispatcherService(azureDevOpsClient, orchestrator);

      await repository.saveAction(
        buildActionRecordFixture({
          id: "act_reject_only_01",
          target_id: "PR <123>",
          telegram_message_id: 7200,
        }),
      );

      const rejectOutcome = await orchestrator.rejectAction("act_reject_only_01");
      expect(rejectOutcome.success).toBe(true);
      expect(azureDevOpsClient.executedMutations).toHaveLength(0);
      expect(database.getStoredActionRecord("act_reject_only_01")?.status).toBe("Rejected");
      expect(telegramNotifier.updatedApprovalMessages[0].updatedText).toContain("PR &lt;123&gt;");

      // ToolDispatcherService validation & unknown tool paths return isError: true
      const missingParameterResult = await dispatcher.executeTool("repo_file", { action: "get_content" }, "operator-alpha");
      expect(missingParameterResult.isError).toBe(true);

      const unknownToolResult = await dispatcher.executeTool("non_existent_tool", {}, "operator-alpha");
      expect(unknownToolResult.isError).toBe(true);
    });

    it("prevents non-Hold transitions, concurrent double-approve races, and masks zero ADO failures in getActionStatus", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const telegramNotifier = new RecordingTelegramNotifier();
      const azureDevOpsClient = new RecordingAzureDevOpsClient();
      const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, azureDevOpsClient);

      // Missing actionId
      expect(await orchestrator.approveAction("act_missing_0001")).toEqual({ success: false, error: "Action record not found" });
      expect(await orchestrator.rejectAction("act_missing_0001")).toEqual({ success: false, error: "Action record not found" });

      // Non-Hold records (Rejected, Approved, Executing, Expired) cannot be approved or rejected
      await repository.saveAction(buildActionRecordFixture({ id: "act_state_rejected", status: "Rejected" }));
      expect((await orchestrator.approveAction("act_state_rejected")).success).toBe(false);
      expect((await orchestrator.rejectAction("act_state_rejected")).success).toBe(false);
      expect(database.getStoredActionRecord("act_state_rejected")?.status).toBe("Rejected");

      await repository.saveAction(buildActionRecordFixture({ id: "act_state_approved", status: "Approved" }));
      expect((await orchestrator.approveAction("act_state_approved")).success).toBe(false);
      expect((await orchestrator.rejectAction("act_state_approved")).success).toBe(false);

      await repository.saveAction(buildActionRecordFixture({ id: "act_state_executing", status: "Executing" }));
      expect((await orchestrator.approveAction("act_state_executing")).success).toBe(false);
      const executingStatusResult = await orchestrator.getActionStatus("act_state_executing", "authorized-operator");
      expect(Boolean(executingStatusResult.isError)).toBe(false);
      expect(executingStatusResult.content[0].text).toContain('"status": "Executing"');

      await repository.saveAction(
        buildActionRecordFixture({
          id: "act_state_expired",
          status: "Hold",
          expires_at: Date.now() - 1000,
        }),
      );
      expect((await orchestrator.approveAction("act_state_expired")).success).toBe(false);
      expect(database.getStoredActionRecord("act_state_expired")?.status).toBe("Expired");
      expect(azureDevOpsClient.executedMutations).toHaveLength(0);

      // Concurrent double-approve race executes Azure DevOps mutation strictly once
      await repository.saveAction(buildActionRecordFixture({ id: "act_race_0001", telegram_message_id: 7301 }));
      const [firstOutcome, secondOutcome] = await Promise.all([orchestrator.approveAction("act_race_0001"), orchestrator.approveAction("act_race_0001")]);
      expect([firstOutcome.success, secondOutcome.success].filter(Boolean)).toHaveLength(1);
      expect(azureDevOpsClient.executedMutations).toHaveLength(1);

      // Failed ADO execution sets isError: true in getActionStatus
      azureDevOpsClient.mutationErrorMessage = "ADO 400 Bad Request";
      await repository.saveAction(buildActionRecordFixture({ id: "act_failed_ado_status", owner_user_id: "operator-alpha" }));
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const failedApprove = await orchestrator.approveAction("act_failed_ado_status");
      consoleErrorSpy.mockRestore();
      expect(failedApprove.success).toBe(false);

      const failedPollResult = await orchestrator.getActionStatus("act_failed_ado_status", "operator-alpha");
      expect(failedPollResult.isError).toBe(true);
      expect(failedPollResult.content[0].text).toContain('"status": "Approved"');
      expect(failedPollResult.content[0].text).toContain("ADO 400 Bad Request");
    });

    it("executes all HitlOrchestratorService.executeApprovedAction branches and validates ToolDispatcherService inputs", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const telegramNotifier = new RecordingTelegramNotifier();
      const azureDevOpsClient = new RecordingAzureDevOpsClient();
      const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, azureDevOpsClient);
      const dispatcher = new ToolDispatcherService(azureDevOpsClient, orchestrator);

      // Reject wit_work_item_write update with zero updatable fields BEFORE staging Hold
      const emptyUpdateResult = await dispatcher.executeTool("wit_work_item_write", { action: "update", project: "ExampleProject", id: 1001 }, "operator-alpha");
      expect(emptyUpdateResult.isError).toBe(true);
      expect(telegramNotifier.sentApprovalRequests).toHaveLength(0);

      // Reject empty/whitespace project or repositoryId before staging
      expect((await dispatcher.executeTool("wit_work_item_write", { action: "create", project: "   ", title: "X" }, "operator-alpha")).isError).toBe(true);
      expect(
        (
          await dispatcher.executeTool(
            "repo_pull_request_write",
            { action: "create", project: "ExampleProject", repositoryId: "  ", sourceRefName: "a", targetRefName: "b", title: "t" },
            "operator-alpha",
          )
        ).isError,
      ).toBe(true);
      expect((await dispatcher.executeTool("wit_work_item_comment_write", { project: "  ", id: 1, text: "hi" }, "operator-alpha")).isError).toBe(true);
      expect((await dispatcher.executeTool("repo_file", { action: "get_content", project: "  ", repositoryId: "repo-1" }, "operator-alpha")).isError).toBe(true);

      // repo_pull_request_thread_write auto-resolution failure returns isError: true
      const originalGetPullRequest = azureDevOpsClient.getPullRequest.bind(azureDevOpsClient);
      azureDevOpsClient.getPullRequest = async () => null;
      const autoResolveFailResult = await dispatcher.executeTool("repo_pull_request_thread_write", { action: "create", pullRequestId: 999, commentContent: "Missing PR" }, "operator-alpha");
      expect(autoResolveFailResult.isError).toBe(true);
      azureDevOpsClient.getPullRequest = originalGetPullRequest;

      // Exercise executeApprovedAction branches across all write tools and sub-actions
      const actionFixtures: ActionRecord[] = [
        buildActionRecordFixture({
          id: "act_exec_wit_upd",
          tool_name: "wit_work_item_write",
          action_type: "update",
          request_params: JSON.stringify({ id: 501, project: "ExampleProject", state: "Active", remainingWork: 0 }),
        }),
        buildActionRecordFixture({
          id: "act_exec_wit_cmt",
          tool_name: "wit_work_item_comment_write",
          action_type: "create_comment",
          request_params: JSON.stringify({ project: "ExampleProject", id: 501, text: "Comment text" }),
        }),
        buildActionRecordFixture({
          id: "act_exec_pr_crt",
          tool_name: "repo_pull_request_write",
          action_type: "create",
          request_params: JSON.stringify({ project: "ExampleProject", repositoryId: "repo-1", sourceRefName: "feat/a", targetRefName: "main", title: "PR", description: "Desc" }),
        }),
        buildActionRecordFixture({
          id: "act_exec_pr_upd",
          tool_name: "repo_pull_request_write",
          action_type: "update",
          request_params: JSON.stringify({ project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 12, status: "completed", title: "PR2" }),
        }),
        buildActionRecordFixture({
          id: "act_exec_thr_crt",
          tool_name: "repo_pull_request_thread_write",
          action_type: "create",
          request_params: JSON.stringify({ action: "create", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 12, commentContent: "Thread root" }),
        }),
        buildActionRecordFixture({
          id: "act_exec_thr_rpl",
          tool_name: "repo_pull_request_thread_write",
          action_type: "reply",
          request_params: JSON.stringify({ action: "reply", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 12, threadId: 7, commentContent: "Reply" }),
        }),
        buildActionRecordFixture({
          id: "act_exec_thr_upd",
          tool_name: "repo_pull_request_thread_write",
          action_type: "update",
          request_params: JSON.stringify({ action: "update", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 12, threadId: 7, commentId: 2, commentContent: "Edited" }),
        }),
        buildActionRecordFixture({
          id: "act_exec_thr_sts",
          tool_name: "repo_pull_request_thread_write",
          action_type: "update_status",
          request_params: JSON.stringify({ action: "update_status", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 12, threadId: 7, status: "fixed" }),
        }),
      ];

      for (const fixture of actionFixtures) {
        await orchestrator.executeApprovedAction(fixture);
      }

      expect(azureDevOpsClient.executedMutations.map((entry) => entry.operation)).toEqual([
        "updateWorkItem",
        "addWorkItemComment",
        "createPullRequest",
        "updatePullRequest",
        "createPullRequestThread",
        "replyPullRequestThread",
        "updatePullRequestComment",
        "updatePullRequestThreadStatus",
      ]);

      await expect(orchestrator.executeApprovedAction(buildActionRecordFixture({ tool_name: "wit_work_item_write", action_type: "delete" }))).rejects.toThrow("Unsupported action_type");
      await expect(orchestrator.executeApprovedAction(buildActionRecordFixture({ tool_name: "repo_pull_request_write", action_type: "delete" }))).rejects.toThrow("Unsupported action_type");
      await expect(
        orchestrator.executeApprovedAction(buildActionRecordFixture({ tool_name: "repo_pull_request_thread_write", request_params: JSON.stringify({ action: "invalid" }) })),
      ).rejects.toThrow("Unsupported action in thread_write");
      await expect(orchestrator.executeApprovedAction(buildActionRecordFixture({ tool_name: "unknown_tool" }))).rejects.toThrow("Unknown tool");
    });
  });

  describe("TelegramWebhookController Security & Idempotency", () => {
    it("enforces constant-time X-Telegram-Bot-Api-Secret-Token, invalid JSON 400, TELEGRAM_CHAT_ID and missing callback_query.from 403", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const telegramNotifier = new RecordingTelegramNotifier();
      const azureDevOpsClient = new RecordingAzureDevOpsClient();
      const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, azureDevOpsClient);
      const controller = new TelegramWebhookController(orchestrator, repository, telegramNotifier, verifySecretConstantTime);

      const environment: McpWorkerEnvironment = {
        AUTH_SERVER: { validateToken: async () => null },
        OAUTH_ISSUER: "http://localhost:8788",
        MCP_RESOURCE_URL: "http://localhost:8787/mcp",
        DB: database,
        AZURE_DEVOPS_ORG: "example-org",
        PERSONAL_ACCESS_TOKEN: "pat",
        TELEGRAM_CHAT_ID: "987654321",
        TELEGRAM_WEBHOOK_SECRET: "expected-webhook-secret-token",
      };

      // Missing secret header -> 401
      const missingSecretResponse = await controller.handleWebhook(
        new Request("http://localhost:8787/telegram/webhook", {
          method: "POST",
          body: JSON.stringify({}),
        }),
        environment,
      );
      expect(missingSecretResponse.status).toBe(401);

      // Wrong secret header (both same length and different length) -> 401
      for (const candidateSecret of ["wrong-webhook-secret-token1", "short"]) {
        const wrongSecretResponse = await controller.handleWebhook(
          new Request("http://localhost:8787/telegram/webhook", {
            method: "POST",
            headers: { "X-Telegram-Bot-Api-Secret-Token": candidateSecret },
            body: JSON.stringify({}),
          }),
          environment,
        );
        expect(wrongSecretResponse.status).toBe(401);
      }

      // Invalid JSON -> 400
      const invalidJsonResponse = await controller.handleWebhook(
        new Request("http://localhost:8787/telegram/webhook", {
          method: "POST",
          headers: { "X-Telegram-Bot-Api-Secret-Token": "expected-webhook-secret-token" },
          body: "{not-json",
        }),
        environment,
      );
      expect(invalidJsonResponse.status).toBe(400);

      // Missing callback_query.from -> 403 + answerCallbackQuery
      const missingFromResponse = await controller.handleWebhook(
        new Request("http://localhost:8787/telegram/webhook", {
          method: "POST",
          headers: { "X-Telegram-Bot-Api-Secret-Token": "expected-webhook-secret-token" },
          body: JSON.stringify({
            callback_query: {
              id: "cb-no-from",
              data: "approve:act_123",
            },
          }),
        }),
        environment,
      );
      expect(missingFromResponse.status).toBe(403);
      expect(telegramNotifier.answeredCallbackQueries.at(-1)?.callbackQueryId).toBe("cb-no-from");

      // Mismatched callback_query.from.id -> 403 + answerCallbackQuery
      const wrongSenderResponse = await controller.handleWebhook(
        new Request("http://localhost:8787/telegram/webhook", {
          method: "POST",
          headers: { "X-Telegram-Bot-Api-Secret-Token": "expected-webhook-secret-token" },
          body: JSON.stringify({
            callback_query: {
              id: "cb-wrong-user",
              from: { id: 111111111 },
              data: "approve:act_123",
            },
          }),
        }),
        environment,
      );
      expect(wrongSenderResponse.status).toBe(403);
      expect(telegramNotifier.answeredCallbackQueries.at(-1)?.callbackQueryId).toBe("cb-wrong-user");
    });

    it("processes approve:<id>, reject:<id>, missing/unknown IDs, and already-processed idempotency cleanly", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const telegramNotifier = new RecordingTelegramNotifier();
      const azureDevOpsClient = new RecordingAzureDevOpsClient();
      const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, azureDevOpsClient);
      const controller = new TelegramWebhookController(orchestrator, repository, telegramNotifier, verifySecretConstantTime);

      const environment: McpWorkerEnvironment = {
        AUTH_SERVER: { validateToken: async () => null },
        OAUTH_ISSUER: "http://localhost:8788",
        MCP_RESOURCE_URL: "http://localhost:8787/mcp",
        DB: database,
        AZURE_DEVOPS_ORG: "example-org",
        PERSONAL_ACCESS_TOKEN: "pat",
        TELEGRAM_CHAT_ID: "987654321",
        TELEGRAM_WEBHOOK_SECRET: "expected-webhook-secret-token",
      };

      const sendAuthorizedWebhook = (callbackData: string, callbackQueryId: string): Promise<Response> =>
        controller.handleWebhook(
          new Request("http://localhost:8787/telegram/webhook", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Telegram-Bot-Api-Secret-Token": "expected-webhook-secret-token",
            },
            body: JSON.stringify({
              callback_query: {
                id: callbackQueryId,
                from: { id: 987654321 },
                data: callbackData,
                message: { message_id: 8801 },
              },
            }),
          }),
          environment,
        );

      // Missing actionId ("approve:") -> 200 ok
      expect((await sendAuthorizedWebhook("approve:", "cb-empty-id")).status).toBe(200);
      // Unknown actionId -> 200 ok
      expect((await sendAuthorizedWebhook("approve:act_does_not_exist", "cb-missing-id")).status).toBe(200);

      // Valid approve:<id> -> executes ADO once
      await repository.saveAction(buildActionRecordFixture({ id: "act_webhook_approve" }));
      const approveResponse = await sendAuthorizedWebhook("approve:act_webhook_approve", "cb-approve-1");
      expect(approveResponse.status).toBe(200);
      expect(database.getStoredActionRecord("act_webhook_approve")?.status).toBe("Approved");
      expect(azureDevOpsClient.executedMutations).toHaveLength(1);

      // Re-tapping approve on already-processed action does NOT re-execute ADO
      const duplicateApproveResponse = await sendAuthorizedWebhook("approve:act_webhook_approve", "cb-approve-2");
      expect(duplicateApproveResponse.status).toBe(200);
      expect(azureDevOpsClient.executedMutations).toHaveLength(1);
      expect(telegramNotifier.answeredCallbackQueries.at(-1)?.notificationText).toContain("Approved");

      // Valid reject:<id> -> marks Rejected without ADO execution
      await repository.saveAction(buildActionRecordFixture({ id: "act_webhook_reject" }));
      const rejectResponse = await sendAuthorizedWebhook("reject:act_webhook_reject", "cb-reject-1");
      expect(rejectResponse.status).toBe(200);
      expect(database.getStoredActionRecord("act_webhook_reject")?.status).toBe("Rejected");
      expect(azureDevOpsClient.executedMutations).toHaveLength(1);
    });

    it("fails closed when TELEGRAM_WEBHOOK_SECRET is unset/empty, trims TELEGRAM_CHAT_ID, answers unknown commands, and handles expired Hold/non-callback updates", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const telegramNotifier = new RecordingTelegramNotifier();
      const azureDevOpsClient = new RecordingAzureDevOpsClient();
      const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, azureDevOpsClient);
      const controller = new TelegramWebhookController(orchestrator, repository, telegramNotifier, verifySecretConstantTime);

      // 1. Unset or empty TELEGRAM_WEBHOOK_SECRET fails closed with 503 without touching D1 or ADO
      for (const emptySecret of [undefined, "", "   "]) {
        const unconfiguredEnvironment: McpWorkerEnvironment = {
          AUTH_SERVER: { validateToken: async () => null },
          OAUTH_ISSUER: "http://localhost:8788",
          MCP_RESOURCE_URL: "http://localhost:8787/mcp",
          DB: database,
          AZURE_DEVOPS_ORG: "example-org",
          PERSONAL_ACCESS_TOKEN: "pat",
          TELEGRAM_CHAT_ID: "987654321",
          TELEGRAM_WEBHOOK_SECRET: emptySecret,
        };
        const unconfiguredResponse = await controller.handleWebhook(
          new Request("http://localhost:8787/telegram/webhook", {
            method: "POST",
            body: JSON.stringify({ callback_query: { id: "cb-unconf", from: { id: 987654321 }, data: "approve:act_1" } }),
          }),
          unconfiguredEnvironment,
        );
        expect(unconfiguredResponse.status).toBe(503);
      }

      const trimmedChatEnvironment: McpWorkerEnvironment = {
        AUTH_SERVER: { validateToken: async () => null },
        OAUTH_ISSUER: "http://localhost:8788",
        MCP_RESOURCE_URL: "http://localhost:8787/mcp",
        DB: database,
        AZURE_DEVOPS_ORG: "example-org",
        PERSONAL_ACCESS_TOKEN: "pat",
        TELEGRAM_CHAT_ID: "  987654321  ",
        TELEGRAM_WEBHOOK_SECRET: "expected-webhook-secret-token",
      };

      // 2. Non-callback_query update -> 200 ok
      const nonCallbackResponse = await controller.handleWebhook(
        new Request("http://localhost:8787/telegram/webhook", {
          method: "POST",
          headers: { "X-Telegram-Bot-Api-Secret-Token": "expected-webhook-secret-token" },
          body: JSON.stringify({ message: { text: "hello" } }),
        }),
        trimmedChatEnvironment,
      );
      expect(nonCallbackResponse.status).toBe(200);

      // 3. Unknown callback command (noop:act_...) answers callback query and leaves Hold untouched
      await repository.saveAction(buildActionRecordFixture({ id: "act_noop_0001", status: "Hold" }));
      const answerCountBeforeUnknown = telegramNotifier.answeredCallbackQueries.length;
      const unknownCommandResponse = await controller.handleWebhook(
        new Request("http://localhost:8787/telegram/webhook", {
          method: "POST",
          headers: { "X-Telegram-Bot-Api-Secret-Token": "expected-webhook-secret-token" },
          body: JSON.stringify({
            callback_query: {
              id: "cb-noop",
              from: { id: 987654321 },
              data: "noop:act_noop_0001",
            },
          }),
        }),
        trimmedChatEnvironment,
      );
      expect(unknownCommandResponse.status).toBe(200);
      expect(telegramNotifier.answeredCallbackQueries.length).toBe(answerCountBeforeUnknown + 1);
      expect(database.getStoredActionRecord("act_noop_0001")?.status).toBe("Hold");

      // 4. Expired Hold tapped via webhook answers with Expired status and does NOT execute ADO
      await repository.saveAction(
        buildActionRecordFixture({
          id: "act_expired_webhook",
          status: "Hold",
          expires_at: Date.now() - 1000,
        }),
      );
      const expiredWebhookResponse = await controller.handleWebhook(
        new Request("http://localhost:8787/telegram/webhook", {
          method: "POST",
          headers: { "X-Telegram-Bot-Api-Secret-Token": "expected-webhook-secret-token" },
          body: JSON.stringify({
            callback_query: {
              id: "cb-expired",
              from: { id: 987654321 },
              data: "approve:act_expired_webhook",
            },
          }),
        }),
        trimmedChatEnvironment,
      );
      expect(expiredWebhookResponse.status).toBe(200);
      expect(telegramNotifier.answeredCallbackQueries.at(-1)?.notificationText).toContain("Expired");
      expect(azureDevOpsClient.executedMutations).toHaveLength(0);
    });
  });

  describe("AzureDevOpsClient, buildJsonPatch, TelegramClient & Zod Adapter Unit Guards", () => {
    it("buildJsonPatch preserves 0 values, ignores null/undefined, and normalizes /-prefixed paths", () => {
      const operations = buildJsonPatch({
        "title": "Work Item",
        "remainingWork": 0,
        "description": undefined,
        "assignedTo": null,
        "/fields/Custom.Flag": true,
        "Custom.Score": 42,
      });

      expect(operations).toEqual([
        { op: "add", path: "/fields/System.Title", value: "Work Item" },
        { op: "add", path: "/fields/Microsoft.VSTS.Scheduling.RemainingWork", value: 0 },
        { op: "add", path: "/fields/Custom.Flag", value: true },
        { op: "add", path: "/fields/Custom.Score", value: 42 },
      ]);
    });

    it("convertInputSchemaToZodObject preserves extra keys for nested objects with additionalProperties: true", () => {
      const zodObject = convertInputSchemaToZodObject({
        type: "object",
        additionalProperties: false,
        properties: {
          nested: {
            type: "object",
            additionalProperties: true,
            properties: {
              known: { type: "string" },
            },
            required: ["known"],
          },
          typedMap: {
            type: "object",
            properties: {
              count: { type: "integer" },
            },
            additionalProperties: { type: "string" },
          },
        },
        required: ["nested"],
      });

      const parsed = zodObject.parse({
        nested: { known: "alpha", extra: 123 },
        typedMap: { count: 2, tag: "beta" },
      }) as { nested: Record<string, unknown>; typedMap: Record<string, unknown> };
      expect(parsed.nested).toEqual({ known: "alpha", extra: 123 });
      expect(parsed.typedMap).toEqual({ count: 2, tag: "beta" });
      expect(() => zodObject.parse({ nested: { known: "alpha" }, typedMap: { extraInvalid: 99 } })).toThrow();
    });

    it("AzureDevOpsClient enforces auth/HTML guards, empty Content-Type / 204 safety, Basic auth formats, and correct URLs", async () => {
      const fetchController = installControlledFetchMock((requestUrl, requestOptions) => {
        if (requestUrl.includes("/trigger-302")) {
          return new Response(null, { status: 302, headers: { Location: "https://login.microsoftonline.com/auth" } });
        }
        if (requestUrl.includes("/trigger-401")) {
          return new Response("Unauthorized", { status: 401 });
        }
        if (requestUrl.includes("/trigger-203")) {
          return new Response("<html>Login</html>", { status: 203, headers: { "Content-Type": "text/html" } });
        }
        if (requestUrl.includes("/trigger-html")) {
          return new Response("<html>Unexpected HTML</html>", { status: 200, headers: { "Content-Type": "text/html" } });
        }
        if (requestUrl.includes("/items?path=%2Fno-ct")) {
          return new Response("raw-content-no-header", { status: 200 });
        }
        if (requestUrl.includes("/_apis/projects/ExampleProject/teams")) {
          return new Response(JSON.stringify({ value: [{ id: "team-1", name: "Core Team" }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (requestUrl.includes("/_apis/wit/workitems/$Task")) {
          return new Response(JSON.stringify({ id: 888, bodyEcho: requestOptions?.body }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return undefined;
      });

      try {
        // Pre-encoded `:PAT` retains base64 token directly
        const preEncodedPat = btoa(":my-secret-pat");
        const preEncodedClient = new AzureDevOpsClient("example-org", preEncodedPat);
        await preEncodedClient.listProjects();
        expect(fetchController.recordedRequests.at(-1)?.headers.authorization).toBe(`Basic ${preEncodedPat}`);

        const client = new AzureDevOpsClient("example-org", "raw-pat");
        await client.listProjects();
        expect(fetchController.recordedRequests.at(-1)?.headers.authorization).toBe(`Basic ${btoa(":raw-pat")}`);

        // 302 / 401 / 203 / HTML guards
        await expect(client.getWorkItem(1, "trigger-302")).rejects.toThrow("HTTP 302");
        await expect(client.getWorkItem(1, "trigger-401")).rejects.toThrow("HTTP 401");
        await expect(client.getWorkItem(1, "trigger-203")).rejects.toThrow("HTTP 203");
        await expect(client.getWorkItem(1, "trigger-html")).rejects.toThrow("Azure DevOps returned HTML (text/html)");

        // Empty Content-Type header does not throw HTML error
        expect(await client.getFileContent("ExampleProject", "repo-1", "/no-ct")).toBe("raw-content-no-header");

        // listProjectTeams calls `_apis/projects/<project>/teams`
        const teams = (await client.listProjectTeams("ExampleProject")) as { value: Array<{ name: string }> };
        expect(teams.value[0].name).toBe("Core Team");
        expect(fetchController.recordedRequests.at(-1)?.requestUrl).toContain("/_apis/projects/ExampleProject/teams");

        // createWorkItem with parentWorkItemId, updateWorkItem, and createPullRequestThread
        await client.createWorkItem("ExampleProject", "Task", { title: "Child Task" }, 100);
        expect(fetchController.recordedRequests.at(-1)?.bodyText).toContain("System.LinkTypes.Hierarchy-Reverse");

        await expect(client.updateWorkItem(100, {})).rejects.toThrow("No fields provided to update work item.");
        await client.updateWorkItem(100, { state: "Active" }, "ExampleProject");
        await client.createPullRequestThread("ExampleProject", "repo-1", 12, "Inline review", "/src/app.ts", 10, "active");
        expect(fetchController.recordedRequests.at(-1)?.bodyText).toContain("rightFileStart");
      } finally {
        fetchController.restore();
      }
    });

    it("throws explicit Error on HTTP 400/403 for all PR thread write methods and surfaces isError: true in HitlOrchestratorService.getActionStatus", async () => {
      for (const failureStatus of [400, 403]) {
        const failureText = failureStatus === 403 ? "TF401027: Access Denied" : "Invalid comment payload";
        const fetchController = installControlledFetchMock((requestUrl) => {
          if (requestUrl.includes("/threads")) {
            return new Response(failureText, { status: failureStatus });
          }
          return undefined;
        });

        try {
          const client = new AzureDevOpsClient("example-org", "raw-pat");
          await expect(client.createPullRequestThread("ExampleProject", "repo-1", 12, "New thread")).rejects.toThrow(`(${failureStatus}): ${failureText}`);
          await expect(client.replyPullRequestThread("ExampleProject", "repo-1", 12, 7, "Reply")).rejects.toThrow(`(${failureStatus}): ${failureText}`);
          await expect(client.updatePullRequestComment("ExampleProject", "repo-1", 12, 7, 2, "Updated")).rejects.toThrow(`(${failureStatus}): ${failureText}`);
          await expect(client.updatePullRequestThreadStatus("ExampleProject", "repo-1", 12, 7, "fixed")).rejects.toThrow(`(${failureStatus}): ${failureText}`);

          const database = new MockD1Database();
          const repository = new D1ActionRepository(database);
          const telegramNotifier = new RecordingTelegramNotifier();
          const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, client);

          const threadActionCases: Array<{ id: string; actionType: string; requestParameters: Record<string, unknown> }> = [
            {
              id: `act_thr_crt_${failureStatus}`,
              actionType: "create",
              requestParameters: { action: "create", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 12, commentContent: "Thread text" },
            },
            {
              id: `act_thr_rpl_${failureStatus}`,
              actionType: "reply",
              requestParameters: { action: "reply", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 12, threadId: 7, commentContent: "Reply text" },
            },
            {
              id: `act_thr_upd_${failureStatus}`,
              actionType: "update",
              requestParameters: { action: "update", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 12, threadId: 7, commentId: 2, commentContent: "Edited text" },
            },
            {
              id: `act_thr_sts_${failureStatus}`,
              actionType: "update_status",
              requestParameters: { action: "update_status", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 12, threadId: 7, status: "fixed" },
            },
          ];

          const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
          try {
            for (const threadCase of threadActionCases) {
              await repository.saveAction(
                buildActionRecordFixture({
                  id: threadCase.id,
                  owner_user_id: "operator-alpha",
                  tool_name: "repo_pull_request_thread_write",
                  action_type: threadCase.actionType,
                  telegram_message_id: 7400,
                  request_params: JSON.stringify(threadCase.requestParameters),
                }),
              );

              const approveOutcome = await orchestrator.approveAction(threadCase.id);
              expect(approveOutcome.success).toBe(false);
              expect(approveOutcome.error).toContain(`(${failureStatus})`);
              expect(telegramNotifier.updatedApprovalMessages.at(-1)?.updatedText).toContain("THỰC THI THẤT BẠI");

              const statusResult = await orchestrator.getActionStatus(threadCase.id, "operator-alpha");
              expect(statusResult.isError).toBe(true);
              expect(statusResult.content[0].text).toContain(`(${failureStatus})`);
              expect(statusResult.content[0].text).not.toContain("thực thi thành công");
            }
          } finally {
            consoleErrorSpy.mockRestore();
          }
        } finally {
          fetchController.restore();
        }
      }
    });

    it("rejects empty repo_pull_request_write update without staging D1 record and prevents boundary-clock expiration from overwriting Executing", async () => {
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      const telegramNotifier = new RecordingTelegramNotifier();
      const azureDevOpsClient = new RecordingAzureDevOpsClient();
      const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, azureDevOpsClient);
      const dispatcher = new ToolDispatcherService(azureDevOpsClient, orchestrator);

      // 1. Residual G10: repo_pull_request_write update with zero updatable fields returns isError: true without staging D1 record
      const emptyPullRequestUpdateResult = await dispatcher.executeTool(
        "repo_pull_request_write",
        { action: "update", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 42 },
        "operator-alpha",
      );
      expect(emptyPullRequestUpdateResult.isError).toBe(true);
      expect(telegramNotifier.sentApprovalRequests).toHaveLength(0);
      expect(database.executedSqlStatements.some((sql) => sql.startsWith("INSERT OR REPLACE INTO actions"))).toBe(false);

      const whitespaceTitleUpdateResult = await dispatcher.executeTool(
        "repo_pull_request_write",
        { action: "update", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 42, title: "   " },
        "operator-alpha",
      );
      expect(whitespaceTitleUpdateResult.isError).toBe(true);
      expect(telegramNotifier.sentApprovalRequests).toHaveLength(0);

      // Clearing description with "" remains permitted and stages a Hold record
      const clearDescriptionResult = await dispatcher.executeTool(
        "repo_pull_request_write",
        { action: "update", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 42, description: "" },
        "operator-alpha",
      );
      expect(Boolean(clearDescriptionResult.isError)).toBe(false);
      expect(telegramNotifier.sentApprovalRequests).toHaveLength(1);

      // 2. Conditional Hold -> Expired (`expireHoldAction`) never overwrites Executing/Approved/Rejected rows
      await repository.saveAction(buildActionRecordFixture({ id: "act_cond_exp_hold", status: "Hold" }));
      expect(await repository.expireHoldAction("act_cond_exp_hold")).toBe(true);
      expect(database.getStoredActionRecord("act_cond_exp_hold")?.status).toBe("Expired");

      await repository.saveAction(buildActionRecordFixture({ id: "act_cond_exp_exec", status: "Executing" }));
      expect(await repository.expireHoldAction("act_cond_exp_exec")).toBe(false);
      expect(database.getStoredActionRecord("act_cond_exp_exec")?.status).toBe("Executing");

      // 3. Narrow boundary-clock race: Caller 1 claims Hold -> Executing at T === expires_at while Caller 2 runs past T + 1
      const boundaryTimestamp = 1_800_000_000_000;
      await repository.saveAction(
        buildActionRecordFixture({
          id: "act_clock_race_01",
          status: "Hold",
          created_at: boundaryTimestamp - 60_000,
          expires_at: boundaryTimestamp,
          telegram_message_id: 7501,
        }),
      );

      let releaseInFlightExecution: (() => void) | undefined;
      let notifyInFlightStarted: (() => void) | undefined;
      const inFlightStartedPromise = new Promise<void>((resolve) => {
        notifyInFlightStarted = resolve;
      });
      const inFlightGatePromise = new Promise<void>((resolve) => {
        releaseInFlightExecution = resolve;
      });

      const originalCreateWorkItem = azureDevOpsClient.createWorkItem.bind(azureDevOpsClient);
      azureDevOpsClient.createWorkItem = async (project, workItemType, fields, parentWorkItemId) => {
        notifyInFlightStarted?.();
        await inFlightGatePromise;
        return originalCreateWorkItem(project, workItemType, fields, parentWorkItemId);
      };

      const originalGetActionById = repository.getActionById.bind(repository);
      let currentMockNow = boundaryTimestamp;
      const dateNowSpy = vi.spyOn(Date, "now").mockImplementation(() => currentMockNow);
      let firstGetCompleted = false;
      const getActionByIdSpy = vi.spyOn(repository, "getActionById").mockImplementation(async (actionId, ownerUserId) => {
        const record = await originalGetActionById(actionId, ownerUserId);
        // Simulate Caller 2 reading Hold right at boundaryTimestamp just before Caller 1 claims Executing and the clock ticks to +1ms.
        if (record && !firstGetCompleted) {
          firstGetCompleted = true;
          return { ...record };
        }
        return record;
      });

      try {
        // Caller 1 starts approveAction at boundaryTimestamp and pauses inside createWorkItem in `Executing` state.
        const callerOnePromise = orchestrator.approveAction("act_clock_race_01");
        await inFlightStartedPromise;
        expect(database.getStoredActionRecord("act_clock_race_01")?.status).toBe("Executing");

        // Clock advances past expires_at while Caller 1 is still in flight; Caller 2 reads a pre-claim snapshot and attempts approve/reject.
        currentMockNow = boundaryTimestamp + 1;
        firstGetCompleted = false;
        getActionByIdSpy.mockImplementationOnce(async () => buildActionRecordFixture({ id: "act_clock_race_01", status: "Hold", expires_at: boundaryTimestamp }));
        const callerTwoApproveResult = await orchestrator.approveAction("act_clock_race_01");
        expect(callerTwoApproveResult.success).toBe(false);
        expect(database.getStoredActionRecord("act_clock_race_01")?.status).toBe("Executing");

        getActionByIdSpy.mockImplementationOnce(async () => buildActionRecordFixture({ id: "act_clock_race_01", status: "Hold", expires_at: boundaryTimestamp }));
        const callerTwoRejectResult = await orchestrator.rejectAction("act_clock_race_01");
        expect(callerTwoRejectResult.success).toBe(false);
        expect(database.getStoredActionRecord("act_clock_race_01")?.status).toBe("Executing");

        releaseInFlightExecution?.();
        const callerOneResult = await callerOnePromise;
        expect(callerOneResult.success).toBe(true);
        expect(database.getStoredActionRecord("act_clock_race_01")?.status).toBe("Approved");
      } finally {
        getActionByIdSpy.mockRestore();
        dateNowSpy.mockRestore();
      }
    });

    it("TelegramClient handles missing credentials safely and logs non-OK HTTP responses on update/answer", async () => {
      const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

      const unconfiguredClient = new TelegramClient(undefined, undefined);
      expect(await unconfiguredClient.sendApprovalRequest(buildActionRecordFixture())).toBeNull();
      await unconfiguredClient.updateApprovalMessage(1, "text");
      await unconfiguredClient.answerCallbackQuery("cb-1", "ok");

      const fetchController = installControlledFetchMock((requestUrl) => {
        if (requestUrl.includes("/editMessageText") || requestUrl.includes("/answerCallbackQuery")) {
          return new Response(JSON.stringify({ ok: false, description: "Bad Request" }), { status: 400 });
        }
        return undefined;
      });

      try {
        const configuredClient = new TelegramClient("bot-token", "123456");
        await configuredClient.updateApprovalMessage(42, "Updated");
        await configuredClient.answerCallbackQuery("cb-42", "Done");
        expect(consoleErrorSpy).toHaveBeenCalledWith("Telegram editMessageText error (400):", expect.any(String));
        expect(consoleErrorSpy).toHaveBeenCalledWith("Telegram answerCallbackQuery error (400):", expect.any(String));
      } finally {
        fetchController.restore();
        consoleWarnSpy.mockRestore();
        consoleErrorSpy.mockRestore();
      }
    });
  });

  describe("Tier 4 Multi-Tenant Isolation, Rejection & 15-Minute Expiry E2E", () => {
    let fetchController: ControlledFetchController;

    beforeEach(() => {
      fetchController = installControlledFetchMock();
    });

    afterEach(() => {
      fetchController.restore();
    });

    it("enforces cross-user action_get_status denial, Telegram rejection without ADO mutation, and 15-min TTL expiration through mcpServerWorker", async () => {
      const { executionContext } = createMockExecutionContext();
      const authEnvironment: AuthWorkerEnvironment = createAuthWorkerEnvironment();
      const authServerEntrypoint = new AuthServerEntrypointClass(executionContext, authEnvironment);
      const issuedToken = await issueOAuthTokenViaConsentFlow({
        authServerEntrypoint,
        scopes: ["mcp:write"],
      });

      // Wrap Service Binding to simulate multi-tenant users ("operator-alpha" vs "operator-beta")
      let activeUserId = "operator-alpha";
      const multiTenantEnvironment = createMcpWorkerEnvironment(authServerEntrypoint, {
        AUTH_SERVER: {
          async validateToken(resource: string, token: string) {
            const baseValidation = await authServerEntrypoint.validateToken(resource, token);
            if (!baseValidation) {
              return null;
            }
            return {
              ...baseValidation,
              userId: activeUserId,
              props: {
                ...baseValidation.props,
                userId: activeUserId,
              },
            };
          },
        },
      });

      // 1. User Alpha stages repo_pull_request_thread_write
      activeUserId = "operator-alpha";
      const stageResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: issuedToken.accessToken,
          method: "tools/call",
          toolNameHeader: "repo_pull_request_thread_write",
          requestId: "tenant-alpha-stage",
          parameters: {
            name: "repo_pull_request_thread_write",
            arguments: {
              action: "create",
              project: "ExampleProject",
              repositoryId: "repo-1",
              pullRequestId: 42,
              commentContent: "Please verify unit tests.",
            },
          },
        }),
        multiTenantEnvironment,
        executionContext,
      );
      expect(stageResponse.status).toBe(200);
      const stagePayload = await parseMcpResponseBody(stageResponse);
      const stageText = ((stagePayload.result?.content as Array<{ text: string }>)[0] ?? { text: "" }).text;
      const tracingToken = stageText.match(/act_[0-9a-f]{16}/)?.[0] ?? "";
      expect(tracingToken).toMatch(/^act_[0-9a-f]{16}$/);

      // 2. User Beta tries to inspect User Alpha's tracing token -> denied with isError: true
      activeUserId = "operator-beta";
      const betaLookupResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: issuedToken.accessToken,
          method: "tools/call",
          toolNameHeader: "action_get_status",
          requestId: "tenant-beta-snoop",
          parameters: {
            name: "action_get_status",
            arguments: { tracingToken },
          },
        }),
        multiTenantEnvironment,
        executionContext,
      );
      expect(betaLookupResponse.status).toBe(200);
      const betaLookupPayload = await parseMcpResponseBody(betaLookupResponse);
      expect(betaLookupPayload.result?.isError).toBe(true);
      expect(((betaLookupPayload.result?.content as Array<{ text: string }>)[0] ?? { text: "" }).text).toContain("Access denied");

      // 3. Operator rejects action via signed Telegram webhook -> ADO mutation never executes
      const outboundBeforeReject = fetchController.recordedRequests.filter((entry) => entry.requestUrl.includes("threads")).length;
      const rejectWebhookResponse = await mcpServerWorker.fetch(
        new Request("http://localhost:8787/telegram/webhook", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Telegram-Bot-Api-Secret-Token": multiTenantEnvironment.TELEGRAM_WEBHOOK_SECRET ?? "",
          },
          body: JSON.stringify({
            callback_query: {
              id: "cb-reject-alpha",
              from: { id: 123456789 },
              data: `reject:${tracingToken}`,
              message: { message_id: 9001 },
            },
          }),
        }),
        multiTenantEnvironment,
        executionContext,
      );
      expect(rejectWebhookResponse.status).toBe(200);
      const outboundAfterReject = fetchController.recordedRequests.filter((entry) => entry.requestUrl.includes("threads")).length;
      expect(outboundAfterReject).toBe(outboundBeforeReject);

      // 4. User Alpha polls action_get_status -> sees Rejected with isError: true
      activeUserId = "operator-alpha";
      const rejectedPollResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: issuedToken.accessToken,
          method: "tools/call",
          toolNameHeader: "action_get_status",
          requestId: "tenant-alpha-rejected",
          parameters: {
            name: "action_get_status",
            arguments: { tracingToken },
          },
        }),
        multiTenantEnvironment,
        executionContext,
      );
      const rejectedPollPayload = await parseMcpResponseBody(rejectedPollResponse);
      expect(rejectedPollPayload.result?.isError).toBe(true);
      expect(((rejectedPollPayload.result?.content as Array<{ text: string }>)[0] ?? { text: "" }).text).toContain('"status": "Rejected"');

      // 5. Expired Hold record auto-transitions to Expired -> isError: true
      const mockDatabase = multiTenantEnvironment.DB as MockD1Database;
      mockDatabase.seedActionRecord(
        buildActionRecordFixture({
          id: "act_expired_e2e_0001",
          owner_user_id: "operator-alpha",
          status: "Hold",
          created_at: Date.now() - 16 * 60 * 1000,
          expires_at: Date.now() - 1000,
        }),
      );
      const expiredPollResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: issuedToken.accessToken,
          method: "tools/call",
          toolNameHeader: "action_get_status",
          requestId: "tenant-alpha-expired",
          parameters: {
            name: "action_get_status",
            arguments: { tracingToken: "act_expired_e2e_0001" },
          },
        }),
        multiTenantEnvironment,
        executionContext,
      );
      const expiredPollPayload = await parseMcpResponseBody(expiredPollResponse);
      expect(expiredPollPayload.result?.isError).toBe(true);
      expect(((expiredPollPayload.result?.content as Array<{ text: string }>)[0] ?? { text: "" }).text).toContain('"status": "Expired"');
    });

    it("Scenario 4: Defends against pre-2025-11-25 headers, batch scope bypass, untrusted Origin, DCR, forged webhook, and CSRF attack vectors", async () => {
      const { executionContext } = createMockExecutionContext();
      const authEnvironment = createAuthWorkerEnvironment({ OAUTH_ACCESS_SECRET: "hardened-secret-999" });
      const authServerEntrypoint = new AuthServerEntrypointClass(executionContext, authEnvironment);
      const mcpEnvironment = createMcpWorkerEnvironment(authServerEntrypoint);
      const validToken = await issueOAuthTokenViaConsentFlow({
        authServerEntrypoint,
        scopes: ["mcp:read"],
        accessSecret: "hardened-secret-999",
      });

      // 1. Pre-2025-11-25 initialize counter-offers 2025-11-25 without Mcp-Session-Id, pre-2025-11-25 protocol header is rejected (400),
      //    and JSON-RPC batch arrays attempting write scope bypass are blocked (400 -32600)
      const legacyInitializeResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: validToken.accessToken,
          omitMcpMethodHeader: true,
          omitProtocolVersionHeader: true,
          rawBody: JSON.stringify({
            jsonrpc: "2.0",
            id: "attack-1",
            method: "initialize",
            params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "OlderClient", version: "1.0.0" } },
          }),
        }),
        mcpEnvironment,
        executionContext,
      );
      expect(legacyInitializeResponse.status).toBe(200);
      expect(legacyInitializeResponse.headers.get("mcp-session-id")).toBeNull();
      expect((await parseMcpResponseBody(legacyInitializeResponse)).result?.protocolVersion).toBe("2025-11-25");

      const olderHeaderRejectedResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: validToken.accessToken,
          omitMcpMethodHeader: true,
          omitProtocolVersionHeader: true,
          extraHeaders: { "MCP-Protocol-Version": "2024-11-05" },
          rawBody: JSON.stringify({ jsonrpc: "2.0", id: "attack-1b", method: "tools/list" }),
        }),
        mcpEnvironment,
        executionContext,
      );
      expect(olderHeaderRejectedResponse.status).toBe(400);

      const batchScopeBypassResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: validToken.accessToken,
          omitMcpMethodHeader: true,
          omitProtocolVersionHeader: true,
          extraHeaders: { "MCP-Protocol-Version": "2025-11-25" },
          rawBody: JSON.stringify([
            { jsonrpc: "2.0", id: "attack-batch-1", method: "tools/call", params: { name: "wit_work_item_write", arguments: { action: "create", project: "ExampleProject", title: "Bypass" } } },
          ]),
        }),
        mcpEnvironment,
        executionContext,
      );
      expect(batchScopeBypassResponse.status).toBe(400);
      expect((await parseMcpResponseBody(batchScopeBypassResponse)).error?.code).toBe(-32600);

      // 2. GET /mcp rejected (405)
      const getMcpResponse = await mcpServerWorker.fetch(
        new Request("http://localhost:8787/mcp", { method: "GET", headers: { Host: "localhost:8787", Authorization: `Bearer ${validToken.accessToken}` } }),
        mcpEnvironment,
        executionContext,
      );
      expect(getMcpResponse.status).toBe(405);

      // 3. POST /oauth/register rejected (404)
      const dcrResponse = await authServerEntrypoint.fetch(new Request("http://localhost:8788/oauth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
      expect(dcrResponse.status).toBe(404);

      // 4. Untrusted Origin rejected before auth (403)
      const untrustedOriginResponse = await mcpServerWorker.fetch(createMcpPostRequest({ originHeader: "https://evil.attacker.example" }), mcpEnvironment, executionContext);
      expect(untrustedOriginResponse.status).toBe(403);

      // 5. Forged Telegram webhook without secret rejected (401)
      const forgedWebhookResponse = await mcpServerWorker.fetch(
        new Request("http://localhost:8787/telegram/webhook", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callback_query: { id: "cb-attack", from: { id: 123456789 }, data: "approve:act_1" } }),
        }),
        mcpEnvironment,
        executionContext,
      );
      expect(forgedWebhookResponse.status).toBe(401);
    });
  });
});
