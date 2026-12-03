/**
 * @description Argument definition attached to an optional MCP Prompt linked to a skill.
 */
export interface AdminSkillPromptArgument {
  /**
   * @description Argument key name passed in `prompts/get`.
   */
  name: string;

  /**
   * @description Optional human-readable description shown to MCP clients.
   */
  description?: string;

  /**
   * @description Whether the argument is mandatory when invoking the prompt.
   */
  required: boolean;
}

/**
 * @description Lightweight file metadata returned in skill summary listings.
 */
export interface AdminSkillFileMetadata {
  /**
   * @description Parent skill slug identifier.
   */
  skillSlug: string;

  /**
   * @description Relative POSIX path inside the skill folder.
   */
  relativePath: string;

  /**
   * @description MIME media type of the file.
   */
  mimeType: string;

  /**
   * @description Exact UTF-8 byte length of the stored file.
   */
  sizeBytes: number;

  /**
   * @description Integrity digest formatted as `sha256:<hex>`.
   */
  sha256Digest: string;

  /**
   * @description Unix epoch update timestamp in milliseconds.
   */
  updatedAt: number;
}

/**
 * @description Editable skill file entry with UTF-8 content.
 */
export interface AdminSkillFileInput {
  /**
   * @description Relative POSIX path inside the skill folder.
   */
  relativePath: string;

  /**
   * @description UTF-8 file text content.
   */
  content: string;

  /**
   * @description Optional MIME media type override.
   */
  mimeType?: string;
}

/**
 * @description Skill summary record returned by `GET /api/admin/skills`.
 */
export interface AdminSkillSummary {
  /**
   * @description Unique URL-safe skill slug identifier.
   */
  slug: string;

  /**
   * @description Skill display name parsed from `SKILL.md` frontmatter.
   */
  name: string;

  /**
   * @description Skill behavioral summary parsed from `SKILL.md` frontmatter.
   */
  description: string;

  /**
   * @description Optional MCP Prompt slash command name.
   */
  promptName: string | null;

  /**
   * @description Optional human-readable MCP Prompt title.
   */
  promptTitle: string | null;

  /**
   * @description Optional MCP Prompt description.
   */
  promptDescription: string | null;

  /**
   * @description Ordered MCP Prompt arguments.
   */
  promptArguments: AdminSkillPromptArgument[];

  /**
   * @description Whether the skill is enabled and exposed on `/mcp`.
   */
  enabled: boolean;

  /**
   * @description Unix epoch creation timestamp in milliseconds.
   */
  createdAt: number;

  /**
   * @description Unix epoch last-updated timestamp in milliseconds.
   */
  updatedAt: number;

  /**
   * @description Metadata entries for all files inside the skill bundle.
   */
  files: AdminSkillFileMetadata[];
}

/**
 * @description Full skill detail record returned by `GET /api/admin/skills/:slug` and `PUT /api/admin/skills/:slug`.
 */
export interface AdminSkillDetail extends Omit<AdminSkillSummary, "files"> {
  /**
   * @description Complete file records including UTF-8 text contents.
   */
  files: Array<AdminSkillFileMetadata & AdminSkillFileInput>;
}

/**
 * @description Upsert payload submitted to `PUT /api/admin/skills/:slug`.
 */
export interface AdminSkillUpsertPayload {
  /**
   * @description Unique URL-safe skill slug identifier.
   */
  slug: string;

  /**
   * @description Whether the skill is active on `/mcp`.
   */
  enabled: boolean;

  /**
   * @description Optional MCP Prompt name.
   */
  promptName: string | null;

  /**
   * @description Optional MCP Prompt title.
   */
  promptTitle: string | null;

  /**
   * @description Optional MCP Prompt description.
   */
  promptDescription: string | null;

  /**
   * @description Ordered MCP Prompt arguments.
   */
  promptArguments: AdminSkillPromptArgument[];

  /**
   * @description Skill bundle files (`SKILL.md` mandatory).
   */
  files: AdminSkillFileInput[];
}

/**
 * @description Bootstrap configuration injected into `#skills-admin-bootstrap` by `SkillAdminController`.
 */
export interface SkillsAdminBootstrapConfig {
  /**
   * @description Base REST API path (`/api/admin/skills`).
   */
  apiBase: string;

  /**
   * @description Anti-CSRF request header name (`x-requested-with`).
   */
  csrfHeaderName: string;

  /**
   * @description Anti-CSRF request header value (`fetch`).
   */
  csrfHeaderValue: string;

  /**
   * @description Verified administrator email address.
   */
  authenticatedEmail: string;

  /**
   * @description True when running under loopback local dev bypass mode.
   */
  isLocalDevBypass: boolean;

  /**
   * @description Human-readable authentication mode label.
   */
  authModeBadge: string;

  /**
   * @description Cloudflare Access logout endpoint path.
   */
  logoutPath: string;

  /**
   * @description Request origin URL used to load `/logo.png`.
   */
  requestOrigin: string;
}

/**
 * @description Severity types supported for inline banners and floating toast notifications.
 */
export type NotificationSeverity = "success" | "error" | "info";

/**
 * @description Toast notification item managed by `useToasts`.
 */
export interface ToastNotificationItem {
  /**
   * @description Monotonic unique identifier for key tracking.
   */
  id: number;

  /**
   * @description Visual severity level.
   */
  severity: NotificationSeverity;

  /**
   * @description User-facing notification message.
   */
  message: string;
}

/**
 * @description Mutable draft state bound to the Skills Admin editor form.
 */
export interface SkillEditorDraft {
  /**
   * @description Skill slug value.
   */
  slug: string;

  /**
   * @description Enabled state toggle.
   */
  enabled: boolean;

  /**
   * @description Optional MCP Prompt name.
   */
  promptName: string;

  /**
   * @description Optional MCP Prompt title.
   */
  promptTitle: string;

  /**
   * @description Optional MCP Prompt description.
   */
  promptDescription: string;

  /**
   * @description Structured MCP Prompt arguments list.
   */
  promptArguments: AdminSkillPromptArgument[];

  /**
   * @description Skill files inside the draft bundle.
   */
  files: AdminSkillFileInput[];
}
