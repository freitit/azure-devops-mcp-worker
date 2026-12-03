import type { McpToolAvailabilityPolicy } from "../constants/mcp-tool.constants";

/**
 * @description Required OAuth 2.1 scope level for invoking an MCP tool.
 */
export type McpToolRequiredScope = "mcp:read" | "mcp:write";

/**
 * @description Filtering context controlling which conditional MCP tools are included in `tools/list`.
 */
export interface McpToolFilterContext {
  /**
   * @description Whether fallback skill discovery/read tools (`skill_list`, `skill_read`) should be included
   * in the active tool list (`true` for legacy `2025-11-25` clients and `2026-07-28` clients that do not declare
   * the `io.modelcontextprotocol/skills` extension; `false` for `2026-07-28` clients declaring native skills support).
   */
  includeSkillFallbackTools: boolean;
}

/**
 * @description Behavioral annotation hints describing an MCP tool's side effects and interaction model.
 */
export interface McpToolAnnotations {
  /**
   * @description Optional human-readable display title override for the tool.
   */
  title?: string;

  /**
   * @description Indicates whether the tool only reads state without mutating external systems.
   */
  readOnlyHint?: boolean;

  /**
   * @description Indicates whether the tool may perform destructive, irreversible mutations.
   */
  destructiveHint?: boolean;

  /**
   * @description Indicates whether repeated calls with identical arguments produce the same outcome.
   */
  idempotentHint?: boolean;

  /**
   * @description Indicates whether the tool interacts with external systems outside the local MCP runtime.
   */
  openWorldHint?: boolean;
}

/**
 * @description Property schema contract for an MCP tool input property conforming to JSON Schema 2020-12.
 */
export interface McpToolProperty {
  /**
   * @description JSON Schema 2020-12 primitive or container type descriptor.
   */
  "type"?: "string" | "number" | "integer" | "boolean" | "array" | "object";

  /**
   * @description Optional list of allowed literal string values.
   */
  "enum"?: readonly string[];

  /**
   * @description Optional default value applied when the property is omitted.
   */
  "default"?: unknown;

  /**
   * @description Optional human-readable description surfaced to LLM clients.
   */
  "description"?: string;

  /**
   * @description Optional element schema when the property type is 'array'.
   */
  "items"?: McpToolProperty;

  /**
   * @description Optional nested property schemas when the property type is 'object'.
   */
  "properties"?: Record<string, McpToolProperty>;

  /**
   * @description Optional list of required nested property names when the property type is 'object'.
   */
  "required"?: string[];

  /**
   * @description Controls whether unlisted properties are allowed on nested object schemas.
   */
  "additionalProperties"?: boolean | McpToolProperty;

  /**
   * @description Optional custom HTTP parameter header suffix (`Mcp-Param-{Name}`) used by MCP `2026-07-28` clients
   * to mirror primitive non-secret argument values for gateway/WAF inspection.
   */
  "x-mcp-header"?: string;
}

/**
 * @description Input schema contract for an MCP tool definition conforming to JSON Schema 2020-12.
 */
export interface McpToolInputSchema {
  /**
   * @description Schema type descriptor, fixed to 'object'.
   */
  type: "object";

  /**
   * @description Record of property definitions for tool arguments.
   */
  properties: Record<string, McpToolProperty>;

  /**
   * @description Optional array of required property names.
   */
  required?: string[];

  /**
   * @description Controls whether unlisted top-level properties are permitted by the schema.
   */
  additionalProperties?: boolean;
}

/**
 * @description MCP Tool definition metadata presented to LLM agents during tool discovery.
 */
export interface McpToolDefinition {
  /**
   * @description Unique identifier and name of the MCP tool.
   */
  name: string;

  /**
   * @description Human-readable display title of the MCP tool.
   */
  title: string;

  /**
   * @description Human-readable functional description of the tool for the LLM agent.
   */
  description: string;

  /**
   * @description JSON Schema 2020-12 describing accepted input arguments.
   */
  inputSchema: McpToolInputSchema;

  /**
   * @description Behavioral annotation hints advertised in MCP tool discovery.
   */
  annotations: McpToolAnnotations;

  /**
   * @description Minimum OAuth 2.1 scope required to invoke this tool.
   */
  requiredScope: McpToolRequiredScope;

  /**
   * @description Optional availability policy gating whether this tool is advertised for a given protocol/capability context.
   */
  availabilityPolicy?: McpToolAvailabilityPolicy;
}

/**
 * @description Text content chunk returned inside an MCP tool result.
 */
export interface McpTextContent {
  /**
   * @description Content block type, fixed to 'text'.
   */
  type: "text";

  /**
   * @description Text payload content.
   */
  text: string;
}

/**
 * @description Result payload returned by an MCP tool execution according to MCP specification.
 */
export interface McpToolResult {
  /**
   * @description Array of content blocks returned by the tool.
   */
  content: McpTextContent[];

  /**
   * @description Optional boolean flag indicating whether the execution resulted in an error.
   */
  isError?: boolean;
}
