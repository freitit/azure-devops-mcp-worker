/**
 * @description Canonical DaisyUI theme names supported by the Azure DevOps MCP web interfaces.
 */
export const UI_THEME_NAMES = {
  /**
   * @description High-contrast Carbon Graphite dark theme.
   */
  DARK: "mcp-dark",

  /**
   * @description Warm Alabaster Paper light theme.
   */
  LIGHT: "mcp-light",
} as const;

/**
 * @description Union type of valid UI theme names.
 */
export type UiThemeName = (typeof UI_THEME_NAMES)[keyof typeof UI_THEME_NAMES];

/**
 * @description Browser localStorage key persisting the selected UI theme preference.
 */
export const UI_THEME_STORAGE_KEY = "azure-devops-mcp-theme";

/**
 * @description Default starter markdown content populated when creating a new skill in the Skills Admin Console.
 */
export const DEFAULT_SKILL_MARKDOWN_CONTENT = [
  "---",
  "name: my-custom-skill",
  "description: Describe when and how the agent should use this skill.",
  "---",
  "",
  "# My Custom Skill",
  "",
  "## Instructions",
  "1. Use Azure DevOps MCP tools to gather context.",
  "",
].join("\n");

/**
 * @description Required root markdown filename for every SEP-2640 skill bundle.
 */
export const SKILL_ROOT_MARKDOWN_FILENAME = "SKILL.md";

/**
 * @description Default relative path suggested when adding a supplementary reference file to a skill.
 */
export const DEFAULT_REFERENCE_FILE_PATH = "references/notes.md";

/**
 * @description Relative path prefix prepended when uploading non-root markdown/text files.
 */
export const SKILL_REFERENCES_PATH_PREFIX = "references/";

/**
 * @description Filter tabs supported in the Skills Admin sidebar.
 */
export const SKILL_FILTER_TABS = {
  ALL: "all",
  ENABLED: "enabled",
  DISABLED: "disabled",
} as const;

/**
 * @description Union type of available sidebar filter tabs.
 */
export type SkillFilterTab = (typeof SKILL_FILTER_TABS)[keyof typeof SKILL_FILTER_TABS];

/**
 * @description Editor modes available for configuring MCP prompt arguments.
 */
export const PROMPT_ARGUMENT_EDITOR_MODES = {
  VISUAL: "visual",
  JSON: "json",
} as const;

/**
 * @description Union type of prompt argument editor modes.
 */
export type PromptArgumentEditorMode = (typeof PROMPT_ARGUMENT_EDITOR_MODES)[keyof typeof PROMPT_ARGUMENT_EDITOR_MODES];

/**
 * @description Default toast auto-dismiss duration in milliseconds.
 */
export const TOAST_AUTO_DISMISS_DURATION_MS = 4500;
