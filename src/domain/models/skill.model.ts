/**
 * @description Argument definition attached to an optional MCP Prompt linked to a stored skill.
 */
export interface SkillPromptArgument {
  /**
   * @description Argument key name passed in `prompts/get` `arguments`.
   */
  name: string;

  /**
   * @description Human-readable argument description surfaced to MCP clients.
   */
  description?: string;

  /**
   * @description Whether the client must supply this argument when invoking the prompt.
   */
  required: boolean;
}

/**
 * @description Parsed YAML frontmatter extracted from `SKILL.md` conforming to SEP-2640.
 */
export interface SkillFrontmatter {
  /**
   * @description Skill identifier matching the skill directory slug.
   */
  name: string;

  /**
   * @description Concise behavioral summary used for progressive skill discovery.
   */
  description: string;

  /**
   * @description Optional compatibility notes or additional frontmatter metadata fields.
   */
  [key: string]: unknown;
}

/**
 * @description Lightweight file metadata stored in D1 without loading file text content.
 */
export interface SkillFileMetadata {
  /**
   * @description Parent skill slug identifier.
   */
  skillSlug: string;

  /**
   * @description Relative POSIX path inside the skill folder (for example `'SKILL.md'` or `'references/checklist.md'`).
   */
  relativePath: string;

  /**
   * @description MIME media type for the file.
   */
  mimeType: string;

  /**
   * @description Exact UTF-8 byte length of the stored file content.
   */
  sizeBytes: number;

  /**
   * @description Precomputed integrity digest formatted as `sha256:<64-hex>`.
   */
  sha256Digest: string;

  /**
   * @description Unix epoch timestamp in milliseconds when the file was last updated.
   */
  updatedAt: number;
}

/**
 * @description Complete skill file record including UTF-8 text content.
 */
export interface SkillFileRecord extends SkillFileMetadata {
  /**
   * @description Full UTF-8 text content of the skill file.
   */
  content: string;
}

/**
 * @description Lightweight skill metadata record returned for listing and MCP capability/manifest construction without file bodies.
 */
export interface SkillSummaryRecord {
  /**
   * @description Unique URL-safe skill slug (`^[a-z0-9]+(?:-[a-z0-9]+)*$`).
   */
  slug: string;

  /**
   * @description Skill name parsed from `SKILL.md` frontmatter.
   */
  name: string;

  /**
   * @description Skill description parsed from `SKILL.md` frontmatter.
   */
  description: string;

  /**
   * @description Parsed `SKILL.md` YAML frontmatter object.
   */
  frontmatter: SkillFrontmatter;

  /**
   * @description Optional MCP Prompt name exposed in `prompts/list` when configured.
   */
  promptName: string | null;

  /**
   * @description Optional human-readable prompt title.
   */
  promptTitle: string | null;

  /**
   * @description Optional prompt description surfaced in `prompts/list`.
   */
  promptDescription: string | null;

  /**
   * @description Ordered list of prompt arguments for `prompts/list` and `prompts/get`.
   */
  promptArguments: SkillPromptArgument[];

  /**
   * @description Whether the skill is currently active and exposed on the `/mcp` endpoint.
   */
  enabled: boolean;

  /**
   * @description Unix epoch timestamp in milliseconds when the skill was created.
   */
  createdAt: number;

  /**
   * @description Unix epoch timestamp in milliseconds when the skill was last updated.
   */
  updatedAt: number;

  /**
   * @description Metadata entries for all files belonging to this skill (sorted by `relativePath`).
   */
  files: SkillFileMetadata[];
}

/**
 * @description Full skill record including all file text contents used for Admin UI editing, export, and D1 persistence.
 */
export interface SkillDetailRecord extends Omit<SkillSummaryRecord, "files"> {
  /**
   * @description Complete file records with content for every file in the skill bundle.
   */
  files: SkillFileRecord[];
}

/**
 * @description Inbound file payload submitted when creating or updating a skill bundle via Admin API.
 */
export interface SkillFileUpsertInput {
  /**
   * @description Relative POSIX path inside the skill folder.
   */
  relativePath: string;

  /**
   * @description Raw UTF-8 text content of the file.
   */
  content: string;

  /**
   * @description Optional explicit MIME media type.
   */
  mimeType?: string;
}

/**
 * @description Inbound skill bundle payload submitted to create or update a dynamic skill.
 */
export interface SkillUpsertInput {
  /**
   * @description Unique skill slug identifier.
   */
  slug: string;

  /**
   * @description Whether the skill should be enabled for MCP clients immediately.
   */
  enabled?: boolean;

  /**
   * @description Optional MCP Prompt identifier exposed alongside the skill.
   */
  promptName?: string | null;

  /**
   * @description Optional human-readable title for the MCP Prompt.
   */
  promptTitle?: string | null;

  /**
   * @description Optional description for the MCP Prompt.
   */
  promptDescription?: string | null;

  /**
   * @description Optional argument definitions for the MCP Prompt.
   */
  promptArguments?: SkillPromptArgument[];

  /**
   * @description Skill files (`SKILL.md` is mandatory; additional files typically live under `references/`).
   */
  files: SkillFileUpsertInput[];
}

/**
 * @description SEP-2640 file manifest entry returned inside `skills/list` and `skills/get` responses.
 */
export interface Sep2640SkillResource {
  /**
   * @description Extensible SEP-2640 resource entry properties.
   */
  [key: string]: unknown;

  /**
   * @description Canonical `skill://{slug}/{relativePath}` resource URI.
   */
  uri: string;

  /**
   * @description Integrity digest formatted as `sha256:{64-hex}`.
   */
  digest: string;

  /**
   * @description UTF-8 byte length of the file.
   */
  size: number;
}

/**
 * @description SEP-2640 skill catalog entry returned by `skills/list` and `skills/get`.
 */
export interface Sep2640SkillEntry {
  /**
   * @description Extensible SEP-2640 skill entry properties.
   */
  [key: string]: unknown;

  /**
   * @description Canonical URI pointing to the skill's `SKILL.md` resource.
   */
  uri: string;

  /**
   * @description Verbatim YAML frontmatter parsed from `SKILL.md`.
   */
  frontmatter: SkillFrontmatter;

  /**
   * @description Deterministic URI-sorted manifest of all files in the skill.
   */
  resources: Sep2640SkillResource[];
}

/**
 * @description Parsed components of a `skill://{slug}/{relativePath}` resource URI.
 */
export interface ParsedSkillResourceUri {
  /**
   * @description Extracted skill slug authority segment.
   */
  slug: string;

  /**
   * @description Normalized relative POSIX file path inside the skill.
   */
  relativePath: string;
}
