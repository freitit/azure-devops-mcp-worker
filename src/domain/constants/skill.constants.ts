/**
 * @description Canonical URI scheme prefix for SEP-2640 MCP skills and resources.
 */
export const SKILL_URI_SCHEME = "skill://";

/**
 * @description Required entrypoint filename inside every skill directory.
 */
export const SKILL_ENTRY_FILE_NAME = "SKILL.md";

/**
 * @description Official Model Context Protocol extension identifier for Skills (SEP-2640).
 */
export const SKILL_EXTENSION_ID = "io.modelcontextprotocol/skills";

/**
 * @description Regular expression enforcing Agent Skills / SEP-2640 slug format (1-64 lowercase alphanumeric segments separated by single hyphens).
 */
export const SKILL_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * @description Maximum permitted character length for a skill slug and frontmatter `name`.
 */
export const MAX_SKILL_SLUG_LENGTH = 64;

/**
 * @description Maximum permitted character length for a skill frontmatter `description` per SEP-2640.
 */
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024;

/**
 * @description Regular expression validating optional MCP Prompt identifiers exposed alongside a skill.
 */
export const SKILL_PROMPT_NAME_PATTERN = /^[a-zA-Z0-9_.-]{1,128}$/;

/**
 * @description Bounded publication limits protecting D1 storage and Cloudflare Workers CPU time.
 */
export const SKILL_PUBLICATION_LIMITS = {
  /**
   * @description Maximum number of files permitted inside a single skill bundle.
   */
  MAX_FILES_PER_SKILL: 50,

  /**
   * @description Maximum UTF-8 byte length permitted for a single skill file (256 KiB).
   */
  MAX_SKILL_FILE_BYTES: 262_144,

  /**
   * @description Maximum combined UTF-8 byte length across all files in one skill bundle (1 MiB).
   */
  MAX_TOTAL_SKILL_BUNDLE_BYTES: 1_048_576,

  /**
   * @description Default number of skills returned per `skills/list` page.
   */
  DEFAULT_SKILLS_PAGE_SIZE: 50,
} as const;

/**
 * @description Default MIME type assigned to markdown skill instructions and reference documents.
 */
export const DEFAULT_SKILL_MIME_TYPE = "text/markdown";

/**
 * @description Extension-to-MIME-type lookup map used when file MIME types are omitted.
 */
export const SKILL_MIME_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  xml: "application/xml",
  csv: "text/csv",
};
