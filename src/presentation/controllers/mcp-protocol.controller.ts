import { isJsonContentType, McpServer, originValidationResponse, ProtocolError, ProtocolErrorCode, type AuthInfo, type McpRequestContext } from "@modelcontextprotocol/server";
import { SkillsExtension, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { z } from "zod";
import type { SkillManagementService } from "../../application/services/skill-management.service";
import type { ToolDispatcherService } from "../../application/services/tool-dispatcher.service";
import type { ToolRegistryService } from "../../application/services/tool-registry.service";
import { SKILL_ENTRY_FILE_NAME, SKILL_EXTENSION_ID } from "../../domain/constants/skill.constants";
import type { AuthenticatedUserProps, McpWorkerEnvironment } from "../../domain/models/environment.model";
import type { SkillSummaryRecord } from "../../domain/models/skill.model";
import { buildSkillResourceUri } from "../../domain/services/skill-frontmatter.service";
import { convertInputSchemaToZodObject } from "../adapters/json-schema-to-zod.adapter";
import {
  ALLOWED_MCP_CORS_HEADERS,
  ALLOWED_MCP_CORS_METHODS,
  CANONICAL_MCP_ROUTE_PATH,
  DEFAULT_FALLBACK_CORS_ORIGIN,
  DEFAULT_LOOPBACK_HOSTNAMES,
  HttpProtocolStatusCode,
  JSON_RPC_VERSION,
  JsonRpcProtocolErrorCode,
  MAX_INSPECTED_JSON_RPC_BODY_BYTES,
  MCP_CACHE_HINT_TTL_MILLISECONDS,
  MCP_CACHE_SCOPE_PRIVATE,
  MCP_CACHE_SCOPE_PUBLIC,
  MCP_CORS_MAX_AGE_SECONDS,
  MCP_META_CLIENT_CAPABILITIES_KEY,
  MCP_PROTOCOL_ERROR_MESSAGES,
  MCP_SERVER_INSTRUCTIONS,
  MCP_SERVER_INSTRUCTIONS_LEGACY,
  MCP_SERVER_NAME,
  MCP_SERVER_TITLE,
  MCP_SERVER_VERSION,
  MCP_SKILL_CACHE_HINT_TTL_MILLISECONDS,
  McpProtocolVersion,
} from "../constants/mcp-protocol.constants";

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
 * `@modelcontextprotocol/server` v2 and Cloudflare `agents/mcp/server` dual-protocol stateless handler
 * supporting MCP `2026-07-28` (`modern` envelope lane) and MCP `2025-11-25` (`legacy` stateless lane).
 */
export class McpProtocolController {
  /**
   * @description Applies the strict stateless non-wildcard CORS policy and `Vary: Origin` header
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
        legacy: "stateless",
        allowedHostnames,
        allowedOriginHostnames,
        corsOptions,
      },
    );

    const preflightResponse = await preflightHandler.fetch(request);
    return this.applyStrictCorsHeaders(preflightResponse, request, environment);
  }

  /**
   * @description Handles incoming MCP HTTP requests across both protocol revision `2026-07-28` (`modern`)
   * and protocol revision `2025-11-25` (`legacy: "stateless"`), enforcing `Content-Type: application/json` (`415`)
   * and rejecting JSON-RPC batch arrays (`400 -32600`) before dispatching into `createMcpHandler`.
   * @param request Incoming HTTP request targeting `/mcp`.
   * @param environment MCP Worker environment bindings.
   * @param toolDispatcher Application service executing tool calls.
   * @param toolRegistry Application service providing active MCP tool definitions.
   * @param enabledToolsets Comma-separated list of enabled toolsets.
   * @param dispatchContext Optional per-request auth context, pre-parsed JSON body, auth info, and execution context.
   * @param skillManagementService Optional application service exposing dynamic D1-backed skills, resources, and prompts.
   * @returns Promise resolving to the MCP protocol HTTP Response.
   */
  public async handleMcpRequest(
    request: Request,
    environment: McpWorkerEnvironment,
    toolDispatcher: ToolDispatcherService,
    toolRegistry: ToolRegistryService,
    enabledToolsets: string,
    dispatchContext?: McpRequestDispatchContext,
    skillManagementService?: SkillManagementService,
  ): Promise<Response> {
    const requestUrl = new URL(request.url);
    const allowedHostnames = this.resolveAllowedAllowedHostnamesIfPresent(requestUrl, environment);
    const allowedOriginHostnames = this.resolveAllowedOriginHostnames(request, environment);
    const corsOptions = this.resolveCorsOptions(request, environment);

    let inspectedBody: unknown = dispatchContext?.parsedBody;

    if (request.method.toUpperCase() === "POST") {
      // Enforce Media Type check before transport Accept negotiation so non-JSON POSTs always return 415 instead of 406.
      if (!isJsonContentType(request.headers.get("content-type"))) {
        return this.applyStrictCorsHeaders(
          this.createJsonRpcProtocolErrorResponse(HttpProtocolStatusCode.UnsupportedMediaType, JsonRpcProtocolErrorCode.InvalidRequest, MCP_PROTOCOL_ERROR_MESSAGES.UNSUPPORTED_MEDIA_TYPE),
          request,
          environment,
        );
      }

      if (inspectedBody === undefined) {
        inspectedBody = await this.readBoundedJsonBody(request);
      }

      // Reject JSON-RPC batch arrays on both 2026-07-28 and 2025-11-25 to enforce protocol compliance and close scope bypasses.
      if (Array.isArray(inspectedBody)) {
        return this.applyStrictCorsHeaders(
          this.createJsonRpcProtocolErrorResponse(HttpProtocolStatusCode.BadRequest, JsonRpcProtocolErrorCode.InvalidRequest, MCP_PROTOCOL_ERROR_MESSAGES.JSON_RPC_BATCH_NOT_SUPPORTED),
          request,
          environment,
        );
      }
    }

    const clientDeclaresNativeSkillsExtension = this.hasNativeSkillsClientCapability(inspectedBody);

    // Preload lightweight enabled skill metadata once per request (no file text bodies) for deterministic capabilities and discovery.
    const enabledSkills = skillManagementService ? await skillManagementService.listEnabledSkills() : [];

    // Construct a dual-protocol stateless handler selecting era-scoped supportedProtocolVersions per request.
    const statelessHandler = createMcpHandler(
      (requestContext: McpRequestContext) =>
        this.createMcpServer(
          requestContext.era,
          requestUrl.origin,
          toolDispatcher,
          toolRegistry,
          enabledToolsets,
          dispatchContext,
          skillManagementService,
          enabledSkills,
          clientDeclaresNativeSkillsExtension,
        ),
      {
        route: CANONICAL_MCP_ROUTE_PATH,
        legacy: "stateless",
        allowedHostnames,
        allowedOriginHostnames,
        corsOptions,
        authContext: dispatchContext?.authContext,
        onerror: (protocolError: Error): void => {
          console.error("[MCP Protocol Error]", protocolError.message);
        },
      },
    );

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
   * @description Builds a standard JSON-RPC 2.0 HTTP error response for inbound transport and batch guard rejections.
   * @param httpStatus HTTP response status code.
   * @param errorCode JSON-RPC 2.0 error code integer.
   * @param errorMessage Concise diagnostic error message.
   * @returns HTTP Response containing the serialized JSON-RPC error object.
   */
  private createJsonRpcProtocolErrorResponse(httpStatus: number, errorCode: number, errorMessage: string): Response {
    return Response.json(
      {
        jsonrpc: JSON_RPC_VERSION,
        id: null,
        error: {
          code: errorCode,
          message: errorMessage,
        },
      },
      { status: httpStatus },
    );
  }

  /**
   * @description Checks whether an unknown runtime value is a non-null, non-array plain object record.
   * @param value Candidate value to inspect.
   * @returns `true` when `value` is a plain object record; `false` otherwise.
   */
  private isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  /**
   * @description Determines whether a parsed JSON-RPC request explicitly declares the SEP-2640
   * `io.modelcontextprotocol/skills` extension inside `params._meta["io.modelcontextprotocol/clientCapabilities"].extensions`.
   * @param parsedBody Pre-parsed JSON-RPC request payload.
   * @returns `true` when `extensions["io.modelcontextprotocol/skills"]` is a plain object; `false` otherwise.
   */
  private hasNativeSkillsClientCapability(parsedBody: unknown): boolean {
    if (!this.isPlainRecord(parsedBody) || !this.isPlainRecord(parsedBody.params) || !this.isPlainRecord(parsedBody.params._meta)) {
      return false;
    }

    const clientCapabilities = parsedBody.params._meta[MCP_META_CLIENT_CAPABILITIES_KEY];
    if (!this.isPlainRecord(clientCapabilities) || !this.isPlainRecord(clientCapabilities.extensions)) {
      return false;
    }

    return this.isPlainRecord(clientCapabilities.extensions[SKILL_EXTENSION_ID]);
  }

  /**
   * @description Safely inspects an unparsed `POST /mcp` request body up to `MAX_INSPECTED_JSON_RPC_BODY_BYTES`
   * on a cloned stream to detect disallowed JSON-RPC batch arrays and extract `_meta` capabilities
   * without consuming the original request body. Oversized, empty, or malformed JSON payloads return `undefined`
   * so downstream handlers emit `413` or `-32700`.
   * @param request Incoming HTTP `POST` request.
   * @returns Promise resolving to the parsed JSON value when valid and within limits, or `undefined` otherwise.
   */
  private async readBoundedJsonBody(request: Request): Promise<unknown> {
    const rawContentLength = request.headers.get("content-length");
    if (rawContentLength !== null) {
      const declaredContentLength = Number(rawContentLength);
      if (Number.isFinite(declaredContentLength) && declaredContentLength > MAX_INSPECTED_JSON_RPC_BODY_BYTES) {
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
        if (totalBytesRead > MAX_INSPECTED_JSON_RPC_BODY_BYTES) {
          exceededLimit = true;
          // Do not await `streamReader.cancel()` on a teed clone because its promise waits for the sibling branch.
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

      return JSON.parse(decodedText) as unknown;
    } catch {
      return undefined;
    }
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
   * @description Resolves the `Host` header allowlist for `handleMcpRequest`, delegating to `resolveAllowedHostnames`.
   * @param requestUrl Parsed URL of the incoming HTTP request.
   * @param environment MCP Worker environment bindings.
   * @returns Deduplicated list of permitted `Host` header hostnames.
   */
  private resolveAllowedAllowedHostnamesIfPresent(requestUrl: URL, environment: McpWorkerEnvironment): string[] {
    return this.resolveAllowedHostnames(requestUrl, environment);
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
   * @description Builds strict stateless `McpCorsOptions` overriding every default field in `agents/mcp/server`
   * so legacy `GET`, `DELETE`, session headers, and wildcard `"*"` origins are never emitted.
   * When `MCP_CORS_ORIGIN` is explicitly configured, only matching configured origins are echoed (falling back to the first configured origin).
   * When `MCP_CORS_ORIGIN` is unset, valid HTTP/HTTPS incoming origins matching `allowedOriginHostnames` (including `MCP_ALLOWED_ORIGIN_HOSTNAMES`)
   * are echoed, falling back to `MCP_RESOURCE_URL` origin or `DEFAULT_FALLBACK_CORS_ORIGIN`.
   * @param request Incoming HTTP request.
   * @param environment MCP Worker environment bindings.
   * @returns Complete non-wildcard `McpCorsOptions` object for `createMcpHandler`.
   */
  private resolveCorsOptions(request: Request, environment: McpWorkerEnvironment): McpCorsOptions {
    const configuredOrigins = this.parseCommaSeparatedValues(environment.MCP_CORS_ORIGIN)
      .map((entry) => this.extractOriginFromUrl(entry))
      .filter((originValue): originValue is string => Boolean(originValue));

    const resourceOrigin = this.extractOriginFromUrl(environment.MCP_RESOURCE_URL);
    const fallbackOrigin = resourceOrigin ?? DEFAULT_FALLBACK_CORS_ORIGIN;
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
      maxAge: MCP_CORS_MAX_AGE_SECONDS,
    };
  }

  /**
   * @description Instantiates a fresh stateless `McpServer` tailored to the classified protocol era (`modern` `2026-07-28`
   * or `legacy` `2025-11-25`) and populated with server metadata, icons, usage instructions, capability-filtered domain tools,
   * SEP-2640 Skills (`io.modelcontextprotocol/skills`), `skill://` resources, and skill-backed MCP prompts.
   * @param protocolEra Protocol era classified for this request by `createMcpHandler`.
   * @param requestOrigin Origin URL of the incoming request used to build absolute server icon URLs.
   * @param toolDispatcher Application service executing tool calls.
   * @param toolRegistry Application service providing active MCP tool definitions.
   * @param enabledToolsets Comma-separated list of enabled toolsets.
   * @param dispatchContext Optional per-request auth context and authInfo used for fail-closed caller identity resolution.
   * @param skillManagementService Optional application service managing dynamic skills in D1.
   * @param enabledSkills Preloaded lightweight metadata for active skills.
   * @param clientDeclaresNativeSkillsExtension Whether the caller declared `io.modelcontextprotocol/skills` in request `_meta`.
   * @returns Configured `McpServer` instance ready to serve a single request exchange.
   */
  private createMcpServer(
    protocolEra: McpRequestContext["era"],
    requestOrigin: string,
    toolDispatcher: ToolDispatcherService,
    toolRegistry: ToolRegistryService,
    enabledToolsets: string,
    dispatchContext?: McpRequestDispatchContext,
    skillManagementService?: SkillManagementService,
    enabledSkills: readonly SkillSummaryRecord[] = [],
    clientDeclaresNativeSkillsExtension = false,
  ): McpServer {
    const supportsNativeSkillsExtension = protocolEra === "modern" && clientDeclaresNativeSkillsExtension;
    const includeSkillFallbackTools = Boolean(skillManagementService) && !supportsNativeSkillsExtension;

    // Isolate supportedProtocolVersions by era so `modern` serves strictly `2026-07-28` and `legacy` serves strictly `2025-11-25`.
    const serverOptions =
      protocolEra === "modern"
        ? {
            supportedProtocolVersions: [McpProtocolVersion.Modern20260728],
            instructions: MCP_SERVER_INSTRUCTIONS,
            capabilities: {
              prompts: { listChanged: false },
              resources: { listChanged: false },
            },
            cacheHints: {
              "server/discover": {
                ttlMs: MCP_CACHE_HINT_TTL_MILLISECONDS,
                cacheScope: MCP_CACHE_SCOPE_PUBLIC,
              },
              "tools/list": {
                ttlMs: MCP_CACHE_HINT_TTL_MILLISECONDS,
                // Vary tools/list cache per client capability set so fallback skill tools are never leaked or hidden across callers.
                cacheScope: MCP_CACHE_SCOPE_PRIVATE,
              },
              "resources/list": {
                ttlMs: MCP_SKILL_CACHE_HINT_TTL_MILLISECONDS,
                cacheScope: MCP_CACHE_SCOPE_PUBLIC,
              },
              "resources/read": {
                ttlMs: MCP_SKILL_CACHE_HINT_TTL_MILLISECONDS,
                cacheScope: MCP_CACHE_SCOPE_PUBLIC,
              },
              "prompts/list": {
                ttlMs: MCP_SKILL_CACHE_HINT_TTL_MILLISECONDS,
                cacheScope: MCP_CACHE_SCOPE_PUBLIC,
              },
            },
          }
        : {
            supportedProtocolVersions: [McpProtocolVersion.Legacy20251125],
            instructions: MCP_SERVER_INSTRUCTIONS_LEGACY,
            capabilities: {
              prompts: { listChanged: false },
              resources: { listChanged: false },
            },
          };

    const mcpServer = new McpServer(
      {
        name: MCP_SERVER_NAME,
        title: MCP_SERVER_TITLE,
        version: MCP_SERVER_VERSION,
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
      serverOptions,
    );

    const toolDefinitions = toolRegistry.getToolDefinitions(enabledToolsets, { includeSkillFallbackTools });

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

    this.attachDynamicSkillsAndPrompts(mcpServer, skillManagementService, enabledSkills);

    return mcpServer;
  }

  /**
   * @description Attaches the official SEP-2640 `SkillsExtension` (`io.modelcontextprotocol/skills`) backed by
   * preloaded D1 skill metadata and lazy file reads, and registers MCP Prompts for enabled skills with `promptName`.
   * @param mcpServer Target `McpServer` instance being constructed for the request.
   * @param skillManagementService Optional dynamic skills application service.
   * @param enabledSkills Preloaded lightweight metadata for active skills.
   */
  private attachDynamicSkillsAndPrompts(mcpServer: McpServer, skillManagementService: SkillManagementService | undefined, enabledSkills: readonly SkillSummaryRecord[]): void {
    const skillSource: SkillSource = {
      list: async ({ cursor }) => {
        if (!skillManagementService) {
          return { skills: [] };
        }
        try {
          return skillManagementService.paginateEnabledSkills(enabledSkills, cursor);
        } catch (error: unknown) {
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, error instanceof Error ? error.message : String(error));
        }
      },
      get: async (uri) => (skillManagementService ? skillManagementService.findEnabledSkillByUri(enabledSkills, uri) : undefined),
      read: async (uri) => (skillManagementService ? skillManagementService.readEnabledResource(uri) : undefined),
      listResources: async () =>
        enabledSkills.flatMap((skillSummary) =>
          skillSummary.files.map((fileMetadata) => ({
            uri: buildSkillResourceUri(skillSummary.slug, fileMetadata.relativePath),
            name: `${skillSummary.slug}/${fileMetadata.relativePath}`,
            title: fileMetadata.relativePath === SKILL_ENTRY_FILE_NAME ? skillSummary.name : `${skillSummary.name} (${fileMetadata.relativePath})`,
            description: fileMetadata.relativePath === SKILL_ENTRY_FILE_NAME ? skillSummary.description : `Supporting resource for ${skillSummary.name}`,
            mimeType: fileMetadata.mimeType,
          })),
        ),
    };

    const skillsExtension = new SkillsExtension({
      source: skillSource,
      strict: true,
      cacheHint: {
        ttlMs: MCP_SKILL_CACHE_HINT_TTL_MILLISECONDS,
        cacheScope: MCP_CACHE_SCOPE_PUBLIC,
      },
    });
    skillsExtension.attach(mcpServer);

    if (!skillManagementService) {
      return;
    }

    for (const skillSummary of enabledSkills) {
      if (!skillSummary.promptName) {
        continue;
      }

      if (skillSummary.promptArguments.length === 0) {
        mcpServer.registerPrompt(
          skillSummary.promptName,
          {
            title: skillSummary.promptTitle ?? skillSummary.name,
            description: skillSummary.promptDescription ?? skillSummary.description,
          },
          async () => skillManagementService.renderEnabledSkillPrompt(skillSummary, {}),
        );
        continue;
      }

      const argumentShape: Record<string, z.ZodType> = {};
      for (const promptArgument of skillSummary.promptArguments) {
        let fieldSchema: z.ZodType = z.string();
        if (promptArgument.description) {
          fieldSchema = fieldSchema.describe(promptArgument.description);
        }
        argumentShape[promptArgument.name] = promptArgument.required ? fieldSchema : fieldSchema.optional();
      }

      mcpServer.registerPrompt(
        skillSummary.promptName,
        {
          title: skillSummary.promptTitle ?? skillSummary.name,
          description: skillSummary.promptDescription ?? skillSummary.description,
          argsSchema: argumentShape,
        },
        async (promptArguments) => skillManagementService.renderEnabledSkillPrompt(skillSummary, promptArguments as Record<string, unknown>),
      );
    }
  }
}
