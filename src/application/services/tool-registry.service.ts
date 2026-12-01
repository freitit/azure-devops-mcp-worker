import type { McpToolDefinition, McpToolRequiredScope } from "../../domain/models/mcp-tool.model";
import { getToolDefinitions } from "../../domain/schemas/tool-definitions";

/**
 * @description Application service providing access to MCP tool definitions filtered by active toolsets.
 */
export class ToolRegistryService {
  /**
   * @description Retrieves the list of active MCP tool definitions based on the configured enabled toolsets string.
   * @param enabledToolsets Comma-separated list of enabled toolsets (e.g., 'repos,wit,core,pipelines' or 'all').
   * @returns Array of active MCP tool definitions.
   */
  public getToolDefinitions(enabledToolsets: string): McpToolDefinition[] {
    return getToolDefinitions(enabledToolsets);
  }

  /**
   * @description Resolves the minimum OAuth 2.1 scope required to execute a given tool within the active toolsets.
   * Returns `undefined` when the tool is unknown or disabled so protocol-level dispatch can report `-32602`.
   * @param toolName Name of the MCP tool being invoked.
   * @param enabledToolsets Comma-separated list of enabled toolsets (defaults to all core toolsets).
   * @returns Required scope (`"mcp:read"` or `"mcp:write"`), or `undefined` if the tool is not registered.
   */
  public getRequiredScope(toolName: string, enabledToolsets = "repos,wit,core,pipelines"): McpToolRequiredScope | undefined {
    const activeTools = this.getToolDefinitions(enabledToolsets);
    const matchingTool = activeTools.find((toolDefinition) => toolDefinition.name === toolName);
    return matchingTool?.requiredScope;
  }
}
