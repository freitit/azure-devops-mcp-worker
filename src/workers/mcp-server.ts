import { OAuthResourceServer, insufficientScope, type OAuthResourceAuth, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import { isJsonContentType, type AuthInfo } from "@modelcontextprotocol/server";
import { HitlOrchestratorService } from "../application/services/hitl-orchestrator.service";
import { SkillManagementService } from "../application/services/skill-management.service";
import { ToolDispatcherService } from "../application/services/tool-dispatcher.service";
import { ToolRegistryService } from "../application/services/tool-registry.service";
import type { AuthenticatedUserProps, McpWorkerEnvironment } from "../domain/models/environment.model";
import type { McpToolRequiredScope } from "../domain/models/mcp-tool.model";
import { AzureDevOpsClient } from "../infrastructure/adapters/azure-devops/azure-devops-client";
import { D1ActionRepository } from "../infrastructure/adapters/persistence/d1-action.repository";
import { D1SkillRepository } from "../infrastructure/adapters/persistence/d1-skill.repository";
import { TelegramClient } from "../infrastructure/adapters/telegram/telegram-client";
import { CloudflareAccessVerifier } from "../infrastructure/security/cloudflare-access.verifier";
import { verifySecretConstantTime } from "../infrastructure/security/constant-time.util";
import {
  CANONICAL_MCP_ROUTE_PATH,
  HttpProtocolStatusCode,
  JSON_RPC_VERSION,
  JsonRpcProtocolErrorCode,
  MAX_INSPECTED_JSON_RPC_BODY_BYTES,
  MCP_PROTOCOL_ERROR_MESSAGES,
  MCP_SERVER_NAME,
} from "../presentation/constants/mcp-protocol.constants";
import { SKILL_ADMIN_ROUTES } from "../presentation/constants/skill-admin.constants";
import { HealthController } from "../presentation/controllers/health.controller";
import { McpProtocolController } from "../presentation/controllers/mcp-protocol.controller";
import { SkillAdminController } from "../presentation/controllers/skill-admin.controller";
import { TelegramWebhookController } from "../presentation/controllers/telegram-webhook.controller";
import { Router } from "../presentation/router";

/**
 * @description RFC 9728 Protected Resource Metadata path prefix served by `OAuthResourceServer`.
 */
const PROTECTED_RESOURCE_METADATA_PREFIX = "/.well-known/oauth-protected-resource";

/**
 * @description Default enabled toolsets string when `MCP_ENABLED_TOOLSETS` is omitted.
 */
const DEFAULT_ENABLED_TOOLSETS = "repos,wit,core,pipelines";

/**
 * @description Checks whether a plain runtime value is a non-null JSON object record.
 * @param value Unknown parsed JSON value to test.
 * @returns True when `value` is a non-null, non-array object.
 */
function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @description Safely parses an optional URL string into a `URL` instance without throwing.
 * @param rawUrl Optional URL string.
 * @returns Parsed `URL` instance or `undefined` when invalid.
 */
function parseOptionalUrl(rawUrl?: string): URL | undefined {
  if (!rawUrl) {
    return undefined;
  }

  try {
    return new URL(rawUrl);
  } catch {
    return undefined;
  }
}

/**
 * @description Safely parses an optional JSON-RPC POST request body up to `maxBytes` using a streaming byte counter
 * on a cloned stream so omitted or chunked `Content-Length` payloads exceeding 4 MiB never bypass `413 Payload Too Large`
 * and malformed or empty bodies fall through cleanly to `-32700` Parse error in `createMcpHandler`.
 * @param request Incoming HTTP request.
 * @param maxBytes Maximum allowed body size in bytes to inspect upstream.
 * @returns Promise resolving to the parsed JSON body when within limits and valid JSON, or `undefined` otherwise.
 */
async function readBoundedJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength !== null) {
    const declaredContentLength = Number(rawContentLength);
    if (Number.isFinite(declaredContentLength) && declaredContentLength > maxBytes) {
      return undefined;
    }
  }

  const clonedRequest = request.clone();
  if (clonedRequest.body === null) {
    return undefined;
  }

  const streamReader = clonedRequest.body.getReader();
  const textDecoder = new TextDecoder();
  let totalBytesRead = 0;
  let decodedText = "";
  let exceededLimit = false;

  try {
    while (true) {
      const { done, value: streamChunk } = await streamReader.read();
      if (done) {
        break;
      }

      totalBytesRead += streamChunk.byteLength;
      if (totalBytesRead > maxBytes) {
        exceededLimit = true;
        // Do not await `streamReader.cancel()` because `request.clone()` uses `ReadableStream.tee()`,
        // whose branch cancel promise waits until the original request branch is also read or canceled.
        void streamReader.cancel().catch(() => undefined);
        break;
      }

      decodedText += textDecoder.decode(streamChunk, { stream: true });
    }
  } catch {
    return undefined;
  } finally {
    streamReader.releaseLock();
  }

  if (exceededLimit) {
    return undefined;
  }

  try {
    decodedText += textDecoder.decode();
    if (decodedText.length === 0) {
      return undefined;
    }

    return JSON.parse(decodedText);
  } catch {
    // Leave `parsedBody` undefined so `createMcpHandler` parses and emits `-32700` Parse error.
    return undefined;
  }
}

/**
 * @description Converts `OAuthResourceServer`'s verified bearer context into `@modelcontextprotocol/server`'s `AuthInfo`.
 * @param resourceAuth Verified OAuth bearer token details attached by `OAuthResourceServer`.
 * @param userProperties Decrypted user identity properties returned by the Authorization Server.
 * @returns Normalized `AuthInfo` object for `createMcpHandler`.
 */
function buildAuthInfo(resourceAuth: OAuthResourceAuth, userProperties: AuthenticatedUserProps): AuthInfo {
  return {
    token: resourceAuth.token,
    clientId: resourceAuth.clientId || userProperties.clientId || "unknown-client",
    scopes: [...resourceAuth.scope],
    expiresAt: resourceAuth.expiresAt,
    resource: parseOptionalUrl(resourceAuth.audience),
    extra: {
      userId: resourceAuth.userId || userProperties.userId,
      clientName: userProperties.clientName,
    },
  };
}

/**
 * @description Evaluates the MCP OAuth 2.1 scope hierarchy where `mcp:write` implies `mcp:read`.
 * @param grantedScopes Scopes attached to the validated bearer access token.
 * @param requiredScope Minimum scope required by the requested operation.
 * @returns True when the token grants sufficient permission for `requiredScope`.
 */
export function hasRequiredScope(grantedScopes: readonly string[], requiredScope: McpToolRequiredScope): boolean {
  if (requiredScope === "mcp:read") {
    return grantedScopes.includes("mcp:read") || grantedScopes.includes("mcp:write");
  }

  return grantedScopes.includes("mcp:write");
}

/**
 * @description Shared Cloudflare Access JWKS verifier reused across warm Worker invocations to preserve JWKS cache.
 */
const SHARED_CLOUDFLARE_ACCESS_VERIFIER = new CloudflareAccessVerifier();

/**
 * @description Factory function assembling Clean Architecture adapters, use case services, and presentation controllers
 * for the MCP Resource Server Worker.
 * @param environment MCP Worker environment bindings including mandatory Cloudflare D1 (`DB`).
 * @returns Fully wired presentation `Router` ready to dispatch public, admin, or OAuth-protected requests.
 * @throws Error when the mandatory Cloudflare D1 binding (`DB`) is missing or invalid.
 */
export function createMcpRouter(environment: McpWorkerEnvironment): Router {
  const actionRepository = new D1ActionRepository(environment.DB);
  const skillRepository = new D1SkillRepository(environment.DB);
  const telegramNotifier = new TelegramClient(environment.TELEGRAM_BOT_TOKEN, environment.TELEGRAM_CHAT_ID);
  const azureDevOpsClient = new AzureDevOpsClient(environment.AZURE_DEVOPS_ORG, environment.PERSONAL_ACCESS_TOKEN);

  const hitlOrchestrator = new HitlOrchestratorService(actionRepository, telegramNotifier, azureDevOpsClient);
  const skillManagementService = new SkillManagementService(skillRepository);
  const toolRegistry = new ToolRegistryService();
  const toolDispatcher = new ToolDispatcherService(azureDevOpsClient, hitlOrchestrator, skillManagementService);

  const healthController = new HealthController();
  const telegramWebhookController = new TelegramWebhookController(hitlOrchestrator, actionRepository, telegramNotifier, verifySecretConstantTime);
  const mcpProtocolController = new McpProtocolController();
  const skillAdminController = new SkillAdminController(skillManagementService, SHARED_CLOUDFLARE_ACCESS_VERIFIER);

  return new Router(healthController, telegramWebhookController, mcpProtocolController, toolDispatcher, toolRegistry, skillManagementService, skillAdminController);
}

/**
 * @description Instantiates `OAuthResourceServer` configured for RFC 9728 Protected Resource Metadata
 * (`/.well-known/oauth-protected-resource*`), Service Binding token validation via `AUTH_SERVER.validateToken`,
 * scope hierarchy enforcement (`mcp:write` implies `mcp:read`), and step-up `403 insufficient_scope` authorization
 * for mutating `*_write` tools.
 * @param environment MCP Worker environment bindings.
 * @param requestOrigin Optional incoming request origin used as a fallback resource base URL.
 * @returns Configured `OAuthResourceServer` instance protecting `/mcp`.
 */
export function createMcpResourceServer(environment: McpWorkerEnvironment, requestOrigin?: string): OAuthResourceServer<McpWorkerEnvironment, AuthenticatedUserProps> {
  const canonicalResource = environment.MCP_RESOURCE_URL || (requestOrigin ? `${requestOrigin}${CANONICAL_MCP_ROUTE_PATH}` : `http://localhost:8787${CANONICAL_MCP_ROUTE_PATH}`);

  return new OAuthResourceServer<McpWorkerEnvironment, AuthenticatedUserProps>({
    resourceMetadata: {
      resource: canonicalResource,
      authorization_servers: [environment.OAUTH_ISSUER],
      resource_name: MCP_SERVER_NAME,
    },
    requiredScopes: ["mcp:read"],
    // Wrap RPC stub invocation in a closure so the Service Binding retains its `AUTH_SERVER` receiver.
    validateToken: (workerEnvironment) => (resource, token) => workerEnvironment.AUTH_SERVER.validateToken(resource, token),
    handler: {
      async fetch(authenticatedRequest: Request, workerEnvironment: McpWorkerEnvironment, resourceContext: OAuthResourceContext<AuthenticatedUserProps>): Promise<Response> {
        // 1. Enforce baseline read scope (satisfied by `mcp:read` or `mcp:write`).
        if (!hasRequiredScope(resourceContext.auth.scope, "mcp:read")) {
          return insufficientScope(resourceContext.auth, ["mcp:read"], "Scope 'mcp:read' is required to access the Azure DevOps MCP server.");
        }

        // 2. Safely inspect JSON-RPC POST payloads for step-up `mcp:write` checks without disturbing 415/413/-32700 behavior.
        let parsedBody: unknown;
        const isPostMethod = authenticatedRequest.method.toUpperCase() === "POST";
        const contentTypeHeader = authenticatedRequest.headers.get("content-type");

        if (isPostMethod && isJsonContentType(contentTypeHeader)) {
          parsedBody = await readBoundedJsonBody(authenticatedRequest, MAX_INSPECTED_JSON_RPC_BODY_BYTES);
        }

        // 2b. Reject JSON-RPC batch arrays on both MCP 2026-07-28 and 2025-11-25 to uphold spec compliance
        // and prevent mutating tools/call entries inside a batch from bypassing step-up mcp:write scope checks.
        if (Array.isArray(parsedBody)) {
          return Response.json(
            {
              jsonrpc: JSON_RPC_VERSION,
              id: null,
              error: {
                code: JsonRpcProtocolErrorCode.InvalidRequest,
                message: MCP_PROTOCOL_ERROR_MESSAGES.JSON_RPC_BATCH_NOT_SUPPORTED,
              },
            },
            { status: HttpProtocolStatusCode.BadRequest },
          );
        }

        // 3. Enforce step-up `mcp:write` scope for mutating tools using ToolRegistryService as single source of truth.
        if (isJsonRecord(parsedBody) && parsedBody.method === "tools/call" && isJsonRecord(parsedBody.params) && typeof parsedBody.params.name === "string") {
          const enabledToolsets = workerEnvironment.MCP_ENABLED_TOOLSETS ?? DEFAULT_ENABLED_TOOLSETS;
          const toolRegistry = new ToolRegistryService();
          const requiredToolScope = toolRegistry.getRequiredScope(parsedBody.params.name, enabledToolsets);

          if (requiredToolScope === "mcp:write" && !hasRequiredScope(resourceContext.auth.scope, "mcp:write")) {
            return insufficientScope(resourceContext.auth, ["mcp:write"], `Scope 'mcp:write' is required to invoke '${parsedBody.params.name}'.`);
          }
        }

        // 4. Forward authenticated context, pre-parsed body, and AuthInfo into the dual-protocol stateless router.
        const authInfo = buildAuthInfo(resourceContext.auth, resourceContext.props);
        return createMcpRouter(workerEnvironment).routeProtectedMcp(authenticatedRequest, workerEnvironment, {
          authContext: {
            props: resourceContext.props,
          },
          parsedBody,
          authInfo,
          executionContext: resourceContext,
        });
      },
    },
  });
}

/**
 * @description Dispatches public lightweight endpoints (`/healthz`, `/logo.*`, `/`, non-MCP `OPTIONS`)
 * without requiring a Cloudflare D1 binding, while routing Telegram webhooks through `createMcpRouter`.
 * @param request Incoming HTTP request for a public route.
 * @param requestUrl Parsed request URL.
 * @param environment MCP Worker environment bindings.
 * @returns Promise resolving to the public HTTP Response.
 */
async function dispatchPublicRoute(request: Request, requestUrl: URL, environment: McpWorkerEnvironment): Promise<Response> {
  const healthController = new HealthController();

  if (request.method === "OPTIONS") {
    return healthController.handleCorsPreflight();
  }

  if (requestUrl.pathname === "/healthz") {
    return healthController.handleHealthCheck();
  }

  if (
    requestUrl.pathname === "/logo.png" ||
    requestUrl.pathname === "/favicon.ico" ||
    requestUrl.pathname === "/favicon.png" ||
    requestUrl.pathname === "/apple-touch-icon.png" ||
    requestUrl.pathname === "/apple-touch-icon-precomposed.png" ||
    requestUrl.pathname === "/icon.png"
  ) {
    return healthController.handlePngLogo();
  }

  if (requestUrl.pathname === "/logo.jpg" || requestUrl.pathname === "/logo.jpeg" || requestUrl.pathname === "/icon.jpg" || requestUrl.pathname === "/icon.jpeg") {
    return healthController.handleJpegLogo();
  }

  if (request.method === "GET" && requestUrl.pathname === "/" && request.headers.get("accept")?.includes("text/html")) {
    return healthController.handleLandingPage(requestUrl);
  }

  if (request.method === "POST" && (requestUrl.pathname === "/telegram/webhook" || requestUrl.pathname === "/webhook/telegram")) {
    return createMcpRouter(environment).routePublic(request, environment);
  }

  return new Response("Not Found", { status: 404 });
}

/**
 * @description Cloudflare Worker default fetch handler for the MCP Resource Server (`azure-devops-mcp-worker`).
 */
export default {
  /**
   * @description Routes incoming HTTP requests to RFC 9728 metadata, dual-protocol stateless MCP (`2026-07-28` and
   * `2025-11-25` with `Origin` + `Host` + `OAuthResourceServer` + batch guard + step-up scopes), or public health/branding/Telegram webhook endpoints.
   * @param request Incoming standard Web API Request.
   * @param environment MCP Worker environment bindings and secrets.
   * @param executionContext Cloudflare Worker execution context.
   * @returns Promise resolving to the standard Web API Response.
   */
  async fetch(request: Request, environment: McpWorkerEnvironment, executionContext: ExecutionContext): Promise<Response> {
    const requestUrl = new URL(request.url);
    const isProtectedResourceMetadataRequest = requestUrl.pathname === PROTECTED_RESOURCE_METADATA_PREFIX || requestUrl.pathname.startsWith(`${PROTECTED_RESOURCE_METADATA_PREFIX}/`);

    if (requestUrl.pathname === CANONICAL_MCP_ROUTE_PATH) {
      const mcpProtocolController = new McpProtocolController();

      // Enforce non-wildcard Origin guard before OAuthResourceServer so untrusted Origins on /mcp always fail with 403.
      const originRejection = mcpProtocolController.validateOrigin(request, environment);
      if (originRejection) {
        return originRejection;
      }

      // Handle OPTIONS /mcp preflights directly so OAuthResourceServer's permissive `*` OPTIONS short-circuit never leaks.
      if (request.method === "OPTIONS") {
        return mcpProtocolController.handleMcpPreflight(request, environment);
      }

      const resourceResponse = await createMcpResourceServer(environment, requestUrl.origin).fetch(request, environment, executionContext);
      return mcpProtocolController.applyStrictCorsHeaders(resourceResponse, request, environment);
    }

    if (isProtectedResourceMetadataRequest) {
      return createMcpResourceServer(environment, requestUrl.origin).fetch(request, environment, executionContext);
    }

    const isAdminRoute =
      requestUrl.pathname === SKILL_ADMIN_ROUTES.ADMIN_ROOT_PATH ||
      requestUrl.pathname.startsWith(`${SKILL_ADMIN_ROUTES.ADMIN_ROOT_PATH}/`) ||
      requestUrl.pathname === SKILL_ADMIN_ROUTES.ADMIN_SKILLS_API_PREFIX ||
      requestUrl.pathname.startsWith(`${SKILL_ADMIN_ROUTES.ADMIN_SKILLS_API_PREFIX}/`);

    if (isAdminRoute) {
      return createMcpRouter(environment).routeAdmin(request, environment);
    }

    return dispatchPublicRoute(request, requestUrl, environment);
  },
};
