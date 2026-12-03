import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ToolDispatcherService } from "../src/application/services/tool-dispatcher.service";
import { ToolRegistryService } from "../src/application/services/tool-registry.service";
import { HitlOrchestratorService } from "../src/application/services/hitl-orchestrator.service";
import type { AuthWorkerEnvironment, McpWorkerEnvironment } from "../src/domain/models/environment.model";
import { AzureDevOpsClient } from "../src/infrastructure/adapters/azure-devops/azure-devops-client";
import { D1ActionRepository } from "../src/infrastructure/adapters/persistence/d1-action.repository";
import { TelegramClient } from "../src/infrastructure/adapters/telegram/telegram-client";
import { McpProtocolController } from "../src/presentation/controllers/mcp-protocol.controller";
import type { AuthServerEntrypoint } from "../src/workers/auth-server";
import type mcpServerDefaultExport from "../src/workers/mcp-server";
import {
  type ControlledFetchController,
  createAuthWorkerEnvironment,
  createLegacyMcpPostRequest,
  createMcpPostRequest,
  createMcpWorkerEnvironment,
  createMockExecutionContext,
  DEFAULT_CLIENT_REDIRECT_URL,
  DEFAULT_MCP_RESOURCE_URL,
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
 * @description Builds a signed Telegram callback webhook payload for approving or rejecting staged HITL actions.
 * @param actionId Staged HITL action identifier (`act_<16-hex>`).
 * @param command Action decision (`approve` or `reject`).
 * @param senderId Numeric Telegram sender identifier matching `TELEGRAM_CHAT_ID`.
 * @returns Serialized Telegram webhook update payload.
 */
function buildTelegramCallbackUpdate(actionId: string, command: "approve" | "reject", senderId = 123456789): string {
  return JSON.stringify({
    callback_query: {
      id: `callback-${actionId}`,
      from: { id: senderId },
      data: `${command}:${actionId}`,
      message: { message_id: 9001 },
    },
  });
}

describe("MCP 2025-11-25 Protocol, Stateless Transport, OIDC Discovery & Dual-Protocol Coexistence", () => {
  let fetchController: ControlledFetchController;
  let authWorkerEnvironment: AuthWorkerEnvironment;
  let authServerEntrypoint: AuthServerEntrypoint;
  let mcpWorkerEnvironment: McpWorkerEnvironment;
  let readAccessToken: string;
  let writeAccessToken: string;

  beforeAll(async () => {
    AuthServerEntrypointClass = await loadAuthServerEntrypoint();
    mcpServerWorker = await loadMcpServerWorker();
  });

  beforeEach(async () => {
    fetchController = installControlledFetchMock();
    authWorkerEnvironment = createAuthWorkerEnvironment();
    const authExecutionContext = createMockExecutionContext();
    authServerEntrypoint = new AuthServerEntrypointClass(authExecutionContext.executionContext, authWorkerEnvironment);
    mcpWorkerEnvironment = createMcpWorkerEnvironment(authServerEntrypoint);

    const readTokenResult = await issueOAuthTokenViaConsentFlow({
      authServerEntrypoint,
      scopes: ["mcp:read"],
    });
    readAccessToken = readTokenResult.accessToken;

    const writeTokenResult = await issueOAuthTokenViaConsentFlow({
      authServerEntrypoint,
      scopes: ["mcp:write"],
    });
    writeAccessToken = writeTokenResult.accessToken;
  });

  afterEach(() => {
    fetchController.restore();
  });

  describe("Lifecycle & Version Negotiation (2025-11-25)", () => {
    it("initialize with 2025-11-25 returns protocolVersion 2025-11-25, serverInfo with icons, instructions, and NO Mcp-Session-Id", async () => {
      const { executionContext } = createMockExecutionContext();
      const response = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "initialize",
          requestId: "init-2025-11-25",
          parameters: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "ClaudeDesktop", version: "1.0.0" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("mcp-session-id")).toBeNull();

      const payload = await parseMcpResponseBody(response);
      expect(payload.id).toBe("init-2025-11-25");
      expect(payload.result?.protocolVersion).toBe("2025-11-25");
      expect(payload.result?.resultType).toBeUndefined();
      expect(typeof payload.result?.instructions).toBe("string");
      expect(String(payload.result?.instructions)).toContain("2026-07-28");
      expect(String(payload.result?.instructions)).toContain("2025-11-25");
      expect((payload.result?.capabilities as Record<string, unknown>)?.tools).toBeDefined();
      expect(payload.result?.serverInfo).toEqual({
        name: "Azure DevOps MCP",
        title: "Azure DevOps MCP",
        version: "1.0.0",
        icons: [
          {
            src: "http://localhost:8787/logo.png",
            mimeType: "image/png",
            sizes: ["192x192"],
          },
          {
            src: "http://localhost:8787/logo.jpg",
            mimeType: "image/jpeg",
            sizes: ["384x384"],
          },
        ],
      });
    });

    it("notifications/initialized returns 202 Accepted with empty body and ping returns 200 OK", async () => {
      const { executionContext } = createMockExecutionContext();

      const notificationResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "notifications/initialized",
          protocolVersionHeader: "2025-11-25",
          isNotification: true,
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(notificationResponse.status).toBe(202);
      expect(await notificationResponse.text()).toBe("");
      expect(notificationResponse.headers.get("mcp-session-id")).toBeNull();

      const pingResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "ping",
          protocolVersionHeader: "2025-11-25",
          requestId: "ping-2025-1",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(pingResponse.status).toBe(200);
      const pingPayload = await parseMcpResponseBody(pingResponse);
      expect(pingPayload.id).toBe("ping-2025-1");
      expect(pingPayload.result).toEqual({});
    });

    it("counter-offers 2025-11-25 on older initialize versions and rejects pre-2025-11-25 MCP-Protocol-Version headers with 400", async () => {
      const { executionContext } = createMockExecutionContext();

      for (const olderVersion of ["2024-11-05", "2025-06-18"]) {
        const initResponse = await mcpServerWorker.fetch(
          createLegacyMcpPostRequest({
            accessToken: readAccessToken,
            method: "initialize",
            requestId: `init-counter-${olderVersion}`,
            parameters: {
              protocolVersion: olderVersion,
              capabilities: {},
              clientInfo: { name: "OlderClient", version: "1.0.0" },
            },
          }),
          mcpWorkerEnvironment,
          executionContext,
        );
        expect(initResponse.status).toBe(200);
        expect(initResponse.headers.get("mcp-session-id")).toBeNull();
        const initPayload = await parseMcpResponseBody(initResponse);
        expect(initPayload.result?.protocolVersion).toBe("2025-11-25");

        const rejectedHeaderResponse = await mcpServerWorker.fetch(
          createLegacyMcpPostRequest({
            accessToken: readAccessToken,
            method: "tools/list",
            protocolVersionHeader: olderVersion,
            requestId: `header-reject-${olderVersion}`,
          }),
          mcpWorkerEnvironment,
          executionContext,
        );
        expect(rejectedHeaderResponse.status).toBe(400);
      }

      const rejectedMarchHeaderResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          protocolVersionHeader: "2025-03-26",
          requestId: "header-reject-2025-03-26",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(rejectedMarchHeaderResponse.status).toBe(400);
    });

    it("does not expose modern-only server/discover on the 2025-11-25 legacy lane (-32601 Method not found)", async () => {
      const { executionContext } = createMockExecutionContext();
      const response = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "server/discover",
          protocolVersionHeader: "2025-11-25",
          requestId: "legacy-discover-probe",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );

      const payload = await parseMcpResponseBody(response);
      expect(payload.error?.code).toBe(-32601);
    });
  });

  describe("Tools & Schema Compatibility (2025-11-25)", () => {
    it("tools/list returns all 16 sorted tools (including skill_list and skill_read) without resultType and respects MCP_ENABLED_TOOLSETS", async () => {
      const { executionContext } = createMockExecutionContext();

      const listResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          protocolVersionHeader: "2025-11-25",
          requestId: "legacy-tools-list-1",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(listResponse.status).toBe(200);
      const listPayload = await parseMcpResponseBody(listResponse);
      expect(listPayload.result?.resultType).toBeUndefined();

      const listedTools = listPayload.result?.tools as Array<Record<string, unknown>>;
      expect(listedTools).toHaveLength(16);
      const toolNames = listedTools.map((tool) => String(tool.name));
      expect(toolNames).toEqual([...toolNames].sort((leftName, rightName) => leftName.localeCompare(rightName, "en")));
      expect(toolNames).toContain("skill_list");
      expect(toolNames).toContain("skill_read");

      for (const tool of listedTools) {
        expect(typeof tool.title).toBe("string");
        expect(typeof tool.description).toBe("string");
        expect(tool.annotations).toBeDefined();
        expect((tool.inputSchema as Record<string, unknown>).type).toBe("object");
      }

      const coreOnlyEnvironment: McpWorkerEnvironment = {
        ...mcpWorkerEnvironment,
        DB: new MockD1Database(),
        MCP_ENABLED_TOOLSETS: "core",
      };
      const filteredResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          protocolVersionHeader: "2025-11-25",
          requestId: "legacy-tools-list-core",
        }),
        coreOnlyEnvironment,
        executionContext,
      );
      expect(filteredResponse.status).toBe(200);
      const filteredPayload = await parseMcpResponseBody(filteredResponse);
      const filteredTools = filteredPayload.result?.tools as Array<Record<string, unknown>>;
      expect(filteredTools.map((tool) => tool.name)).toEqual(["action_get_status", "core_list_project_teams", "core_list_projects", "skill_list", "skill_read"]);
    });

    it("tools/call succeeds without Mcp-Method, Mcp-Name, or Mcp-Param-project headers and applies Spotlight wrapping", async () => {
      const { executionContext } = createMockExecutionContext();

      const projectsResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          protocolVersionHeader: "2025-11-25",
          requestId: "legacy-call-projects",
          parameters: {
            name: "core_list_projects",
            arguments: {},
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(projectsResponse.status).toBe(200);
      const projectsPayload = await parseMcpResponseBody(projectsResponse);
      expect(projectsPayload.result?.resultType).toBeUndefined();
      expect(Boolean(projectsPayload.result?.isError)).toBe(false);
      const projectsContent = projectsPayload.result?.content as Array<{ type: string; text: string }>;
      expect(projectsContent[0].text).toContain("[UNTRUSTED PROJECTS CONTENT");
      expect(projectsContent[0].text).toContain("ExampleProject");

      const fileResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          protocolVersionHeader: "2025-11-25",
          requestId: "legacy-call-repo-file",
          parameters: {
            name: "repo_file",
            arguments: {
              action: "get_content",
              project: "ExampleProject",
              repositoryId: "repo-1",
              path: "/README.md",
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(fileResponse.status).toBe(200);
      const filePayload = await parseMcpResponseBody(fileResponse);
      expect(Boolean(filePayload.result?.isError)).toBe(false);
      const fileContent = filePayload.result?.content as Array<{ type: string; text: string }>;
      expect(fileContent[0].text).toContain("[UNTRUSTED REPOSITORY FILE CONTENT");
    });
  });

  describe("Transport Guardrails, Batch Blocking & Security (2025-11-25)", () => {
    it("enforces 405 on GET/DELETE, 406 on missing Accept text/event-stream, 415 on non-JSON Content-Type, 413 >4 MiB, and -32700 parse error", async () => {
      const { executionContext } = createMockExecutionContext();

      const getResponse = await mcpServerWorker.fetch(
        new Request(DEFAULT_MCP_RESOURCE_URL, {
          method: "GET",
          headers: {
            "Host": "localhost:8787",
            "Authorization": `Bearer ${readAccessToken}`,
            "MCP-Protocol-Version": "2025-11-25",
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(getResponse.status).toBe(405);
      expect(getResponse.headers.get("mcp-session-id")).toBeNull();

      const deleteResponse = await mcpServerWorker.fetch(
        new Request(DEFAULT_MCP_RESOURCE_URL, {
          method: "DELETE",
          headers: {
            "Host": "localhost:8787",
            "Authorization": `Bearer ${readAccessToken}`,
            "MCP-Protocol-Version": "2025-11-25",
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(deleteResponse.status).toBe(405);
      expect(deleteResponse.headers.get("mcp-session-id")).toBeNull();

      const missingAcceptResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          protocolVersionHeader: "2025-11-25",
          acceptHeader: "application/json",
          requestId: "legacy-missing-sse-accept",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(missingAcceptResponse.status).toBe(406);

      const nonJsonNoAcceptResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          contentType: "text/plain",
          omitAcceptHeader: true,
          rawBody: "plain-text",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(nonJsonNoAcceptResponse.status).toBe(415);

      const oversizedLegacyBody = JSON.stringify({
        jsonrpc: "2.0",
        id: "legacy-oversized-1",
        method: "tools/call",
        params: {
          name: "core_list_projects",
          arguments: { padding: "x".repeat(4_200_000) },
        },
      });
      const oversizedResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          protocolVersionHeader: "2025-11-25",
          rawBody: oversizedLegacyBody,
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(oversizedResponse.status).toBe(413);

      const malformedJsonResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          protocolVersionHeader: "2025-11-25",
          rawBody: "{ invalid-legacy-json",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(malformedJsonResponse.status).toBe(400);
      expect((await parseMcpResponseBody(malformedJsonResponse)).error?.code).toBe(-32700);
    });

    it("rejects legacy JSON-RPC batch arrays (including scope-bypass write attempts) with 400 -32600 both at Worker and Controller layers", async () => {
      const { executionContext } = createMockExecutionContext();

      // Worker layer: batch array containing a mutating write tool sent with a read-only token
      const batchBypassAttempt = JSON.stringify([
        {
          jsonrpc: "2.0",
          id: "batch-read",
          method: "tools/list",
        },
        {
          jsonrpc: "2.0",
          id: "batch-write",
          method: "tools/call",
          params: {
            name: "wit_work_item_write",
            arguments: {
              action: "create",
              project: "ExampleProject",
              title: "Batch Scope Bypass Attempt",
            },
          },
        },
      ]);

      const workerBatchResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          protocolVersionHeader: "2025-11-25",
          originHeader: "http://localhost:3000",
          rawBody: batchBypassAttempt,
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(workerBatchResponse.status).toBe(400);
      expect(workerBatchResponse.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
      expect(workerBatchResponse.headers.get("vary")).toContain("Origin");
      expect((await parseMcpResponseBody(workerBatchResponse)).error?.code).toBe(-32600);

      // Direct controller call without pre-parsed body also rejects JSON-RPC batch arrays with 400 -32600
      const controller = new McpProtocolController();
      const actionRepository = new D1ActionRepository(mcpWorkerEnvironment.DB);
      const telegramNotifier = new TelegramClient(mcpWorkerEnvironment.TELEGRAM_BOT_TOKEN, mcpWorkerEnvironment.TELEGRAM_CHAT_ID);
      const azureDevOpsClient = new AzureDevOpsClient(mcpWorkerEnvironment.AZURE_DEVOPS_ORG, mcpWorkerEnvironment.PERSONAL_ACCESS_TOKEN);
      const hitlOrchestrator = new HitlOrchestratorService(actionRepository, telegramNotifier, azureDevOpsClient);
      const toolRegistry = new ToolRegistryService();
      const toolDispatcher = new ToolDispatcherService(azureDevOpsClient, hitlOrchestrator);

      const directBatchResponse = await controller.handleMcpRequest(
        createLegacyMcpPostRequest({
          protocolVersionHeader: "2025-11-25",
          rawBody: batchBypassAttempt,
        }),
        mcpWorkerEnvironment,
        toolDispatcher,
        toolRegistry,
        "repos,wit,core,pipelines",
      );
      expect(directBatchResponse.status).toBe(400);
      expect((await parseMcpResponseBody(directBatchResponse)).error?.code).toBe(-32600);
    });

    it("enforces Origin/Host 403 rejection and strict non-wildcard CORS on 2025-11-25 requests", async () => {
      const { executionContext } = createMockExecutionContext();

      const untrustedOriginResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "initialize",
          originHeader: "https://untrusted.example",
          parameters: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "Untrusted", version: "1.0.0" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(untrustedOriginResponse.status).toBe(403);

      const invalidHostResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "initialize",
          hostHeader: "evil.example:8787",
          parameters: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "EvilHost", version: "1.0.0" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(invalidHostResponse.status).toBe(403);
    });
  });

  describe("E2E OAuth 2.1 (OIDC Discovery + Step-Up Scope), Telegram HITL & Dual-Protocol Coexistence", () => {
    it("executes full 2025-11-25 client flow: RFC 9728 -> OIDC Discovery -> CIMD + PKCE -> 403 step-up -> Telegram HITL -> action_get_status", async () => {
      const { executionContext } = createMockExecutionContext();

      // 1. Discover RFC 9728 protected resource metadata -> OpenID Connect Discovery 1.0
      const protectedResourceResponse = await mcpServerWorker.fetch(
        new Request("http://localhost:8787/.well-known/oauth-protected-resource/mcp", {
          headers: { Host: "localhost:8787" },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(protectedResourceResponse.status).toBe(200);
      const protectedResourceMetadata = (await protectedResourceResponse.json()) as {
        authorization_servers: string[];
      };

      const openIdConfigurationResponse = await authServerEntrypoint.fetch(new Request(`${protectedResourceMetadata.authorization_servers[0]}/.well-known/openid-configuration`));
      expect(openIdConfigurationResponse.status).toBe(200);
      const openIdConfiguration = (await openIdConfigurationResponse.json()) as {
        issuer: string;
        code_challenge_methods_supported: string[];
        client_id_metadata_document_supported: boolean;
        registration_endpoint?: string;
      };
      expect(openIdConfiguration.issuer).toBe(protectedResourceMetadata.authorization_servers[0]);
      expect(openIdConfiguration.code_challenge_methods_supported).toContain("S256");
      expect(openIdConfiguration.client_id_metadata_document_supported).toBe(true);
      expect(openIdConfiguration.registration_endpoint).toBeUndefined();

      // 2. Obtain mcp:read token and initialize over 2025-11-25
      const readToken = await issueOAuthTokenViaConsentFlow({
        authServerEntrypoint,
        scopes: ["mcp:read"],
        redirectUri: DEFAULT_CLIENT_REDIRECT_URL,
      });

      const initResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readToken.accessToken,
          method: "initialize",
          requestId: "e2e-2025-init",
          parameters: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "E2E2025Client", version: "1.0.0" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(initResponse.status).toBe(200);

      // 3. Step-up 403 insufficient_scope when mcp:read calls wit_work_item_write
      const blockedWriteResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readToken.accessToken,
          method: "tools/call",
          protocolVersionHeader: "2025-11-25",
          requestId: "e2e-2025-blocked-write",
          parameters: {
            name: "wit_work_item_write",
            arguments: {
              action: "create",
              project: "ExampleProject",
              title: "Implement MCP 2025-11-25",
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(blockedWriteResponse.status).toBe(403);
      expect(blockedWriteResponse.headers.get("www-authenticate")).toContain('scope="mcp:write"');

      // 4. Step up to mcp:write -> stage Hold action
      const stagedWriteResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: writeAccessToken,
          method: "tools/call",
          protocolVersionHeader: "2025-11-25",
          requestId: "e2e-2025-stage-write",
          parameters: {
            name: "wit_work_item_write",
            arguments: {
              action: "create",
              project: "ExampleProject",
              title: "Implement MCP 2025-11-25",
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(stagedWriteResponse.status).toBe(200);
      const stagedWritePayload = await parseMcpResponseBody(stagedWriteResponse);
      const stagedText = ((stagedWritePayload.result?.content as Array<{ text: string }>)[0] ?? { text: "" }).text;
      const tokenMatch = stagedText.match(/act_[0-9a-f]{16}/);
      expect(tokenMatch).not.toBeNull();
      const tracingToken = tokenMatch![0];

      // 5. Approve via signed Telegram webhook
      const webhookResponse = await mcpServerWorker.fetch(
        new Request("http://localhost:8787/telegram/webhook", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Telegram-Bot-Api-Secret-Token": mcpWorkerEnvironment.TELEGRAM_WEBHOOK_SECRET ?? "",
          },
          body: buildTelegramCallbackUpdate(tracingToken, "approve"),
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(webhookResponse.status).toBe(200);

      // 6. Poll action_get_status over 2025-11-25 -> Approved
      const approvedPollResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readToken.accessToken,
          method: "tools/call",
          protocolVersionHeader: "2025-11-25",
          requestId: "e2e-2025-poll-approved",
          parameters: {
            name: "action_get_status",
            arguments: { tracingToken },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(approvedPollResponse.status).toBe(200);
      const approvedPollPayload = await parseMcpResponseBody(approvedPollResponse);
      expect(Boolean(approvedPollPayload.result?.isError)).toBe(false);
      const approvedText = ((approvedPollPayload.result?.content as Array<{ text: string }>)[0] ?? { text: "" }).text;
      expect(approvedText).toContain('"status": "Approved"');
      expect(approvedText).toContain("77701");
    });

    it("serves interleaved 2026-07-28 and 2025-11-25 requests cleanly without cross-lane state leakage", async () => {
      const { executionContext } = createMockExecutionContext();

      // Request 1: 2026-07-28 server/discover
      const modernDiscoverResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "server/discover",
          requestId: "interleave-modern-discover",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(modernDiscoverResponse.status).toBe(200);
      const modernDiscoverPayload = await parseMcpResponseBody(modernDiscoverResponse);
      expect(modernDiscoverPayload.result?.resultType).toBe("complete");
      expect(modernDiscoverPayload.result?.supportedVersions).toEqual(["2026-07-28"]);

      // Request 2: 2025-11-25 initialize
      const legacyInitResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "initialize",
          requestId: "interleave-legacy-init",
          parameters: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "InterleavedClient", version: "1.0.0" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(legacyInitResponse.status).toBe(200);
      const legacyInitPayload = await parseMcpResponseBody(legacyInitResponse);
      expect(legacyInitPayload.result?.protocolVersion).toBe("2025-11-25");
      expect(legacyInitPayload.result?.resultType).toBeUndefined();

      // Request 3: 2025-11-25 tools/call
      const legacyCallResponse = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          protocolVersionHeader: "2025-11-25",
          requestId: "interleave-legacy-call",
          parameters: {
            name: "core_list_projects",
            arguments: {},
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(legacyCallResponse.status).toBe(200);
      const legacyCallPayload = await parseMcpResponseBody(legacyCallResponse);
      expect(legacyCallPayload.result?.resultType).toBeUndefined();

      // Request 4: 2026-07-28 tools/call
      const modernCallResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "core_list_projects",
          requestId: "interleave-modern-call",
          parameters: {
            name: "core_list_projects",
            arguments: {},
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(modernCallResponse.status).toBe(200);
      const modernCallPayload = await parseMcpResponseBody(modernCallResponse);
      expect(modernCallPayload.result?.resultType).toBe("complete");
    });
  });
});
