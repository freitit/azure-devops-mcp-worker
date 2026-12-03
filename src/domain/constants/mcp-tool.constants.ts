/**
 * @description Policy controlling when an MCP tool definition is advertised in `tools/list`.
 */
export enum McpToolAvailabilityPolicy {
  /**
   * @description Tool is exposed across every MCP protocol version and client capability set.
   */
  Always = "always",

  /**
   * @description Tool is exposed only when the caller does not declare native SEP-2640 Skills support
   * (`io.modelcontextprotocol/skills`) on MCP `2026-07-28`.
   */
  SkillsFallbackOnly = "skills_fallback_only",
}

/**
 * @description Tool identifiers for fallback skill discovery and retrieval tools exposed to legacy clients
 * and modern clients without native SEP-2640 `io.modelcontextprotocol/skills` support.
 */
export enum SkillFallbackToolName {
  /**
   * @description Tool listing enabled workflow skills and their supporting file paths/URIs.
   */
  SkillList = "skill_list",

  /**
   * @description Tool reading `SKILL.md` or a supporting reference file for an enabled skill.
   */
  SkillRead = "skill_read",
}

/**
 * @description Standardized error messages emitted by `skill_list` and `skill_read` fallback tool handlers.
 */
export const SKILL_FALLBACK_TOOL_ERROR_MESSAGES = {
  /**
   * @description Returned when `SkillManagementService` is not wired into the tool dispatcher.
   */
  SERVICE_UNAVAILABLE: "Dynamic skill management service is not configured on this server.",

  /**
   * @description Returned when `skill_read` is invoked without either `slug` or `uri`.
   */
  SLUG_OR_URI_REQUIRED: "Either 'slug' or 'uri' is required to read a skill resource.",

  /**
   * @description Returned when `skill_read` receives a malformed or non-`skill://` URI.
   */
  INVALID_SKILL_URI: "Invalid skill URI: expected canonical 'skill://<slug>/<relativePath>' format.",

  /**
   * @description Returned when both `uri` and `slug`/`path` are provided to `skill_read` and refer to different resources.
   */
  CONFLICTING_SKILL_IDENTIFIERS: "Conflicting 'uri' and 'slug'/'path' arguments: supply matching values or omit one form.",
} as const;
