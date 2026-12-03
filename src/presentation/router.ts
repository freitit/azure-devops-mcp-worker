import type { SkillManagementService } from "../application/services/skill-management.service";
import type { ToolDispatcherService } from "../application/services/tool-dispatcher.service";
import type { ToolRegistryService } from "../application/services/tool-registry.service";
import type { McpWorkerEnvironment } from "../domain/models/environment.model";
import { UI_FONT_ROUTE_PREFIX } from "./constants/font-assets.constants";
import { CANONICAL_MCP_ROUTE_PATH } from "./constants/mcp-protocol.constants";
import type { HealthController } from "./controllers/health.controller";
import type { McpProtocolController, McpRequestDispatchContext } from "./controllers/mcp-protocol.controller";
import type { SkillAdminController } from "./controllers/skill-admin.controller";
import type { TelegramWebhookController } from "./controllers/telegram-webhook.controller";

/**
 * @description Central presentation layer router coordinating public MCP Worker endpoints
 * (health check, branding assets, landing page, Telegram webhook), Cloudflare Access-protected
 * Skills Admin endpoints (`/admin/*`, `/api/admin/*`), and OAuth-protected dual-protocol MCP
 * (`2026-07-28` and `2025-11-25`) endpoints.
 */
export class Router {
  /**
   * @description Initializes a new Router instance with required driving controllers and application services.
   * @param healthController Controller for healthcheck, static branding assets, landing page, and CORS preflight.
   * @param telegramWebhookController Controller for handling Telegram HITL callbacks.
   * @param mcpProtocolController Controller for dual-protocol stateless MCP (`2026-07-28` and `2025-11-25`) handling at `/mcp`.
   * @param toolDispatcher Service executing MCP tool calls.
   * @param toolRegistry Service providing MCP tool definitions catalog.
   * @param skillManagementService Optional application service exposing dynamic D1-backed skills, resources, and prompts.
   * @param skillAdminController Optional controller serving the Skills Admin Console and CRUD API.
   */
  public constructor(
    private readonly healthController: HealthController,
    private readonly telegramWebhookController: TelegramWebhookController,
    private readonly mcpProtocolController: McpProtocolController,
    private readonly toolDispatcher: ToolDispatcherService,
    private readonly toolRegistry: ToolRegistryService,
    private readonly skillManagementService?: SkillManagementService,
    private readonly skillAdminController?: SkillAdminController,
  ) {}

  /**
   * @description Dispatches unauthenticated public MCP Worker routes including CORS preflight,
   * health checks, static logos, browser landing page, and the Telegram HITL callback webhook.
   * @param request Incoming HTTP request.
   * @param environment MCP Worker environment bindings.
   * @returns Promise resolving to the resulting HTTP Response.
   */
  public async routePublic(request: Request, environment: McpWorkerEnvironment): Promise<Response> {
    const requestUrl = new URL(request.url);

    // 1. CORS Preflight for public routes
    if (request.method === "OPTIONS") {
      return this.healthController.handleCorsPreflight();
    }

    // 2. Healthcheck & Static Asset Endpoints
    if (requestUrl.pathname === "/healthz") {
      return this.healthController.handleHealthCheck();
    }

    if (
      requestUrl.pathname === "/logo.png" ||
      requestUrl.pathname === "/favicon.ico" ||
      requestUrl.pathname === "/favicon.png" ||
      requestUrl.pathname === "/apple-touch-icon.png" ||
      requestUrl.pathname === "/apple-touch-icon-precomposed.png" ||
      requestUrl.pathname === "/icon.png"
    ) {
      return this.healthController.handlePngLogo();
    }

    if (requestUrl.pathname === "/logo.jpg" || requestUrl.pathname === "/logo.jpeg" || requestUrl.pathname === "/icon.jpg" || requestUrl.pathname === "/icon.jpeg") {
      return this.healthController.handleJpegLogo();
    }

    if (request.method === "GET" && requestUrl.pathname.startsWith(UI_FONT_ROUTE_PREFIX)) {
      return this.healthController.handleFontAsset(requestUrl.pathname);
    }

    // 3. Browser landing page / link preview discovery
    if (request.method === "GET" && requestUrl.pathname === "/" && request.headers.get("accept")?.includes("text/html")) {
      return this.healthController.handleLandingPage(requestUrl);
    }

    // 4. Telegram Webhook Endpoint (Human-in-the-Loop Approval Callback)
    if (request.method === "POST" && (requestUrl.pathname === "/telegram/webhook" || requestUrl.pathname === "/webhook/telegram")) {
      return this.telegramWebhookController.handleWebhook(request, environment);
    }

    return new Response("Not Found", { status: 404 });
  }

  /**
   * @description Dispatches Cloudflare Access-protected Skills Admin UI and CRUD API routes (`/admin/*`, `/api/admin/*`).
   * @param request Incoming HTTP request.
   * @param environment MCP Worker environment bindings.
   * @returns Promise resolving to the admin HTTP Response.
   */
  public async routeAdmin(request: Request, environment: McpWorkerEnvironment): Promise<Response> {
    if (!this.skillAdminController) {
      return new Response("Not Found", { status: 404 });
    }

    return this.skillAdminController.handleRequest(request, environment);
  }

  /**
   * @description Dispatches OAuth-authenticated dual-protocol MCP (`2026-07-28` and `2025-11-25`) requests at `/mcp`
   * after bearer token validation and step-up scope checks have succeeded.
   * @param request Incoming authenticated HTTP request targeting `/mcp`.
   * @param environment MCP Worker environment bindings.
   * @param dispatchContext Optional per-request auth context, pre-parsed body, auth info, and execution context.
   * @returns Promise resolving to the MCP protocol Response.
   */
  public async routeProtectedMcp(request: Request, environment: McpWorkerEnvironment, dispatchContext?: McpRequestDispatchContext): Promise<Response> {
    const requestUrl = new URL(request.url);

    if (requestUrl.pathname === CANONICAL_MCP_ROUTE_PATH) {
      const enabledToolsets = environment.MCP_ENABLED_TOOLSETS ?? "repos,wit,core,pipelines";
      return this.mcpProtocolController.handleMcpRequest(request, environment, this.toolDispatcher, this.toolRegistry, enabledToolsets, dispatchContext, this.skillManagementService);
    }

    return new Response("Not Found", { status: 404 });
  }
}
