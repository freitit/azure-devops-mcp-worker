import { acceptedContent, createRequestStateCodec, inputRequired, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { HitlOrchestratorService } from "../src/application/services/hitl-orchestrator.service";
import { ToolDispatcherService } from "../src/application/services/tool-dispatcher.service";
import { ToolRegistryService } from "../src/application/services/tool-registry.service";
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
  createMcpPostRequest,
  createMcpWorkerEnvironment,
  createMockExecutionContext,
  DEFAULT_CLIENT_REDIRECT_URL,
  DEFAULT_MCP_RESOURCE_URL,
  DEFAULT_OAUTH_ISSUER_URL,
  encodeBase64ParameterSentinel,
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
 * @description Test-only HMAC secret (>= 32 bytes) used to verify signed MRTR `requestState` round-trips.
 */
const TEST_REQUEST_STATE_SECRET = "0123456789abcdef0123456789abcdef_request_state_key";

/**
 * @description Loaded `AuthServerEntrypoint` class bound to the Node-compatible `WorkerEntrypoint` shim.
 */
let AuthServerEntrypointClass: typeof AuthServerEntrypoint;

/**
 * @description Loaded default export of the MCP Resource Server Worker (`src/workers/mcp-server.ts`).
 */
let mcpServerWorker: typeof mcpServerDefaultExport;

/**
 * @description Signs a Telegram callback payload or builds a mock Telegram update object for E2E HITL flows.
 * @param actionId Staged HITL action identifier (`act_<16-hex>`).
 * @param command Action decision (`approve` or `reject`).
 * @param senderId Numeric Telegram sender identifier matching `TELEGRAM_CHAT_ID`.
 * @returns Serialized Telegram webhook update request body.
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

describe("MCP 2026-07-28 Protocol, Transport, OAuth Resource Server & E2E Workflows", () => {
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

  describe("docs/06 Verification Matrix (All 15 Normative Cases)", () => {
    it("Case 1: server/discover returns complete CacheableResult, instructions, icons, serverInfo, and no Mcp-Session-Id", async () => {
      const { executionContext } = createMockExecutionContext();
      const request = createMcpPostRequest({
        accessToken: readAccessToken,
        method: "server/discover",
        requestId: "verify-discover-1",
      });

      const response = await mcpServerWorker.fetch(request, mcpWorkerEnvironment, executionContext);
      expect(response.status).toBe(200);
      expect(response.headers.get("mcp-session-id")).toBeNull();

      const payload = await parseMcpResponseBody(response);
      expect(payload.id).toBe("verify-discover-1");
      expect(payload.result?.resultType).toBe("complete");
      expect(payload.result?.supportedVersions).toEqual(["2026-07-28"]);
      expect(payload.result?.capabilities).toBeDefined();
      expect((payload.result?.capabilities as Record<string, unknown>).tools).toBeDefined();
      expect(typeof payload.result?.instructions).toBe("string");
      expect(String(payload.result?.instructions)).toContain("2026-07-28");
      expect(Number(payload.result?.ttlMs)).toBeGreaterThanOrEqual(0);
      expect(["public", "private"]).toContain(payload.result?.cacheScope);
      expect(payload.result?.cacheScope).toBe("public");

      const responseMeta = payload.result?._meta as Record<string, unknown>;
      expect(responseMeta["io.modelcontextprotocol/serverInfo"]).toEqual({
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

    it("Case 2: tools/list returns deterministic alphabetical order, ttlMs >= 0, private cacheScope, capability-filtered tools, titles, annotations, and JSON Schema 2020-12", async () => {
      const { executionContext } = createMockExecutionContext();

      const firstResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          requestId: "list-1",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const secondResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          requestId: "list-2",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );

      expect(firstResponse.status).toBe(200);
      expect(secondResponse.status).toBe(200);

      const firstPayload = await parseMcpResponseBody(firstResponse);
      const secondPayload = await parseMcpResponseBody(secondResponse);

      expect(firstPayload.result?.resultType).toBe("complete");
      expect(Number(firstPayload.result?.ttlMs)).toBeGreaterThanOrEqual(0);
      expect(firstPayload.result?.cacheScope).toBe("private");

      const firstTools = firstPayload.result?.tools as Array<Record<string, unknown>>;
      const secondTools = secondPayload.result?.tools as Array<Record<string, unknown>>;
      // Default 2026-07-28 requests without `io.modelcontextprotocol/skills` capability receive 14 core tools + 2 skill fallback tools.
      expect(firstTools).toHaveLength(16);

      // Clients explicitly declaring `io.modelcontextprotocol/skills` receive only the 14 core tools without skill_list/skill_read.
      const nativeSkillsResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          requestId: "list-native-skills",
          clientCapabilities: {
            extensions: {
              "io.modelcontextprotocol/skills": {},
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(nativeSkillsResponse.status).toBe(200);
      const nativeSkillsPayload = await parseMcpResponseBody(nativeSkillsResponse);
      expect(nativeSkillsPayload.result?.cacheScope).toBe("private");
      const nativeSkillTools = nativeSkillsPayload.result?.tools as Array<Record<string, unknown>>;
      expect(nativeSkillTools).toHaveLength(14);
      expect(nativeSkillTools.map((tool) => String(tool.name))).not.toContain("skill_list");
      expect(nativeSkillTools.map((tool) => String(tool.name))).not.toContain("skill_read");

      const firstNames = firstTools.map((tool) => String(tool.name));
      const secondNames = secondTools.map((tool) => String(tool.name));
      const expectedSortedNames = [...firstNames].sort((leftName, rightName) => leftName.localeCompare(rightName, "en"));

      expect(firstNames).toEqual(expectedSortedNames);
      expect(firstNames).toEqual(secondNames);
      expect(firstNames[0]).toBe("action_get_status");
      expect(firstNames[firstNames.length - 1]).toBe("wit_work_item_write");

      const expectedProjectHeaderTools = new Set([
        "core_list_project_teams",
        "pipelines_build",
        "pipelines_build_log",
        "repo_file",
        "repo_pull_request",
        "repo_pull_request_thread",
        "wit_query",
        "wit_work_item",
      ]);
      const writeToolNames = new Set(["repo_pull_request_thread_write", "repo_pull_request_write", "wit_work_item_comment_write", "wit_work_item_write"]);

      for (const tool of firstTools) {
        const toolName = String(tool.name);
        expect(typeof tool.title).toBe("string");
        const annotations = tool.annotations as Record<string, unknown>;
        expect(annotations).toBeDefined();
        expect(annotations.readOnlyHint).toBe(!writeToolNames.has(toolName));

        const inputSchema = tool.inputSchema as Record<string, unknown>;
        expect(inputSchema.type).toBe("object");
        expect(inputSchema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
        expect(inputSchema.additionalProperties).toBe(false);

        const properties = inputSchema.properties as Record<string, Record<string, unknown>>;
        if (expectedProjectHeaderTools.has(toolName)) {
          expect(properties.project?.["x-mcp-header"]).toBe("project");
        }
        if (writeToolNames.has(toolName) || toolName === "action_get_status") {
          expect(String(tool.description)).toContain("15-minute TTL");
        }
        if (toolName === "repo_file") {
          expect(properties.recursionDepth).toBeUndefined();
        }
        if (toolName === "wit_work_item_write") {
          expect(properties.id?.type).toBe("integer");
          expect(properties.priority?.type).toBe("integer");
          expect(properties.parentId?.type).toBe("integer");
          expect(properties.fields?.additionalProperties).not.toBe(false);
        }
        if (toolName === "repo_pull_request") {
          expect(properties.pullRequestId?.type).toBe("integer");
          expect(properties.top?.type).toBe("integer");
          expect(properties.skip?.type).toBe("integer");
        }
      }
    });

    it("Case 2b: tools/list respects MCP_ENABLED_TOOLSETS filtering including empty string while keeping action_get_status", async () => {
      const { executionContext } = createMockExecutionContext();
      const coreOnlyEnvironment: McpWorkerEnvironment = {
        ...mcpWorkerEnvironment,
        DB: new MockD1Database(),
        MCP_ENABLED_TOOLSETS: "core",
      };

      const response = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          requestId: "list-core-only",
        }),
        coreOnlyEnvironment,
        executionContext,
      );

      expect(response.status).toBe(200);
      const payload = await parseMcpResponseBody(response);
      const tools = payload.result?.tools as Array<Record<string, unknown>>;
      expect(tools.map((tool) => tool.name)).toEqual(["action_get_status", "core_list_project_teams", "core_list_projects", "skill_list", "skill_read"]);

      const emptyToolsetsEnvironment: McpWorkerEnvironment = {
        ...mcpWorkerEnvironment,
        DB: new MockD1Database(),
        MCP_ENABLED_TOOLSETS: "",
      };
      const emptyResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          requestId: "list-empty-toolsets",
        }),
        emptyToolsetsEnvironment,
        executionContext,
      );
      expect(emptyResponse.status).toBe(200);
      const emptyPayload = await parseMcpResponseBody(emptyResponse);
      const emptyTools = emptyPayload.result?.tools as Array<Record<string, unknown>>;
      expect(emptyTools.map((tool) => tool.name)).toEqual(["action_get_status", "skill_list", "skill_read"]);

      const emptyNativeSkillsResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          requestId: "list-empty-toolsets-native-skills",
          clientCapabilities: {
            extensions: {
              "io.modelcontextprotocol/skills": {},
            },
          },
        }),
        emptyToolsetsEnvironment,
        executionContext,
      );
      expect(emptyNativeSkillsResponse.status).toBe(200);
      const emptyNativeSkillsPayload = await parseMcpResponseBody(emptyNativeSkillsResponse);
      const emptyNativeSkillsTools = emptyNativeSkillsPayload.result?.tools as Array<Record<string, unknown>>;
      expect(emptyNativeSkillsTools.map((tool) => tool.name)).toEqual(["action_get_status"]);
    });

    it("Case 3: tools/call executes core_list_projects and returns Spotlighted complete result with isError omitted/false", async () => {
      const { executionContext } = createMockExecutionContext();
      const response = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "core_list_projects",
          requestId: "call-valid-1",
          parameters: {
            name: "core_list_projects",
            arguments: {},
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );

      expect(response.status).toBe(200);
      const payload = await parseMcpResponseBody(response);
      expect(payload.result?.resultType).toBe("complete");
      expect(Boolean(payload.result?.isError)).toBe(false);

      const content = payload.result?.content as Array<{ type: string; text: string }>;
      expect(content).toHaveLength(1);
      expect(content[0].type).toBe("text");
      expect(content[0].text).toContain("[UNTRUSTED PROJECTS CONTENT");
      expect(content[0].text).toContain("ExampleProject");
    });

    it("Case 4: Header mismatch returns 400 Bad Request with JSON-RPC -32020", async () => {
      const { executionContext } = createMockExecutionContext();

      const missingNameResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          omitMcpNameHeader: true,
          requestId: "header-missing-name",
          parameters: { name: "core_list_projects", arguments: {} },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(missingNameResponse.status).toBe(400);
      const missingNamePayload = await parseMcpResponseBody(missingNameResponse);
      expect(missingNamePayload.error?.code).toBe(-32020);

      const wrongNameResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "wrong_tool_name",
          requestId: "header-wrong-name",
          parameters: { name: "core_list_projects", arguments: {} },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(wrongNameResponse.status).toBe(400);
      const wrongNamePayload = await parseMcpResponseBody(wrongNameResponse);
      expect(wrongNamePayload.error?.code).toBe(-32020);

      const missingMethodResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          omitMcpMethodHeader: true,
          requestId: "header-missing-method",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(missingMethodResponse.status).toBe(400);
      const missingMethodPayload = await parseMcpResponseBody(missingMethodResponse);
      expect(missingMethodPayload.error?.code).toBe(-32020);

      const protocolMismatchRequest = createMcpPostRequest({
        accessToken: readAccessToken,
        method: "tools/list",
        requestId: "header-version-mismatch",
        extraHeaders: { "MCP-Protocol-Version": "2026-01-01" },
      });
      const protocolMismatchResponse = await mcpServerWorker.fetch(protocolMismatchRequest, mcpWorkerEnvironment, executionContext);
      expect(protocolMismatchResponse.status).toBe(400);
      const protocolMismatchPayload = await parseMcpResponseBody(protocolMismatchResponse);
      expect(protocolMismatchPayload.error?.code).toBe(-32020);
    });

    it("Case 5: Mcp-Param-project accepts plain ASCII and =?base64?...?= UTF-8 sentinels, and rejects missing/mismatched with -32020", async () => {
      const { executionContext } = createMockExecutionContext();

      // Plain ASCII matching project parameter
      const plainResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "repo_file",
          projectHeader: "ExampleProject",
          requestId: "param-plain-1",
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
      expect(plainResponse.status).toBe(200);
      const plainPayload = await parseMcpResponseBody(plainResponse);
      expect(plainPayload.result?.resultType).toBe("complete");

      // Non-ASCII Vietnamese UTF-8 encoded via =?base64?...?=
      const vietnameseProject = "Dự án ExampleProject";
      const vietnameseResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "repo_file",
          projectHeader: encodeBase64ParameterSentinel(vietnameseProject),
          requestId: "param-vietnamese-1",
          parameters: {
            name: "repo_file",
            arguments: {
              action: "get_content",
              project: vietnameseProject,
              repositoryId: "repo-1",
              path: "/README.md",
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(vietnameseResponse.status).toBe(200);
      const vietnamesePayload = await parseMcpResponseBody(vietnameseResponse);
      expect(vietnamesePayload.result?.resultType).toBe("complete");

      // Leading/trailing whitespace & literal =?base64? prefix via sentinel encoding
      for (const boundaryProjectValue of [" MyProject ", "=?base64?literal?="]) {
        const boundaryResponse = await mcpServerWorker.fetch(
          createMcpPostRequest({
            accessToken: readAccessToken,
            method: "tools/call",
            toolNameHeader: "repo_file",
            projectHeader: encodeBase64ParameterSentinel(boundaryProjectValue),
            requestId: `param-boundary-${boundaryProjectValue}`,
            parameters: {
              name: "repo_file",
              arguments: {
                action: "get_content",
                project: boundaryProjectValue,
                repositoryId: "repo-1",
                path: "/README.md",
              },
            },
          }),
          mcpWorkerEnvironment,
          executionContext,
        );
        expect(boundaryResponse.status).toBe(200);
      }

      // Missing Mcp-Param-project header when body supplies project
      const missingHeaderResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "repo_file",
          requestId: "param-missing-1",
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
      expect(missingHeaderResponse.status).toBe(400);
      expect((await parseMcpResponseBody(missingHeaderResponse)).error?.code).toBe(-32020);

      // Mismatched Mcp-Param-project header
      const mismatchResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "repo_file",
          projectHeader: "OtherProject",
          requestId: "param-mismatch-1",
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
      expect(mismatchResponse.status).toBe(400);
      expect((await parseMcpResponseBody(mismatchResponse)).error?.code).toBe(-32020);

      // Malformed Base64 sentinel padding
      const malformedBase64Response = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "repo_file",
          projectHeader: "=?base64?***not-valid-base64***?=",
          requestId: "param-bad-base64",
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
      expect(malformedBase64Response.status).toBe(400);
      expect((await parseMcpResponseBody(malformedBase64Response)).error?.code).toBe(-32020);
    });

    it("Case 6: Missing required _meta keys returns 400 Bad Request with JSON-RPC -32602", async () => {
      const { executionContext } = createMockExecutionContext();

      // Omit entire _meta
      const omittedMetaResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          omitMeta: true,
          requestId: "missing-meta-1",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(omittedMetaResponse.status).toBe(400);
      expect((await parseMcpResponseBody(omittedMetaResponse)).error?.code).toBe(-32602);

      // Omit clientCapabilities inside _meta
      const missingCapabilitiesRequest = createMcpPostRequest({
        accessToken: readAccessToken,
        method: "tools/list",
        requestId: "missing-capabilities-1",
        rawBody: JSON.stringify({
          jsonrpc: "2.0",
          id: "missing-capabilities-1",
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            },
          },
        }),
      });
      const missingCapabilitiesResponse = await mcpServerWorker.fetch(missingCapabilitiesRequest, mcpWorkerEnvironment, executionContext);
      expect(missingCapabilitiesResponse.status).toBe(400);
      expect((await parseMcpResponseBody(missingCapabilitiesResponse)).error?.code).toBe(-32602);

      // Omit protocolVersion inside _meta while keeping clientCapabilities
      const missingProtocolVersionRequest = createMcpPostRequest({
        accessToken: readAccessToken,
        method: "tools/list",
        requestId: "missing-protocol-version-1",
        rawBody: JSON.stringify({
          jsonrpc: "2.0",
          id: "missing-protocol-version-1",
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      });
      const missingProtocolVersionResponse = await mcpServerWorker.fetch(missingProtocolVersionRequest, mcpWorkerEnvironment, executionContext);
      expect(missingProtocolVersionResponse.status).toBe(400);
      expect((await parseMcpResponseBody(missingProtocolVersionResponse)).error?.code).toBe(-32602);
    });

    it("Case 7: Unsupported protocol version (2025-11-25) returns 400 with -32022 and data.supported", async () => {
      const { executionContext } = createMockExecutionContext();
      const response = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "server/discover",
          protocolVersion: "2025-11-25",
          requestId: "unsupported-version-1",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );

      expect(response.status).toBe(400);
      const payload = await parseMcpResponseBody(response);
      expect(payload.error?.code).toBe(-32022);
      expect(payload.error?.data?.supported).toEqual(["2026-07-28"]);
    });

    it("Case 8: Legacy 2025-11-25 initialize request succeeds via backward-compatible stateless lane without Mcp-Session-Id", async () => {
      const { executionContext } = createMockExecutionContext();
      const response = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          omitProtocolVersionHeader: true,
          omitMcpMethodHeader: true,
          rawBody: JSON.stringify({
            jsonrpc: "2.0",
            id: "legacy-init-1",
            method: "initialize",
            params: {
              protocolVersion: "2025-11-25",
              capabilities: {},
              clientInfo: { name: "LegacyClient", version: "1.0.0" },
            },
          }),
        }),
        mcpWorkerEnvironment,
        executionContext,
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("mcp-session-id")).toBeNull();
      const payload = await parseMcpResponseBody(response);
      expect(payload.result?.protocolVersion).toBe("2025-11-25");
      expect(payload.result?.resultType).toBeUndefined();
    });

    it("Case 9: Unknown RPC method (foo/bar) returns 404 Not Found with JSON-RPC -32601", async () => {
      const { executionContext } = createMockExecutionContext();
      const response = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "foo/bar",
          requestId: "unknown-method-1",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );

      expect(response.status).toBe(404);
      const payload = await parseMcpResponseBody(response);
      expect(payload.error?.code).toBe(-32601);
    });

    it("Case 10: Missing elicitation capability returns 400 -32021 with requiredCapabilities; declared capability completes MRTR flow via createMcpHandler", async () => {
      const stateCodec = createRequestStateCodec<{ step: number; project: string }>({
        key: TEST_REQUEST_STATE_SECRET,
        ttlSeconds: 300,
      });

      const confirmationSchema = z.object({
        approved: z.boolean(),
        reason: z.string().optional(),
      });

      const multiRoundTripHandler = createMcpHandler(
        () => {
          const server = new McpServer(
            { name: "MRTR Test Server", version: "1.0.0" },
            {
              requestState: {
                verify: stateCodec.verify,
              },
            },
          );

          server.registerTool(
            "confirm_deployment",
            {
              title: "Confirm Deployment",
              description: "Requests interactive elicitation confirmation before deploying.",
              inputSchema: z.object({
                project: z.string(),
              }),
            },
            async (toolArguments, handlerContext) => {
              const elicitedConfirmation = acceptedContent(handlerContext.mcpReq.inputResponses, "confirm", confirmationSchema);
              const existingState = handlerContext.mcpReq.requestState<{ step: number; project: string }>();

              if (!elicitedConfirmation?.approved || !existingState) {
                const sealedState = await stateCodec.mint({ step: 1, project: toolArguments.project }, handlerContext);
                return inputRequired({
                  requestState: sealedState,
                  inputRequests: {
                    confirm: inputRequired.elicit({
                      message: `Approve deployment for ${toolArguments.project}?`,
                      requestedSchema: confirmationSchema,
                    }),
                  },
                });
              }

              return {
                content: [
                  {
                    type: "text",
                    text: `Deployed ${existingState.project} (step=${existingState.step}, reason=${elicitedConfirmation.reason ?? "none"})`,
                  },
                ],
              };
            },
          );

          return server;
        },
        {
          route: "/mcp",
          legacy: "reject",
          allowedHostnames: ["localhost"],
          allowedOriginHostnames: ["localhost"],
        },
      );

      // Step A: Client omits `elicitation` capability -> 400 -32021 with requiredCapabilities
      const missingCapabilityResponse = await multiRoundTripHandler.fetch(
        createMcpPostRequest({
          method: "tools/call",
          toolNameHeader: "confirm_deployment",
          requestId: "mrtr-missing-cap",
          clientCapabilities: {},
          parameters: {
            name: "confirm_deployment",
            arguments: { project: "ExampleProject" },
          },
        }),
      );
      expect(missingCapabilityResponse.status).toBe(400);
      const missingCapabilityPayload = await parseMcpResponseBody(missingCapabilityResponse);
      expect(missingCapabilityPayload.error?.code).toBe(-32021);
      expect(missingCapabilityPayload.error?.data?.requiredCapabilities).toBeDefined();

      // Step B: Client declares `elicitation` capability -> 200 resultType: "input_required" with signed requestState
      const inputRequiredResponse = await multiRoundTripHandler.fetch(
        createMcpPostRequest({
          method: "tools/call",
          toolNameHeader: "confirm_deployment",
          requestId: "mrtr-round-1",
          clientCapabilities: { elicitation: { form: {} } },
          parameters: {
            name: "confirm_deployment",
            arguments: { project: "ExampleProject" },
          },
        }),
      );
      expect(inputRequiredResponse.status).toBe(200);
      const inputRequiredPayload = await parseMcpResponseBody(inputRequiredResponse);
      expect(inputRequiredPayload.result?.resultType).toBe("input_required");
      expect(inputRequiredPayload.result?.inputRequests).toBeDefined();
      const issuedRequestState = String(inputRequiredPayload.result?.requestState ?? "");
      expect(issuedRequestState.startsWith("v1.")).toBe(true);

      // Step C: Tampered requestState is rejected fail-closed with -32602
      const tamperedResponse = await multiRoundTripHandler.fetch(
        createMcpPostRequest({
          method: "tools/call",
          toolNameHeader: "confirm_deployment",
          requestId: "mrtr-tampered",
          clientCapabilities: { elicitation: { form: {} } },
          parameters: {
            name: "confirm_deployment",
            arguments: { project: "ExampleProject" },
            requestState: `${issuedRequestState}tampered`,
            inputResponses: {
              confirm: {
                action: "accept",
                content: { approved: true, reason: "tampered" },
              },
            },
          },
        }),
      );
      expect(tamperedResponse.status).toBe(200);
      const tamperedPayload = await parseMcpResponseBody(tamperedResponse);
      expect(tamperedPayload.error?.code).toBe(-32602);
      expect(tamperedPayload.error?.message).toBe("Invalid or expired requestState");
      expect((tamperedPayload.error?.data as { reason?: string } | undefined)?.reason).toBe("invalid_request_state");

      // Step D: Valid round 2 echo with inputResponses + signed requestState completes
      const completedResponse = await multiRoundTripHandler.fetch(
        createMcpPostRequest({
          method: "tools/call",
          toolNameHeader: "confirm_deployment",
          requestId: "mrtr-round-2",
          clientCapabilities: { elicitation: { form: {} } },
          parameters: {
            name: "confirm_deployment",
            arguments: { project: "ExampleProject" },
            requestState: issuedRequestState,
            inputResponses: {
              confirm: {
                action: "accept",
                content: { approved: true, reason: "LGTM" },
              },
            },
          },
        }),
      );
      expect(completedResponse.status).toBe(200);
      const completedPayload = await parseMcpResponseBody(completedResponse);
      expect(completedPayload.result?.resultType).toBe("complete");
      const content = completedPayload.result?.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toContain("Deployed ExampleProject (step=1, reason=LGTM)");
    });

    it("Case 11: GET /mcp and DELETE /mcp return 405 without Mcp-Session-Id, and GET /sse returns 404", async () => {
      const { executionContext } = createMockExecutionContext();

      const getResponse = await mcpServerWorker.fetch(
        new Request(DEFAULT_MCP_RESOURCE_URL, {
          method: "GET",
          headers: {
            Host: "localhost:8787",
            Authorization: `Bearer ${readAccessToken}`,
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
            Host: "localhost:8787",
            Authorization: `Bearer ${readAccessToken}`,
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(deleteResponse.status).toBe(405);
      expect(deleteResponse.headers.get("mcp-session-id")).toBeNull();

      const sseResponse = await mcpServerWorker.fetch(
        new Request("http://localhost:8787/sse", {
          method: "GET",
          headers: {
            Host: "localhost:8787",
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(sseResponse.status).toBe(404);
    });

    it("Case 12: POST /mcp with Content-Type: text/plain returns 415 Unsupported Media Type", async () => {
      const { executionContext } = createMockExecutionContext();
      const response = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          contentType: "text/plain",
          rawBody: "plain-text-body",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );

      expect(response.status).toBe(415);
    });

    it("Case 13: Invalid Origin and invalid Host return 403, OPTIONS /mcp enforces strict non-wildcard CORS, and MCP_CORS_ORIGIN takes precedence", async () => {
      const { executionContext } = createMockExecutionContext();

      // Untrusted Origin on POST /mcp
      const untrustedOriginResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          originHeader: "https://untrusted.example",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(untrustedOriginResponse.status).toBe(403);
      expect(untrustedOriginResponse.headers.get("access-control-allow-origin")).not.toBe("*");

      // Untrusted Origin on OPTIONS /mcp preflight must also be rejected with 403 before OAuthResourceServer
      const untrustedOriginPreflightResponse = await mcpServerWorker.fetch(
        new Request(DEFAULT_MCP_RESOURCE_URL, {
          method: "OPTIONS",
          headers: {
            Host: "localhost:8787",
            Origin: "https://untrusted.example",
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(untrustedOriginPreflightResponse.status).toBe(403);
      expect(untrustedOriginPreflightResponse.headers.get("access-control-allow-origin")).not.toBe("*");

      // Opaque Origin: null
      const nullOriginResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          originHeader: "null",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(nullOriginResponse.status).toBe(403);

      // Invalid Host header
      const invalidHostResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          hostHeader: "evil.example:8787",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(invalidHostResponse.status).toBe(403);

      // Wildcard "*" inside MCP_ALLOWED_ORIGIN_HOSTNAMES must be stripped and rejected
      const wildcardStrippedEnvironment: McpWorkerEnvironment = {
        ...mcpWorkerEnvironment,
        DB: new MockD1Database(),
        MCP_ALLOWED_ORIGIN_HOSTNAMES: "*",
      };
      const wildcardAttemptResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          originHeader: "https://attacker.example",
        }),
        wildcardStrippedEnvironment,
        executionContext,
      );
      expect(wildcardAttemptResponse.status).toBe(403);

      // Strict OPTIONS /mcp preflight headers (no GET/DELETE, no mcp-session-id, never "*")
      const preflightResponse = await mcpServerWorker.fetch(
        new Request(DEFAULT_MCP_RESOURCE_URL, {
          method: "OPTIONS",
          headers: {
            Host: "localhost:8787",
            Origin: "http://localhost:3000",
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect([200, 204]).toContain(preflightResponse.status);
      expect(preflightResponse.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
      expect(preflightResponse.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
      expect(preflightResponse.headers.get("access-control-allow-headers")?.toLowerCase()).not.toContain("mcp-session-id");
      expect(preflightResponse.headers.get("access-control-expose-headers")).toBe("");
      expect(preflightResponse.headers.get("vary")).toContain("Origin");

      // MCP_CORS_ORIGIN precedence over MCP_ALLOWED_ORIGIN_HOSTNAMES
      const corsPrecedenceEnvironment: McpWorkerEnvironment = {
        ...mcpWorkerEnvironment,
        DB: new MockD1Database(),
        MCP_CORS_ORIGIN: "https://console.example.com",
        MCP_ALLOWED_ORIGIN_HOSTNAMES: "preview.example.com",
      };
      const precedencePreflightResponse = await mcpServerWorker.fetch(
        new Request(DEFAULT_MCP_RESOURCE_URL, {
          method: "OPTIONS",
          headers: {
            Host: "localhost:8787",
            Origin: "https://preview.example.com",
          },
        }),
        corsPrecedenceEnvironment,
        executionContext,
      );
      expect([200, 204]).toContain(precedencePreflightResponse.status);
      expect(precedencePreflightResponse.headers.get("access-control-allow-origin")).toBe("https://console.example.com");
      expect(precedencePreflightResponse.headers.get("vary")).toContain("Origin");
    });

    it("Case 14: Unauthenticated, malformed, or wrong-audience Bearer tokens return 401 with WWW-Authenticate resource_metadata", async () => {
      const { executionContext } = createMockExecutionContext();

      // Missing Authorization header
      const unauthenticatedResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          method: "server/discover",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(unauthenticatedResponse.status).toBe(401);
      const authenticateHeader = unauthenticatedResponse.headers.get("www-authenticate") ?? "";
      expect(authenticateHeader).toContain("Bearer");
      expect(authenticateHeader).toContain("resource_metadata=");
      expect(authenticateHeader).toContain("/.well-known/oauth-protected-resource/mcp");

      // Invalid Bearer token
      const invalidTokenResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: "invalid-bearer-token-value",
          method: "server/discover",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(invalidTokenResponse.status).toBe(401);
      expect(invalidTokenResponse.headers.get("www-authenticate")).toContain("resource_metadata=");

      // Valid token minted for a different resource audience
      const secondaryResourceUrl = "http://localhost:8787/other-mcp";
      const foreignAuthEnvironment = createAuthWorkerEnvironment({
        MCP_RESOURCE_URL: secondaryResourceUrl,
      });
      const foreignAuthEntrypoint = new AuthServerEntrypointClass(createMockExecutionContext().executionContext, foreignAuthEnvironment);
      const foreignTokenResult = await issueOAuthTokenViaConsentFlow({
        authServerEntrypoint: foreignAuthEntrypoint,
        resourceUrl: secondaryResourceUrl,
        scopes: ["mcp:read"],
      });

      const wrongAudienceResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: foreignTokenResult.accessToken,
          method: "server/discover",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(wrongAudienceResponse.status).toBe(401);
    });

    it("Case 15: Step-up scope checks return 403 insufficient_scope for mcp:write and mcp:read, while mcp:write implies mcp:read", async () => {
      const { executionContext } = createMockExecutionContext();

      // (a) Token with mcp:read calling *_write returns 403 insufficient_scope with scope="mcp:write"
      const insufficientWriteResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "wit_work_item_write",
          requestId: "stepup-write-1",
          parameters: {
            name: "wit_work_item_write",
            arguments: {
              action: "create",
              project: "ExampleProject",
              title: "Blocked write",
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(insufficientWriteResponse.status).toBe(403);
      const writeChallenge = insufficientWriteResponse.headers.get("www-authenticate") ?? "";
      expect(writeChallenge).toContain('error="insufficient_scope"');
      expect(writeChallenge).toContain('scope="mcp:write"');
      expect(writeChallenge).toContain("resource_metadata=");

      // (b) Token lacking mcp:read (e.g., offline_access only) calling tools/list returns 403 insufficient_scope with scope="mcp:read"
      const offlineOnlyToken = await issueOAuthTokenViaConsentFlow({
        authServerEntrypoint,
        scopes: ["offline_access"],
      });
      const insufficientReadResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: offlineOnlyToken.accessToken,
          method: "tools/list",
          requestId: "stepup-read-1",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(insufficientReadResponse.status).toBe(403);
      const readChallenge = insufficientReadResponse.headers.get("www-authenticate") ?? "";
      expect(readChallenge).toContain('error="insufficient_scope"');
      expect(readChallenge).toContain('scope="mcp:read"');

      // (c) Token with mcp:write calling read tool core_list_projects and action_get_status succeeds (200 OK)
      const writeImpliesReadProjects = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: writeAccessToken,
          method: "tools/call",
          toolNameHeader: "core_list_projects",
          requestId: "hierarchy-read-projects",
          parameters: {
            name: "core_list_projects",
            arguments: {},
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(writeImpliesReadProjects.status).toBe(200);
      expect((await parseMcpResponseBody(writeImpliesReadProjects)).result?.resultType).toBe("complete");

      const writeImpliesReadStatus = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: writeAccessToken,
          method: "tools/call",
          toolNameHeader: "action_get_status",
          requestId: "hierarchy-read-status",
          parameters: {
            name: "action_get_status",
            arguments: { tracingToken: "act_0000000000000000" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(writeImpliesReadStatus.status).toBe(200);
      const statusPayload = await parseMcpResponseBody(writeImpliesReadStatus);
      expect(statusPayload.result?.resultType).toBe("complete");
      expect(statusPayload.result?.isError).toBe(true);
    });
  });

  describe("RFC 9728 Protected Resource Metadata, JSON-RPC Boundaries, 413 Limits & JSON Schema 2020-12 Zod", () => {
    it("serves RFC 9728 metadata at /.well-known/oauth-protected-resource/mcp without offline_access", async () => {
      const { executionContext } = createMockExecutionContext();

      const canonicalMetadataResponse = await mcpServerWorker.fetch(
        new Request("http://localhost:8787/.well-known/oauth-protected-resource/mcp", {
          method: "GET",
          headers: { Host: "localhost:8787" },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(canonicalMetadataResponse.status).toBe(200);
      const metadata = (await canonicalMetadataResponse.json()) as Record<string, unknown>;
      expect(metadata.resource).toBe(DEFAULT_MCP_RESOURCE_URL);
      expect(metadata.authorization_servers).toEqual([DEFAULT_OAUTH_ISSUER_URL]);
      expect(metadata.scopes_supported).toEqual(["mcp:read"]);
      expect(metadata.scopes_supported).not.toContain("offline_access");
      expect(metadata.bearer_methods_supported).toEqual(["header"]);

      // Non-canonical root path returns 404 when MCP_RESOURCE_URL has /mcp path
      const nonCanonicalResponse = await mcpServerWorker.fetch(
        new Request("http://localhost:8787/.well-known/oauth-protected-resource", {
          method: "GET",
          headers: { Host: "localhost:8787" },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(nonCanonicalResponse.status).toBe(404);
    });

    it("enforces JSON-RPC -32700 parse error, -32600 invalid request (id: null, batch array), and echoes id: 0", async () => {
      const { executionContext } = createMockExecutionContext();

      // Malformed JSON -> 400 -32700
      const malformedResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          omitMcpMethodHeader: true,
          omitProtocolVersionHeader: true,
          rawBody: "{ invalid json",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(malformedResponse.status).toBe(400);
      expect((await parseMcpResponseBody(malformedResponse)).error?.code).toBe(-32700);

      // id: null -> 400 -32600
      const nullIdResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "server/discover",
          requestId: null,
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(nullIdResponse.status).toBe(400);
      expect((await parseMcpResponseBody(nullIdResponse)).error?.code).toBe(-32600);

      // Batch array -> 400 -32600
      const batchResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "server/discover",
          rawBody: JSON.stringify([
            {
              jsonrpc: "2.0",
              id: "batch-1",
              method: "server/discover",
              params: {
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": {},
                },
              },
            },
          ]),
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(batchResponse.status).toBe(400);
      expect((await parseMcpResponseBody(batchResponse)).error?.code).toBe(-32600);

      // Numeric id: 0 -> 200 and echoes id: 0
      const zeroIdResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "server/discover",
          requestId: 0,
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(zeroIdResponse.status).toBe(200);
      expect((await parseMcpResponseBody(zeroIdResponse)).id).toBe(0);
    });

    it("returns 413 Payload Too Large when POST /mcp body exceeds 4 MiB", async () => {
      const { executionContext } = createMockExecutionContext();
      const oversizedPayload = JSON.stringify({
        jsonrpc: "2.0",
        id: "oversized-1",
        method: "tools/call",
        params: {
          name: "core_list_projects",
          arguments: {},
          padding: "x".repeat(4_200_000),
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      });

      const oversizedResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "core_list_projects",
          rawBody: oversizedPayload,
        }),
        mcpWorkerEnvironment,
        executionContext,
      );

      expect(oversizedResponse.status).toBe(413);
    });

    it("enforces JSON Schema 2020-12 Zod constraints (integer rejects floats, strict rejects unknown keys, open fields object allowed)", async () => {
      const { executionContext } = createMockExecutionContext();

      // Float passed to integer field `top` -> validation error (isError: true in callTool result or -32602)
      const floatResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "core_list_projects",
          requestId: "zod-float-1",
          parameters: {
            name: "core_list_projects",
            arguments: { top: 1.5 },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const floatPayload = await parseMcpResponseBody(floatResponse);
      expect(floatPayload.error?.code === -32602 || floatPayload.result?.isError === true).toBe(true);

      // Extra unknown property rejected by additionalProperties: false (.strict())
      const extraPropertyResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "core_list_projects",
          requestId: "zod-strict-1",
          parameters: {
            name: "core_list_projects",
            arguments: { unexpectedProperty: "boom" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const extraPropertyPayload = await parseMcpResponseBody(extraPropertyResponse);
      expect(extraPropertyPayload.error?.code === -32602 || extraPropertyPayload.result?.isError === true).toBe(true);

      // wit_work_item_write.fields allows custom Azure DevOps fields
      const openFieldsResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: writeAccessToken,
          method: "tools/call",
          toolNameHeader: "wit_work_item_write",
          requestId: "zod-open-fields-1",
          parameters: {
            name: "wit_work_item_write",
            arguments: {
              action: "create",
              project: "ExampleProject",
              title: "Custom field work item",
              fields: {
                "Custom.StoryPoints": 5,
              },
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(openFieldsResponse.status).toBe(200);
      const openFieldsPayload = await parseMcpResponseBody(openFieldsResponse);
      expect(openFieldsPayload.result?.resultType).toBe("complete");
      expect(Boolean(openFieldsPayload.result?.isError)).toBe(false);
    });

    it("serves public health check, PNG/JPEG logos, landing page, and public OPTIONS cleanly", async () => {
      const { executionContext } = createMockExecutionContext();

      const healthResponse = await mcpServerWorker.fetch(new Request("http://localhost:8787/healthz"), mcpWorkerEnvironment, executionContext);
      expect(healthResponse.status).toBe(200);
      expect(await healthResponse.text()).toBe("ok");

      const pngResponse = await mcpServerWorker.fetch(new Request("http://localhost:8787/logo.png"), mcpWorkerEnvironment, executionContext);
      expect(pngResponse.status).toBe(200);
      expect(pngResponse.headers.get("content-type")).toBe("image/png");

      const jpegResponse = await mcpServerWorker.fetch(new Request("http://localhost:8787/logo.jpg"), mcpWorkerEnvironment, executionContext);
      expect(jpegResponse.status).toBe(200);
      expect(jpegResponse.headers.get("content-type")).toBe("image/jpeg");

      const landingResponse = await mcpServerWorker.fetch(
        new Request("http://localhost:8787/", {
          headers: { Accept: "text/html" },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(landingResponse.status).toBe(200);
      expect(await landingResponse.text()).toContain("Azure DevOps MCP");
    });
  });

  describe("Tier 4 Real-World E2E Scenarios", () => {
    it("Scenario 1 & 2: Full client discovery, read workflow, step-up 403, HITL staging, Telegram webhook approval, and action_get_status polling", async () => {
      const { executionContext } = createMockExecutionContext();

      // 1. Client discovers RFC 9728 protected resource metadata -> RFC 8414 authorization server metadata
      const protectedResourceResponse = await mcpServerWorker.fetch(
        new Request("http://localhost:8787/.well-known/oauth-protected-resource/mcp", {
          headers: { Host: "localhost:8787" },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(protectedResourceResponse.status).toBe(200);
      const protectedResourceMetadata = (await protectedResourceResponse.json()) as {
        resource: string;
        authorization_servers: string[];
      };

      const authorizationServerMetadataResponse = await authServerEntrypoint.fetch(new Request(`${protectedResourceMetadata.authorization_servers[0]}/.well-known/oauth-authorization-server`));
      expect(authorizationServerMetadataResponse.status).toBe(200);
      const authorizationServerMetadata = (await authorizationServerMetadataResponse.json()) as {
        client_id_metadata_document_supported: boolean;
        registration_endpoint?: string;
      };
      expect(authorizationServerMetadata.client_id_metadata_document_supported).toBe(true);
      expect(authorizationServerMetadata.registration_endpoint).toBeUndefined();

      // 2. Client obtains mcp:read token via CIMD + PKCE consent and runs server/discover + core_list_projects + repo_file
      const readToken = await issueOAuthTokenViaConsentFlow({
        authServerEntrypoint,
        scopes: ["mcp:read"],
        redirectUri: DEFAULT_CLIENT_REDIRECT_URL,
      });

      const discoverResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readToken.accessToken,
          method: "server/discover",
          requestId: "e2e-discover",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(discoverResponse.status).toBe(200);

      const repositoryFileResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readToken.accessToken,
          method: "tools/call",
          toolNameHeader: "repo_file",
          projectHeader: "ExampleProject",
          requestId: "e2e-repo-file",
          parameters: {
            name: "repo_file",
            arguments: {
              action: "get_content",
              project: "ExampleProject",
              repositoryId: "repo-1",
              path: "/src/index.ts",
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(repositoryFileResponse.status).toBe(200);

      // 3. Client attempts wit_work_item_write with mcp:read -> receives 403 insufficient_scope
      const blockedWriteResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readToken.accessToken,
          method: "tools/call",
          toolNameHeader: "wit_work_item_write",
          requestId: "e2e-write-blocked",
          parameters: {
            name: "wit_work_item_write",
            arguments: {
              action: "create",
              project: "ExampleProject",
              title: "Implement MCP 2026-07-28",
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(blockedWriteResponse.status).toBe(403);
      expect(blockedWriteResponse.headers.get("www-authenticate")).toContain('scope="mcp:write"');

      // 4. Client steps up to mcp:write and stages write action -> Hold + act_<16-hex>
      const writeToken = await issueOAuthTokenViaConsentFlow({
        authServerEntrypoint,
        scopes: ["mcp:write"],
      });

      const stagedWriteResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: writeToken.accessToken,
          method: "tools/call",
          toolNameHeader: "wit_work_item_write",
          requestId: "e2e-write-stage",
          parameters: {
            name: "wit_work_item_write",
            arguments: {
              action: "create",
              project: "ExampleProject",
              title: "Implement MCP 2026-07-28",
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(stagedWriteResponse.status).toBe(200);
      const stagedWritePayload = await parseMcpResponseBody(stagedWriteResponse);
      const stagedText = ((stagedWritePayload.result?.content as Array<{ text: string }>)[0] ?? { text: "" }).text;
      const actionTokenMatch = stagedText.match(/act_[0-9a-f]{16}/);
      expect(actionTokenMatch).not.toBeNull();
      const tracingToken = actionTokenMatch![0];

      // 5. Client polls action_get_status -> sees Hold
      const holdStatusResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readToken.accessToken,
          method: "tools/call",
          toolNameHeader: "action_get_status",
          requestId: "e2e-poll-hold",
          parameters: {
            name: "action_get_status",
            arguments: { tracingToken },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(holdStatusResponse.status).toBe(200);
      const holdStatusPayload = await parseMcpResponseBody(holdStatusResponse);
      expect(Boolean(holdStatusPayload.result?.isError)).toBe(false);
      expect(((holdStatusPayload.result?.content as Array<{ text: string }>)[0] ?? { text: "" }).text).toContain('"status": "Hold"');

      // 6. Operator taps Approve in Telegram via signed webhook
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

      // 7. Client polls action_get_status -> receives Approved + created work item payload
      const approvedStatusResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readToken.accessToken,
          method: "tools/call",
          toolNameHeader: "action_get_status",
          requestId: "e2e-poll-approved",
          parameters: {
            name: "action_get_status",
            arguments: { tracingToken },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(approvedStatusResponse.status).toBe(200);
      const approvedStatusPayload = await parseMcpResponseBody(approvedStatusResponse);
      expect(Boolean(approvedStatusPayload.result?.isError)).toBe(false);
      const approvedText = ((approvedStatusPayload.result?.content as Array<{ text: string }>)[0] ?? { text: "" }).text;
      expect(approvedText).toContain('"status": "Approved"');
      expect(approvedText).toContain("77701");
    });
  });

  describe("Tier 5 Adversarial Transport, CORS, Header, AuthContext & Full Tool E2E Coverage", () => {
    it("enforces strict non-wildcard CORS on 401, 403 insufficient_scope, and 200 responses, plus exact MCP_CORS_ORIGIN scheme/port matching", async () => {
      const { executionContext } = createMockExecutionContext();
      const strictCorsEnvironment: McpWorkerEnvironment = {
        ...mcpWorkerEnvironment,
        DB: new MockD1Database(),
        MCP_CORS_ORIGIN: "https://console.example.com",
      };

      // 401 with allowed localhost Origin must enforce MCP_CORS_ORIGIN and strict methods/headers
      const unauthorizedResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          method: "server/discover",
          originHeader: "http://localhost:3000",
        }),
        strictCorsEnvironment,
        executionContext,
      );
      expect(unauthorizedResponse.status).toBe(401);
      expect(unauthorizedResponse.headers.get("access-control-allow-origin")).toBe("https://console.example.com");
      expect(unauthorizedResponse.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
      expect(unauthorizedResponse.headers.get("access-control-allow-headers")).not.toContain("*");
      expect(unauthorizedResponse.headers.get("access-control-expose-headers")).toBe("");
      expect(unauthorizedResponse.headers.get("vary")).toContain("Origin");

      // 403 insufficient_scope with allowed Origin must also enforce MCP_CORS_ORIGIN and strict methods/headers
      const insufficientResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "wit_work_item_write",
          originHeader: "http://localhost:3000",
          parameters: {
            name: "wit_work_item_write",
            arguments: { action: "create", project: "ExampleProject", title: "Denied" },
          },
        }),
        strictCorsEnvironment,
        executionContext,
      );
      expect(insufficientResponse.status).toBe(403);
      expect(insufficientResponse.headers.get("access-control-allow-origin")).toBe("https://console.example.com");
      expect(insufficientResponse.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
      expect(insufficientResponse.headers.get("access-control-allow-headers")).not.toContain("*");
      expect(insufficientResponse.headers.get("access-control-expose-headers")).toBe("");

      // 200 OK with exact configured MCP_CORS_ORIGIN keeps exposeHeaders clean
      const exactCorsOriginResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "server/discover",
          originHeader: "https://console.example.com",
        }),
        strictCorsEnvironment,
        executionContext,
      );
      expect(exactCorsOriginResponse.status).toBe(200);
      expect(exactCorsOriginResponse.headers.get("access-control-allow-origin")).toBe("https://console.example.com");
      expect(exactCorsOriginResponse.headers.get("access-control-expose-headers")).toBe("");

      // Scheme downgrade (http://console.example.com) and port mismatch (https://console.example.com:8443) must be rejected with 403
      for (const mismatchedOrigin of ["http://console.example.com", "https://console.example.com:8443"]) {
        const mismatchedResponse = await mcpServerWorker.fetch(
          createMcpPostRequest({
            accessToken: readAccessToken,
            method: "server/discover",
            originHeader: mismatchedOrigin,
          }),
          strictCorsEnvironment,
          executionContext,
        );
        expect(mismatchedResponse.status).toBe(403);
      }

      // Same-host configuration: MCP_RESOURCE_URL and MCP_CORS_ORIGIN share console.example.com (with and without MCP_ALLOWED_ORIGIN_HOSTNAMES)
      const sameHostAuthEnvironment = createAuthWorkerEnvironment({
        MCP_RESOURCE_URL: "https://console.example.com/mcp",
      });
      const sameHostAuthEntrypoint = new AuthServerEntrypointClass(createMockExecutionContext().executionContext, sameHostAuthEnvironment);
      const sameHostToken = await issueOAuthTokenViaConsentFlow({
        authServerEntrypoint: sameHostAuthEntrypoint,
        resourceUrl: "https://console.example.com/mcp",
        scopes: ["mcp:read"],
      });

      for (const allowedOriginHostnames of [undefined, "console.example.com"]) {
        const sameHostEnvironment: McpWorkerEnvironment = {
          ...createMcpWorkerEnvironment(sameHostAuthEntrypoint, {
            MCP_RESOURCE_URL: "https://console.example.com/mcp",
            MCP_ALLOWED_HOSTNAMES: "console.example.com",
            MCP_ALLOWED_ORIGIN_HOSTNAMES: allowedOriginHostnames,
            MCP_CORS_ORIGIN: "https://console.example.com",
          }),
        };

        const validSameHostResponse = await mcpServerWorker.fetch(
          createMcpPostRequest({
            requestUrl: "https://console.example.com/mcp",
            hostHeader: "console.example.com",
            accessToken: sameHostToken.accessToken,
            method: "server/discover",
            originHeader: "https://console.example.com",
          }),
          sameHostEnvironment,
          executionContext,
        );
        expect(validSameHostResponse.status).toBe(200);
        expect(validSameHostResponse.headers.get("access-control-allow-origin")).toBe("https://console.example.com");

        for (const downgradedOrigin of ["http://console.example.com", "https://console.example.com:8443"]) {
          const downgradedPostResponse = await mcpServerWorker.fetch(
            createMcpPostRequest({
              requestUrl: "https://console.example.com/mcp",
              hostHeader: "console.example.com",
              accessToken: sameHostToken.accessToken,
              method: "server/discover",
              originHeader: downgradedOrigin,
            }),
            sameHostEnvironment,
            executionContext,
          );
          expect(downgradedPostResponse.status).toBe(403);

          const downgradedPreflightResponse = await mcpServerWorker.fetch(
            new Request("https://console.example.com/mcp", {
              method: "OPTIONS",
              headers: {
                Host: "console.example.com",
                Origin: downgradedOrigin,
              },
            }),
            sameHostEnvironment,
            executionContext,
          );
          expect(downgradedPreflightResponse.status).toBe(403);
        }
      }

      // When MCP_CORS_ORIGIN is unset, MCP_RESOURCE_URL still enforces exact scheme+host+port on Origin
      const unsetCorsSameHostEnvironment: McpWorkerEnvironment = {
        ...createMcpWorkerEnvironment(sameHostAuthEntrypoint, {
          MCP_RESOURCE_URL: "https://console.example.com/mcp",
          MCP_ALLOWED_HOSTNAMES: "console.example.com",
          MCP_ALLOWED_ORIGIN_HOSTNAMES: undefined,
          MCP_CORS_ORIGIN: undefined,
        }),
      };
      expect(
        (
          await mcpServerWorker.fetch(
            createMcpPostRequest({
              requestUrl: "https://console.example.com/mcp",
              hostHeader: "console.example.com",
              accessToken: sameHostToken.accessToken,
              method: "server/discover",
              originHeader: "https://console.example.com",
            }),
            unsetCorsSameHostEnvironment,
            executionContext,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await mcpServerWorker.fetch(
            createMcpPostRequest({
              requestUrl: "https://console.example.com/mcp",
              hostHeader: "console.example.com",
              accessToken: sameHostToken.accessToken,
              method: "server/discover",
              originHeader: "http://console.example.com",
            }),
            unsetCorsSameHostEnvironment,
            executionContext,
          )
        ).status,
      ).toBe(403);

      // Multi-origin MCP_CORS_ORIGIN and non-localhost allowed Origin echo when MCP_CORS_ORIGIN is unset
      const multiOriginEnvironment: McpWorkerEnvironment = {
        ...mcpWorkerEnvironment,
        DB: new MockD1Database(),
        MCP_CORS_ORIGIN: "https://one.example.com, https://two.example.com",
      };
      const secondOriginResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "server/discover",
          originHeader: "https://two.example.com",
        }),
        multiOriginEnvironment,
        executionContext,
      );
      expect(secondOriginResponse.status).toBe(200);
      expect(secondOriginResponse.headers.get("access-control-allow-origin")).toBe("https://two.example.com");

      const echoAllowedEnvironment: McpWorkerEnvironment = {
        ...mcpWorkerEnvironment,
        DB: new MockD1Database(),
        MCP_ALLOWED_ORIGIN_HOSTNAMES: "preview.example.com",
      };
      const echoedResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "server/discover",
          originHeader: "https://preview.example.com",
        }),
        echoAllowedEnvironment,
        executionContext,
      );
      expect(echoedResponse.status).toBe(200);
      expect(echoedResponse.headers.get("access-control-allow-origin")).toBe("https://preview.example.com");
    });

    it("supports mixed-case *.workers.dev wildcard matching, unset allowlists on .workers.dev, and fails closed on missing authContext userId", async () => {
      const { executionContext } = createMockExecutionContext();
      const workersUrl = "https://MY-APP.WORKERS.DEV/mcp";
      const workersAuthEnvironment = createAuthWorkerEnvironment({
        MCP_RESOURCE_URL: "https://my-app.workers.dev/mcp",
      });
      const workersAuthEntrypoint = new AuthServerEntrypointClass(createMockExecutionContext().executionContext, workersAuthEnvironment);
      const workersToken = await issueOAuthTokenViaConsentFlow({
        authServerEntrypoint: workersAuthEntrypoint,
        resourceUrl: "https://my-app.workers.dev/mcp",
        scopes: ["mcp:read"],
      });

      const wildcardEnvironment: McpWorkerEnvironment = {
        ...createMcpWorkerEnvironment(workersAuthEntrypoint, {
          MCP_RESOURCE_URL: "https://my-app.workers.dev/mcp",
          MCP_ALLOWED_HOSTNAMES: "*.workers.dev",
          MCP_ALLOWED_ORIGIN_HOSTNAMES: "*.workers.dev",
        }),
      };

      const mixedCaseWildcardResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          requestUrl: workersUrl,
          hostHeader: "MY-APP.WORKERS.DEV",
          originHeader: "https://CLIENT-PREVIEW.WORKERS.DEV",
          accessToken: workersToken.accessToken,
          method: "server/discover",
        }),
        wildcardEnvironment,
        executionContext,
      );
      expect(mixedCaseWildcardResponse.status).toBe(200);

      // Unset MCP_ALLOWED_HOSTNAMES and MCP_ALLOWED_ORIGIN_HOSTNAMES on .workers.dev
      const unsetAllowlistEnvironment: McpWorkerEnvironment = {
        ...createMcpWorkerEnvironment(workersAuthEntrypoint, {
          MCP_RESOURCE_URL: "https://my-app.workers.dev/mcp",
          MCP_ALLOWED_HOSTNAMES: undefined,
          MCP_ALLOWED_ORIGIN_HOSTNAMES: undefined,
        }),
      };
      const unsetAllowlistResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          requestUrl: "https://my-app.workers.dev/mcp",
          hostHeader: "my-app.workers.dev",
          originHeader: "https://my-app.workers.dev",
          accessToken: workersToken.accessToken,
          method: "server/discover",
        }),
        unsetAllowlistEnvironment,
        executionContext,
      );
      expect(unsetAllowlistResponse.status).toBe(200);

      // Direct McpProtocolController.handleMcpRequest without authContext/userId fails closed instead of defaulting to "authorized-operator"
      const database = new MockD1Database();
      const repository = new D1ActionRepository(database);
      await repository.saveAction({
        id: "act_default_owner_01",
        owner_user_id: "authorized-operator",
        tool_name: "wit_work_item_write",
        action_type: "create",
        target_id: "Project ExampleProject",
        preview_summary: "Secret action",
        request_params: "{}",
        status: "Hold",
        ado_response: null,
        telegram_message_id: null,
        created_at: Date.now(),
        expires_at: Date.now() + 60_000,
      });

      const protocolController = new McpProtocolController();
      const toolRegistry = new ToolRegistryService();
      const azureDevOpsClient = new AzureDevOpsClient("example-org", "pat");
      const telegramNotifier = new TelegramClient(undefined, undefined);
      const orchestrator = new HitlOrchestratorService(repository, telegramNotifier, azureDevOpsClient);
      const dispatcher = new ToolDispatcherService(azureDevOpsClient, orchestrator);

      const unauthenticatedControllerResponse = await protocolController.handleMcpRequest(
        createMcpPostRequest({
          method: "tools/call",
          toolNameHeader: "action_get_status",
          requestId: "no-auth-ctx-1",
          parameters: {
            name: "action_get_status",
            arguments: { tracingToken: "act_default_owner_01" },
          },
        }),
        mcpWorkerEnvironment,
        dispatcher,
        toolRegistry,
        "repos,wit,core,pipelines",
      );
      expect(unauthenticatedControllerResponse.status).toBe(200);
      const unauthenticatedPayload = await parseMcpResponseBody(unauthenticatedControllerResponse);
      expect(unauthenticatedPayload.result?.isError).toBe(true);
      expect(JSON.stringify(unauthenticatedPayload.result?.content)).toContain("Unauthorized");
    });

    it("rejects streaming >4 MiB ReadableStream without Content-Length with 413, handles disabled tools with -32602, header edge cases, and route matrix", async () => {
      const { executionContext } = createMockExecutionContext();

      // 1. Streaming ReadableStream body without Content-Length exceeding 4 MiB -> 413
      const chunkBytes = new TextEncoder().encode("a".repeat(1_100_000));
      const oversizedStream = new ReadableStream<Uint8Array>({
        start(controller): void {
          controller.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0","id":"stream-1","method":"tools/call","params":{"name":"core_list_projects","arguments":{},"padding":"'));
          for (let chunkIndex = 0; chunkIndex < 4; chunkIndex++) {
            controller.enqueue(chunkBytes);
          }
          controller.enqueue(new TextEncoder().encode('"}}'));
          controller.close();
        },
      });
      const streamingOversizedRequest = new Request(DEFAULT_MCP_RESOURCE_URL, {
        method: "POST",
        headers: {
          "Host": "localhost:8787",
          "Authorization": `Bearer ${readAccessToken}`,
          "Content-Type": "application/json",
          "Accept": "application/json, text/event-stream",
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": "tools/call",
          "Mcp-Name": "core_list_projects",
        },
        body: oversizedStream,
        duplex: "half",
      } as RequestInit);
      const streamingResponse = await mcpServerWorker.fetch(streamingOversizedRequest, mcpWorkerEnvironment, executionContext);
      expect(streamingResponse.status).toBe(413);

      // 2. tools/call with mcp:read token targeting disabled write tool returns -32602 (not 403)
      const coreOnlyEnvironment: McpWorkerEnvironment = {
        ...mcpWorkerEnvironment,
        DB: new MockD1Database(),
        MCP_ENABLED_TOOLSETS: "core",
      };
      const disabledToolResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "wit_work_item_write",
          requestId: "disabled-write-1",
          parameters: {
            name: "wit_work_item_write",
            arguments: { action: "create", project: "ExampleProject", title: "Blocked" },
          },
        }),
        coreOnlyEnvironment,
        executionContext,
      );
      expect(disabledToolResponse.status).toBe(200);
      expect((await parseMcpResponseBody(disabledToolResponse)).error?.code).toBe(-32602);

      // 3. Missing MCP-Protocol-Version header, mismatched Mcp-Method, and invalid UTF-8 Base64 sentinel -> -32020
      const missingVersionHeaderResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          omitProtocolVersionHeader: true,
          requestId: "missing-version-hdr",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(missingVersionHeaderResponse.status).toBe(400);
      expect((await parseMcpResponseBody(missingVersionHeaderResponse)).error?.code).toBe(-32020);

      const mismatchedMethodHeaderResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          extraHeaders: { "Mcp-Method": "server/discover" },
          requestId: "mismatch-method-hdr",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(mismatchedMethodHeaderResponse.status).toBe(400);
      expect((await parseMcpResponseBody(mismatchedMethodHeaderResponse)).error?.code).toBe(-32020);

      const invalidUtf8ParamResponse = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "repo_file",
          projectHeader: "=?base64?/w==?=",
          requestId: "invalid-utf8-param",
          parameters: {
            name: "repo_file",
            arguments: { action: "get_content", project: "ExampleProject", repositoryId: "repo-1", path: "/README.md" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(invalidUtf8ParamResponse.status).toBe(400);
      expect((await parseMcpResponseBody(invalidUtf8ParamResponse)).error?.code).toBe(-32020);

      // 4. Route matrix: PUT /mcp -> 405, POST /mcp/ -> 404, Host mismatch -> 404, PRM HEAD/OPTIONS/POST, /webhook/telegram, GET / without Accept -> 404, OPTIONS /healthz -> 204
      expect(
        (
          await mcpServerWorker.fetch(
            new Request(DEFAULT_MCP_RESOURCE_URL, {
              method: "PUT",
              headers: { Host: "localhost:8787", Authorization: `Bearer ${readAccessToken}` },
            }),
            mcpWorkerEnvironment,
            executionContext,
          )
        ).status,
      ).toBe(405);

      expect(
        (
          await mcpServerWorker.fetch(
            new Request(`${DEFAULT_MCP_RESOURCE_URL}/`, {
              method: "POST",
              headers: { Host: "localhost:8787", Authorization: `Bearer ${readAccessToken}` },
            }),
            mcpWorkerEnvironment,
            executionContext,
          )
        ).status,
      ).toBe(404);

      expect(
        (
          await mcpServerWorker.fetch(
            createMcpPostRequest({
              requestUrl: "http://127.0.0.1:8787/mcp",
              hostHeader: "127.0.0.1:8787",
              accessToken: readAccessToken,
              method: "server/discover",
            }),
            mcpWorkerEnvironment,
            executionContext,
          )
        ).status,
      ).toBe(404);

      expect(
        (
          await mcpServerWorker.fetch(
            new Request("http://localhost:8787/.well-known/oauth-protected-resource/mcp", { method: "HEAD", headers: { Host: "localhost:8787" } }),
            mcpWorkerEnvironment,
            executionContext,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await mcpServerWorker.fetch(
            new Request("http://localhost:8787/.well-known/oauth-protected-resource/mcp", { method: "OPTIONS", headers: { Host: "localhost:8787" } }),
            mcpWorkerEnvironment,
            executionContext,
          )
        ).status,
      ).toBe(204);
      expect(
        (
          await mcpServerWorker.fetch(
            new Request("http://localhost:8787/.well-known/oauth-protected-resource/mcp", { method: "POST", headers: { Host: "localhost:8787" } }),
            mcpWorkerEnvironment,
            executionContext,
          )
        ).status,
      ).toBe(405);

      expect(
        (
          await mcpServerWorker.fetch(
            new Request("http://localhost:8787/webhook/telegram", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Telegram-Bot-Api-Secret-Token": mcpWorkerEnvironment.TELEGRAM_WEBHOOK_SECRET ?? "",
              },
              body: JSON.stringify({ message: { text: "ping" } }),
            }),
            mcpWorkerEnvironment,
            executionContext,
          )
        ).status,
      ).toBe(200);

      expect((await mcpServerWorker.fetch(new Request("http://localhost:8787/", { headers: { Accept: "application/json" } }), mcpWorkerEnvironment, executionContext)).status).toBe(404);
      expect((await mcpServerWorker.fetch(new Request("http://localhost:8787/healthz", { method: "OPTIONS" }), mcpWorkerEnvironment, executionContext)).status).toBe(204);
    });

    it("executes end-to-end tools/call across all remaining read and write tools", async () => {
      const { executionContext } = createMockExecutionContext();
      fetchController.restore();
      fetchController = installControlledFetchMock((requestUrl) => {
        if (requestUrl.includes("/_apis/git/pullrequests/42")) {
          return new Response(
            JSON.stringify({
              pullRequestId: 42,
              title: "PR 42",
              repository: { id: "repo-1", name: "backend-api", project: { id: "p-1", name: "ExampleProject" } },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (requestUrl.includes("/_apis/build/builds/10/logs/3")) {
          return new Response("Build succeeded\n", { status: 200, headers: { "Content-Type": "text/plain" } });
        }
        return undefined;
      });

      const toolInvocations: Array<{
        toolName: string;
        token: string;
        projectHeader?: string;
        toolArguments: Record<string, unknown>;
      }> = [
        {
          toolName: "repo_pull_request",
          token: readAccessToken,
          projectHeader: "ExampleProject",
          toolArguments: { action: "get", project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 42 },
        },
        { toolName: "repo_pull_request_thread", token: readAccessToken, projectHeader: "ExampleProject", toolArguments: { project: "ExampleProject", repositoryId: "repo-1", pullRequestId: 42 } },
        { toolName: "repo_pull_request_thread_write", token: writeAccessToken, toolArguments: { action: "create", pullRequestId: 42, commentContent: "Auto-resolved PR comment" } },
        {
          toolName: "repo_pull_request_write",
          token: writeAccessToken,
          toolArguments: { action: "create", project: "ExampleProject", repositoryId: "repo-1", sourceRefName: "feat/x", targetRefName: "main", title: "New PR" },
        },
        { toolName: "wit_work_item", token: readAccessToken, projectHeader: "ExampleProject", toolArguments: { action: "get", project: "ExampleProject", id: 1001 } },
        { toolName: "wit_query", token: readAccessToken, projectHeader: "ExampleProject", toolArguments: { project: "ExampleProject", query: "SELECT [System.Id] FROM WorkItems" } },
        { toolName: "wit_work_item_comment_write", token: writeAccessToken, toolArguments: { project: "ExampleProject", id: 1001, text: "LGTM" } },
        { toolName: "core_list_project_teams", token: readAccessToken, projectHeader: "ExampleProject", toolArguments: { project: "ExampleProject" } },
        { toolName: "pipelines_build", token: readAccessToken, projectHeader: "ExampleProject", toolArguments: { project: "ExampleProject" } },
        { toolName: "pipelines_build_log", token: readAccessToken, projectHeader: "ExampleProject", toolArguments: { project: "ExampleProject", buildId: 10, logId: 3 } },
      ];

      for (const invocation of toolInvocations) {
        const response = await mcpServerWorker.fetch(
          createMcpPostRequest({
            accessToken: invocation.token,
            method: "tools/call",
            toolNameHeader: invocation.toolName,
            projectHeader: invocation.projectHeader,
            requestId: `e2e-tool-${invocation.toolName}`,
            parameters: {
              name: invocation.toolName,
              arguments: invocation.toolArguments,
            },
          }),
          mcpWorkerEnvironment,
          executionContext,
        );
        expect(response.status).toBe(200);
        const payload = await parseMcpResponseBody(response);
        expect(payload.result?.resultType).toBe("complete");
        expect(Boolean(payload.result?.isError)).toBe(false);
      }

      expect(fetchController.recordedRequests.some((entry) => entry.requestUrl.includes("/_apis/projects/ExampleProject/teams"))).toBe(true);
    });
  });
});
