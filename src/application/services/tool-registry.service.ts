import type { McpToolDefinition, McpToolFilterContext, McpToolRequiredScope } from "../../domain/models/mcp-tool.model";
import { getToolDefinitions } from "../../domain/schemas/tool-definitions";

/**
 * @description Application service providing access to MCP tool definitions filtered by active toolsets and protocol/capability context.
 */
export class ToolRegistryService {
  /**
   * @description Retrieves the list of active MCP tool definitions based on the configured enabled toolsets string and filter context.
   * @param enabledToolsets Comma-separated list of enabled toolsets (e.g., 'repos,wit,core,pipelines' or 'all').
   * @param filterContext Optional capability/protocol filter controlling fallback skill tools.
   * @returns Array of active MCP tool definitions.
   */
  public getToolDefinitions(enabledToolsets: string, filterContext?: McpToolFilterContext): McpToolDefinition[] {
    return getToolDefinitions(enabledToolsets, filterContext);
  }

  /**
   * @description Resolves the minimum OAuth 2.1 scope required to execute a given tool within the active toolsets.
   * Includes fallback skill tools so scope resolution remains authoritative regardless of request capabilities.
   * Returns `undefined` when the tool is unknown or disabled so protocol-level dispatch can report `-32602`.
   * @param toolName Name of the MCP tool being invoked.
   * @param enabledToolsets Comma-separated list of enabled toolsets (defaults to all core toolsets).
   * @returns Required scope (`"mcp:read"` or `"mcp:write"`), or `undefined` if the tool is not registered.
   */
  public getRequiredScope(toolName: string, enabledToolsets = "repos,wit,core,pipelines"): McpToolRequiredScope | undefined {
    const activeTools = this.getToolDefinitions(enabledToolsets, { includeSkillFallbackTools: true });
    const matchingTool = activeTools.find((toolDefinition) => toolDefinition.name === toolName);
    return matchingTool?.requiredScope;
  }
}
