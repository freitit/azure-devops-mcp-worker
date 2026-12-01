import { McpServer, originValidationResponse, type AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import type { ToolDispatcherService } from "../../application/services/tool-dispatcher.service";
import type { ToolRegistryService } from "../../application/services/tool-registry.service";
import type { AuthenticatedUserProps, McpWorkerEnvironment } from "../../domain/models/environment.model";
import { convertInputSchemaToZodObject } from "../adapters/json-schema-to-zod.adapter";

/**
 * @description Explicit CORS configuration contract matching `agents/mcp/server` `CreateStatelessMcpHandlerOptions.corsOptions`.
 */
interface McpCorsOptions {
  /**
   * @description Non-wildcard `Access-Control-Allow-Origin` value for MCP responses.
   */
  origin: string;

  /**
   * @description Allowed HTTP methods (`POST, OPTIONS`).
   */
  methods: string;

  /**
   * @description Allowed request headers excluding legacy session headers.
   */
  headers: string;

  /**
   * @description Exposed response headers (empty string prevents exposing legacy session headers).
   */
  exposeHeaders: string;

  /**
   * @description Maximum preflight cache age in seconds.
   */
  maxAge: number;
}

/**
 * @description Canonical MCP HTTP endpoint pathname enforced by `createMcpHandler`.
 */
const CANONICAL_MCP_ROUTE_PATH = "/mcp";

/**
 * @description Safe loopback hostnames always permitted for local development and tests.
 */
const DEFAULT_LOOPBACK_HOSTNAMES: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

/**
 * @description Strict HTTP methods allowed by CORS for the modern MCP `2026-07-28` endpoint.
 */
const ALLOWED_MCP_CORS_METHODS = "POST, OPTIONS";

/**
 * @description Strict HTTP headers allowed by CORS for the modern MCP `2026-07-28` endpoint without legacy session headers.
 */
const ALLOWED_MCP_CORS_HEADERS = "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Param-project";

/**
 * @description Server usage instructions returned in `server/discover` describing OAuth scopes and HITL workflow TTLs.
 */
const MCP_SERVER_INSTRUCTIONS =
  "Azure DevOps MCP server (protocol 2026-07-28). Read tools and action_get_status require scope mcp:read (or mcp:write). Mutating *_write tools require scope mcp:write and stage a Hold action with a 15-minute TTL for Telegram Human-in-the-Loop approval; poll progress with action_get_status.";

/**
 * @description Per-request dispatch metadata forwarded from the resource server entrypoint into `McpProtocolController`.
 */
export interface McpRequestDispatchContext {
  /**
   * @description Authenticated user properties exposed via `getMcpAuthContext()` during tool execution.
   */
  authContext?: {
    /**
     * @description Authenticated user identity properties embedded in the validated OAuth token.
     */
    props: AuthenticatedUserProps;
  };

  /**
   * @description Pre-parsed JSON-RPC request body already read by upstream scope validation.
   */
  parsedBody?: unknown;

  /**
   * @description Verified OAuth bearer token details forwarded to `@modelcontextprotocol/server`.
   */
  authInfo?: AuthInfo;

  /**
   * @description Optional Cloudflare Worker execution context for lifecycle management.
   */
  executionContext?: ExecutionContext;
}

/**
 * @description Inbound driving port controller adapting HTTP requests to the official
 * `@modelcontextprotocol/server` v2 and Cloudflare `agents/mcp/server` strict `2026-07-28` stateless handler.
 */
export class McpProtocolController {
  /**
   * @description Applies the strict modern-only non-wildcard CORS policy and `Vary: Origin` header
   * onto any `/mcp` HTTP Response, overriding permissive headers injected by upstream OAuth wrappers.
   * @param response Original HTTP Response returned by `originValidationResponse`, `createMcpHandler`, or `OAuthResourceServer`.
   * @param request Incoming HTTP request targeting `/mcp`.
   * @param environment MCP Worker environment bindings.
   * @returns Mutable HTTP Response carrying strict non-wildcard CORS headers and `Vary: Origin`.
   */
  public applyStrictCorsHeaders(response: Response, request: Request, environment: McpWorkerEnvironment): Response {
    const corsOptions = this.resolveCorsOptions(request, environment);
    const responseHeaders = new Headers(response.headers);
    responseHeaders.set("Access-Control-Allow-Origin", corsOptions.origin);
    responseHeaders.set("Access-Control-Allow-Methods", corsOptions.methods);
    responseHeaders.set("Access-Control-Allow-Headers", corsOptions.headers);
    responseHeaders.set("Access-Control-Expose-Headers", corsOptions.exposeHeaders);
    responseHeaders.set("Access-Control-Max-Age", String(corsOptions.maxAge));

    const existingVary = responseHeaders.get("Vary");
    if (!existingVary) {
      responseHeaders.set("Vary", "Origin");
    } else if (
      !existingVary
        .split(",")
        .map((entry) => entry.trim().toLowerCase())
        .includes("origin")
    ) {
      responseHeaders.set("Vary", `${existingVary}, Origin`);
    }

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  }

  /**
   * @description Validates the incoming `Origin` header on `/mcp` requests against the configured
   * non-wildcard origin hostname allowlist before authentication or preflight short-circuiting runs.
   * @param request Incoming HTTP request targeting `/mcp`.
   * @param environment MCP Worker environment bindings containing optional origin allowlist settings.
   * @returns HTTP 403 JSON-RPC error Response with strict CORS headers when `Origin` is disallowed, or `undefined` when valid.
   */
  public validateOrigin(request: Request, environment: McpWorkerEnvironment): Response | undefined {
    const allowedOriginHostnames = this.resolveAllowedOriginHostnames(request, environment);
    const originRejection = originValidationResponse(request, allowedOriginHostnames);
    if (!originRejection) {
      return undefined;
    }

    return this.applyStrictCorsHeaders(originRejection, request, environment);
  }

  /**
   * @description Handles `OPTIONS /mcp` CORS preflight requests directly through `createMcpHandler`
   * with strict `POST, OPTIONS` methods and non-wildcard `Origin`/`Host` validation, avoiding `OAuthResourceServer`'s
   * permissive wildcard `OPTIONS` response and without requiring downstream database bindings.
   * @param request Incoming HTTP `OPTIONS` request targeting `/mcp`.
   * @param environment MCP Worker environment bindings.
   * @returns Promise resolving to the strict CORS preflight HTTP Response (or HTTP 403 when `Host`/`Origin` is invalid).
   * @throws Error if `createMcpHandler` unexpectedly attempts to construct an `McpServer` during an `OPTIONS` preflight.
   */
  public async handleMcpPreflight(request: Request, environment: McpWorkerEnvironment): Promise<Response> {
    const requestUrl = new URL(request.url);
    const allowedHostnames = this.resolveAllowedHostnames(requestUrl, environment);
    const allowedOriginHostnames = this.resolveAllowedOriginHostnames(request, environment);
    const corsOptions = this.resolveCorsOptions(request, environment);

    const preflightHandler = createMcpHandler(
      () => {
        throw new Error("Preflight OPTIONS request must not instantiate an McpServer.");
      },
      {
        route: CANONICAL_MCP_ROUTE_PATH,
        legacy: "reject",
        allowedHostnames,
        allowedOriginHostnames,
        corsOptions,
      },
    );

    const preflightResponse = await preflightHandler.fetch(request);
    return this.applyStrictCorsHeaders(preflightResponse, request, environment);
  }

  /**
   * @description Handles incoming MCP HTTP requests strictly under protocol revision `2026-07-28`
   * using Cloudflare's `createMcpHandler(..., { legacy: "reject" })`.
   * @param request Incoming HTTP request targeting `/mcp`.
   * @param environment MCP Worker environment bindings.
   * @param toolDispatcher Application service executing tool calls.
   * @param toolRegistry Application service providing active MCP tool definitions.
   * @param enabledToolsets Comma-separated list of enabled toolsets.
   * @param dispatchContext Optional per-request auth context, pre-parsed JSON body, auth info, and execution context.
   * @returns Promise resolving to the MCP protocol HTTP Response.
   */
  public async handleMcpRequest(
    request: Request,
    environment: McpWorkerEnvironment,
    toolDispatcher: ToolDispatcherService,
    toolRegistry: ToolRegistryService,
    enabledToolsets: string,
    dispatchContext?: McpRequestDispatchContext,
  ): Promise<Response> {
    const requestUrl = new URL(request.url);
    const allowedHostnames = this.resolveAllowedHostnames(requestUrl, environment);
    const allowedOriginHostnames = this.resolveAllowedOriginHostnames(request, environment);
    const corsOptions = this.resolveCorsOptions(request, environment);

    // Construct a fresh strict modern-only stateless MCP handler delegating tool execution to the application layer.
    const statelessHandler = createMcpHandler(() => this.createMcpServer(requestUrl.origin, toolDispatcher, toolRegistry, enabledToolsets, dispatchContext), {
      route: CANONICAL_MCP_ROUTE_PATH,
      legacy: "reject",
      allowedHostnames,
      allowedOriginHostnames,
      corsOptions,
      authContext: dispatchContext?.authContext,
      onerror: (protocolError: Error): void => {
        console.error("[MCP Protocol Error]", protocolError.message);
      },
    });

    if (dispatchContext?.parsedBody !== undefined || dispatchContext?.authInfo !== undefined) {
      return statelessHandler.fetch(request, {
        parsedBody: dispatchContext.parsedBody,
        authInfo: dispatchContext.authInfo,
      });
    }

    if (dispatchContext?.executionContext) {
      return statelessHandler(request, environment, dispatchContext.executionContext);
    }

    return statelessHandler.fetch(request);
  }

  /**
   * @description Splits a comma-separated configuration string into trimmed, non-empty, non-wildcard values.
   * @param rawValue Optional comma-separated configuration string.
   * @returns Array of sanitized entries with bare `"*"` wildcards removed.
   */
  private parseCommaSeparatedValues(rawValue?: string): string[] {
    if (!rawValue) {
      return [];
    }

    return rawValue
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && entry !== "*");
  }

  /**
   * @description Safely extracts the hostname component from an HTTP/HTTPS URL string.
   * @param rawUrl Optional URL string to parse.
   * @returns Parsed hostname (preserving IPv6 brackets) or `undefined` when unparseable.
   */
  private extractHostnameFromUrl(rawUrl?: string): string | undefined {
    if (!rawUrl) {
      return undefined;
    }

    try {
      const parsedUrl = new URL(rawUrl);
      return parsedUrl.hostname || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * @description Safely extracts the origin (`scheme://host[:port]`) from an HTTP/HTTPS URL string.
   * @param rawUrl Optional URL string to parse.
   * @returns Canonical origin string or `undefined` when invalid or non-HTTP(S).
   */
  private extractOriginFromUrl(rawUrl?: string): string | undefined {
    if (!rawUrl) {
      return undefined;
    }

    try {
      const parsedUrl = new URL(rawUrl);
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        return undefined;
      }
      return parsedUrl.origin;
    } catch {
      return undefined;
    }
  }

  /**
   * @description Expands wildcard subdomain entries (such as `*.workers.dev`) into exact hostnames
   * matching `candidateHostname` because `@modelcontextprotocol/server` performs exact `.includes()` checks.
   * @param allowlistEntries Configured hostname patterns and literal hostnames.
   * @param candidateHostname Optional incoming request or origin hostname to test against wildcard patterns.
   * @returns Deduplicated array of exact hostnames safe for `validateHostHeader` and `validateOriginHeader`.
   */
  private expandHostnamePatterns(allowlistEntries: readonly string[], candidateHostname?: string): string[] {
    const resolvedHostnames = new Set<string>();

    for (const entry of allowlistEntries) {
      if (entry === "*" || entry === "*.*") {
        continue;
      }

      if (entry.startsWith("*.")) {
        const suffix = entry.slice(1).toLowerCase();
        if (candidateHostname && candidateHostname.toLowerCase().endsWith(suffix) && candidateHostname.length > suffix.length) {
          resolvedHostnames.add(candidateHostname.toLowerCase());
        }
        continue;
      }

      resolvedHostnames.add(entry.toLowerCase());
    }

    return [...resolvedHostnames];
  }

  /**
   * @description Builds the exact `allowedHostnames` allowlist for DNS rebinding `Host` validation
   * by combining `MCP_ALLOWED_HOSTNAMES` with loopback defaults, `MCP_RESOURCE_URL` hostname,
   * and expanded `*.workers.dev` matches.
   * @param requestUrl Parsed URL of the incoming HTTP request.
   * @param environment MCP Worker environment bindings.
   * @returns Deduplicated list of permitted `Host` header hostnames.
   */
  private resolveAllowedHostnames(requestUrl: URL, environment: McpWorkerEnvironment): string[] {
    const configuredEntries = this.parseCommaSeparatedValues(environment.MCP_ALLOWED_HOSTNAMES);
    const allowedSet = new Set<string>(DEFAULT_LOOPBACK_HOSTNAMES);

    const resourceHostname = this.extractHostnameFromUrl(environment.MCP_RESOURCE_URL);
    if (resourceHostname) {
      allowedSet.add(resourceHostname.toLowerCase());
    }

    if (configuredEntries.length === 0) {
      if (requestUrl.hostname.toLowerCase().endsWith(".workers.dev")) {
        allowedSet.add(requestUrl.hostname.toLowerCase());
      }
    } else {
      for (const expandedHostname of this.expandHostnamePatterns(configuredEntries, requestUrl.hostname)) {
        allowedSet.add(expandedHostname);
      }
    }

    return [...allowedSet];
  }

  /**
   * @description Builds the non-wildcard `allowedOriginHostnames` allowlist for `Origin` validation
   * by combining `MCP_ALLOWED_ORIGIN_HOSTNAMES`, exact `MCP_CORS_ORIGIN` matches, exact `MCP_RESOURCE_URL` origin matches,
   * loopback defaults, and expanded `*.workers.dev` matches.
   * @param request Incoming HTTP request.
   * @param environment MCP Worker environment bindings.
   * @returns Deduplicated list of permitted `Origin` hostnames (never containing `"*"`).
   */
  private resolveAllowedOriginHostnames(request: Request, environment: McpWorkerEnvironment): string[] {
    const requestUrl = new URL(request.url);
    const rawOriginHeader = request.headers.get("origin") ?? undefined;
    const incomingOrigin = this.extractOriginFromUrl(rawOriginHeader);
    const incomingOriginHostname = this.extractHostnameFromUrl(rawOriginHeader);
    const normalizedIncomingHostname = incomingOriginHostname?.toLowerCase();
    const configuredEntries = this.parseCommaSeparatedValues(environment.MCP_ALLOWED_ORIGIN_HOSTNAMES);
    const allowedSet = new Set<string>(DEFAULT_LOOPBACK_HOSTNAMES);

    // Enforce exact scheme+host+port matching against MCP_RESOURCE_URL so same-host scheme/port downgrades are rejected.
    const resourceOrigin = this.extractOriginFromUrl(environment.MCP_RESOURCE_URL);
    if (resourceOrigin && incomingOrigin === resourceOrigin && normalizedIncomingHostname) {
      allowedSet.add(normalizedIncomingHostname);
    }

    // Enforce exact scheme+host+port matching for origins authorized via MCP_CORS_ORIGIN.
    const configuredCorsOrigins = this.parseCommaSeparatedValues(environment.MCP_CORS_ORIGIN)
      .map((entry) => this.extractOriginFromUrl(entry))
      .filter((originValue): originValue is string => Boolean(originValue));

    if (incomingOrigin && normalizedIncomingHostname && configuredCorsOrigins.includes(incomingOrigin)) {
      allowedSet.add(normalizedIncomingHostname);
    }

    if (configuredEntries.length === 0) {
      if (requestUrl.hostname.toLowerCase().endsWith(".workers.dev") && incomingOrigin === requestUrl.origin) {
        allowedSet.add(requestUrl.hostname.toLowerCase());
      }
    } else {
      for (const expandedHostname of this.expandHostnamePatterns(configuredEntries, incomingOriginHostname)) {
        allowedSet.add(expandedHostname);
      }
    }

    // Reject scheme/port mismatches on non-loopback hostnames explicitly pinned via MCP_CORS_ORIGIN even when listed in MCP_ALLOWED_ORIGIN_HOSTNAMES.
    if (normalizedIncomingHostname && !DEFAULT_LOOPBACK_HOSTNAMES.includes(normalizedIncomingHostname)) {
      const configuredCorsHostnames = new Set(
        configuredCorsOrigins.map((originValue) => this.extractHostnameFromUrl(originValue)?.toLowerCase()).filter((hostname): hostname is string => Boolean(hostname)),
      );
      if (configuredCorsHostnames.has(normalizedIncomingHostname) && (!incomingOrigin || !configuredCorsOrigins.includes(incomingOrigin))) {
        allowedSet.delete(normalizedIncomingHostname);
      }
    }

    return [...allowedSet];
  }

  /**
   * @description Builds strict modern-only `McpCorsOptions` overriding every default field in `agents/mcp/server`
   * so legacy `GET`, `DELETE`, session headers, and wildcard `"*"` origins are never emitted.
   * When `MCP_CORS_ORIGIN` is explicitly configured, only matching configured origins are echoed (falling back to the first configured origin).
   * When `MCP_CORS_ORIGIN` is unset, valid HTTP/HTTPS incoming origins matching `allowedOriginHostnames` (including `MCP_ALLOWED_ORIGIN_HOSTNAMES`)
   * are echoed, falling back to `MCP_RESOURCE_URL` origin or `http://localhost:8787`.
   * @param request Incoming HTTP request.
   * @param environment MCP Worker environment bindings.
   * @returns Complete non-wildcard `McpCorsOptions` object for `createMcpHandler`.
   */
  private resolveCorsOptions(request: Request, environment: McpWorkerEnvironment): McpCorsOptions {
    const configuredOrigins = this.parseCommaSeparatedValues(environment.MCP_CORS_ORIGIN)
      .map((entry) => this.extractOriginFromUrl(entry))
      .filter((originValue): originValue is string => Boolean(originValue));

    const resourceOrigin = this.extractOriginFromUrl(environment.MCP_RESOURCE_URL);
    const fallbackOrigin = resourceOrigin ?? "http://localhost:8787";
    const incomingOrigin = this.extractOriginFromUrl(request.headers.get("origin") ?? undefined);

    let resolvedOrigin: string;
    if (configuredOrigins.length > 0) {
      resolvedOrigin = incomingOrigin && configuredOrigins.includes(incomingOrigin) ? incomingOrigin : configuredOrigins[0];
    } else {
      const allowedOriginHostnames = this.resolveAllowedOriginHostnames(request, environment);
      const incomingOriginHostname = this.extractHostnameFromUrl(incomingOrigin);
      const isAllowedIncomingOrigin = Boolean(incomingOrigin && incomingOriginHostname && allowedOriginHostnames.includes(incomingOriginHostname));
      resolvedOrigin = isAllowedIncomingOrigin && incomingOrigin ? incomingOrigin : fallbackOrigin;
    }

    return {
      origin: resolvedOrigin,
      methods: ALLOWED_MCP_CORS_METHODS,
      headers: ALLOWED_MCP_CORS_HEADERS,
      exposeHeaders: "",
      maxAge: 86400,
    };
  }

  /**
   * @description Instantiates a fresh stateless `McpServer` populated with server metadata, usage instructions,
   * cache hints (`server/discover` and `tools/list`), and all active domain tools with full titles and annotations.
   * @param requestOrigin Origin URL of the incoming request used to build absolute server icon URLs.
   * @param toolDispatcher Application service executing tool calls.
   * @param toolRegistry Application service providing active MCP tool definitions.
   * @param enabledToolsets Comma-separated list of enabled toolsets.
   * @param dispatchContext Optional per-request auth context and authInfo used for fail-closed caller identity resolution.
   * @returns Configured `McpServer` instance ready to serve a single request exchange.
   */
  private createMcpServer(
    requestOrigin: string,
    toolDispatcher: ToolDispatcherService,
    toolRegistry: ToolRegistryService,
    enabledToolsets: string,
    dispatchContext?: McpRequestDispatchContext,
  ): McpServer {
    const mcpServer = new McpServer(
      {
        name: "Azure DevOps MCP",
        title: "Azure DevOps MCP",
        version: "1.0.0",
        icons: [
          {
            src: `${requestOrigin}/logo.png`,
            mimeType: "image/png",
            sizes: ["192x192"],
          },
          {
            src: `${requestOrigin}/logo.jpg`,
            mimeType: "image/jpeg",
            sizes: ["384x384"],
          },
        ],
      },
      {
        instructions: MCP_SERVER_INSTRUCTIONS,
        cacheHints: {
          "server/discover": {
            ttlMs: 300000,
            cacheScope: "public",
          },
          "tools/list": {
            ttlMs: 300000,
            cacheScope: "public",
          },
        },
      },
    );

    const toolDefinitions = toolRegistry.getToolDefinitions(enabledToolsets);

    for (const toolDefinition of toolDefinitions) {
      const inputSchema = convertInputSchemaToZodObject(toolDefinition.inputSchema);

      mcpServer.registerTool(
        toolDefinition.name,
        {
          title: toolDefinition.title,
          description: toolDefinition.description,
          inputSchema,
          annotations: toolDefinition.annotations,
        },
        async (toolArguments) => {
          try {
            const authProperties = getMcpAuthContext()?.props as Partial<AuthenticatedUserProps> | undefined;
            const rawAuthInfoUserId = dispatchContext?.authInfo?.extra?.userId;
            const authInfoUserId = typeof rawAuthInfoUserId === "string" ? rawAuthInfoUserId : undefined;
            const callerUserId = authProperties?.userId?.trim() || dispatchContext?.authContext?.props?.userId?.trim() || authInfoUserId?.trim();
            if (!callerUserId) {
              return {
                isError: true,
                content: [
                  {
                    type: "text" as const,
                    text: "Unauthorized: authenticated user identity (userId) is missing from request context.",
                  },
                ],
              };
            }

            const toolResult = await toolDispatcher.executeTool(toolDefinition.name, toolArguments as Record<string, unknown>, callerUserId);
            return {
              content: toolResult.content,
              isError: toolResult.isError,
            };
          } catch (executionError: unknown) {
            const errorMessage = executionError instanceof Error ? executionError.message : String(executionError);
            return {
              isError: true,
              content: [
                {
                  type: "text" as const,
                  text: `[AZURE DEVOPS ERROR] ${errorMessage}`,
                },
              ],
            };
          }
        },
      );
    }

    return mcpServer;
  }
}
