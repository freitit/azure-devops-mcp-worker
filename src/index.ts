/**
 * @description Root package barrel exporting Clean Architecture layers and the MCP Resource Server Worker entrypoint.
 */
export * from "./domain/index";
export * from "./application/index";
export * from "./infrastructure/index";
export * from "./presentation/index";
export { createMcpResourceServer, createMcpRouter, default, hasRequiredScope } from "./workers/mcp-server";
