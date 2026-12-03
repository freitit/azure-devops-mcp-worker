/**
 * @description Supported Model Context Protocol (MCP) wire revisions served on the `/mcp` endpoint.
 */
export enum McpProtocolVersion {
  /**
   * @description Modern stateless envelope protocol revision (`2026-07-28`).
   */
  Modern20260728 = "2026-07-28",

  /**
   * @description Backward-compatible stateless Streamable HTTP protocol revision (`2025-11-25`).
   */
  Legacy20251125 = "2025-11-25",
}

/**
 * @description Normative JSON-RPC 2.0 protocol error codes emitted by inbound transport validation guards.
 */
export enum JsonRpcProtocolErrorCode {
  /**
   * @description JSON-RPC `-32600` Invalid Request (used for disallowed batch arrays and malformed envelopes).
   */
  InvalidRequest = -32600,
}

/**
 * @description Standard HTTP status codes emitted by the MCP protocol controller and resource server wrapper.
 */
export enum HttpProtocolStatusCode {
  /**
   * @description HTTP 200 OK.
   */
  Ok = 200,

  /**
   * @description HTTP 204 No Content.
   */
  NoContent = 204,

  /**
   * @description HTTP 400 Bad Request.
   */
  BadRequest = 400,

  /**
   * @description HTTP 405 Method Not Allowed.
   */
  MethodNotAllowed = 405,

  /**
   * @description HTTP 415 Unsupported Media Type.
   */
  UnsupportedMediaType = 415,
}

/**
 * @description JSON-RPC protocol version identifier string (`"2.0"`).
 */
export const JSON_RPC_VERSION = "2.0";

/**
 * @description Canonical MCP HTTP endpoint pathname enforced by `createMcpHandler` and `OAuthResourceServer`.
 */
export const CANONICAL_MCP_ROUTE_PATH = "/mcp";

/**
 * @description Safe loopback hostnames always permitted for local development and tests.
 */
export const DEFAULT_LOOPBACK_HOSTNAMES: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

/**
 * @description Default fallback CORS origin used when neither `MCP_CORS_ORIGIN` nor `MCP_RESOURCE_URL` provides a valid HTTP(S) origin.
 */
export const DEFAULT_FALLBACK_CORS_ORIGIN = "http://localhost:8787";

/**
 * @description Strict HTTP methods allowed by CORS for the stateless `/mcp` endpoint.
 */
export const ALLOWED_MCP_CORS_METHODS = "POST, OPTIONS";

/**
 * @description Strict HTTP headers allowed by CORS for the `/mcp` endpoint without legacy session headers.
 */
export const ALLOWED_MCP_CORS_HEADERS = "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Param-project";

/**
 * @description Maximum CORS preflight cache age in seconds (24 hours).
 */
export const MCP_CORS_MAX_AGE_SECONDS = 86_400;

/**
 * @description Cache hint TTL in milliseconds (5 minutes) advertised on modern `2026-07-28` cacheable RPC responses.
 */
export const MCP_CACHE_HINT_TTL_MILLISECONDS = 300_000;

/**
 * @description Cache hint TTL in milliseconds (1 minute) advertised on dynamic D1-backed skills, resources, and prompts.
 */
export const MCP_SKILL_CACHE_HINT_TTL_MILLISECONDS = 60_000;

/**
 * @description Cache scope value advertised on modern `2026-07-28` public metadata responses (`server/discover`, `resources/*`, `prompts/list`).
 */
export const MCP_CACHE_SCOPE_PUBLIC = "public" as const;

/**
 * @description Cache scope value advertised on modern `2026-07-28` `tools/list` responses because tool visibility
 * adapts per request based on declared `io.modelcontextprotocol/clientCapabilities`.
 */
export const MCP_CACHE_SCOPE_PRIVATE = "private" as const;

/**
 * @description Reserved MCP `2026-07-28` `params._meta` key carrying per-request client capabilities.
 */
export const MCP_META_CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";

/**
 * @description Maximum JSON-RPC request body size in bytes (4 MiB) inspected upstream before delegating to `createMcpHandler`.
 */
export const MAX_INSPECTED_JSON_RPC_BODY_BYTES = 4_194_304;

/**
 * @description Canonical MCP server implementation identifier.
 */
export const MCP_SERVER_NAME = "Azure DevOps MCP";

/**
 * @description Human-readable MCP server display title.
 */
export const MCP_SERVER_TITLE = "Azure DevOps MCP";

/**
 * @description Semantic version string advertised by the MCP server implementation.
 */
export const MCP_SERVER_VERSION = "1.0.0";

/**
 * @description Server usage instructions returned in `server/discover` (`2026-07-28`)
 * describing OAuth scopes, Telegram Human-in-the-Loop workflow TTLs, and native SEP-2640 Skills over MCP.
 */
export const MCP_SERVER_INSTRUCTIONS =
  "Azure DevOps MCP server (protocols 2026-07-28 and 2025-11-25). Read tools and action_get_status require scope mcp:read (or mcp:write). Mutating *_write tools require scope mcp:write and stage a Hold action with a 15-minute TTL for Telegram Human-in-the-Loop approval; poll progress with action_get_status. Dynamic workflows are exposed via SEP-2640 (skills/list, skills/get), skill:// resources, and MCP prompts.";

/**
 * @description Server usage instructions returned in `initialize` (`2025-11-25`)
 * describing OAuth scopes, Telegram Human-in-the-Loop workflow TTLs, and fallback skill tools (`skill_list`, `skill_read`).
 */
export const MCP_SERVER_INSTRUCTIONS_LEGACY =
  "Azure DevOps MCP server (protocols 2026-07-28 and 2025-11-25). Read tools and action_get_status require scope mcp:read (or mcp:write). Mutating *_write tools require scope mcp:write and stage a Hold action with a 15-minute TTL for Telegram Human-in-the-Loop approval; poll progress with action_get_status. Dynamic workflows are exposed via skill_list and skill_read tools, skill:// resources, and MCP prompts.";

/**
 * @description Standardized protocol error messages emitted by inbound HTTP and JSON-RPC validation guards.
 */
export const MCP_PROTOCOL_ERROR_MESSAGES = {
  /**
   * @description Returned with HTTP 415 when a `POST /mcp` request does not specify `application/json`.
   */
  UNSUPPORTED_MEDIA_TYPE: "Unsupported Media Type: Content-Type must be application/json",

  /**
   * @description Returned with HTTP 400 / JSON-RPC `-32600` when a `POST /mcp` request carries a JSON-RPC batch array.
   */
  JSON_RPC_BATCH_NOT_SUPPORTED: "Bad Request: JSON-RPC batches are not supported by this endpoint",
} as const;
