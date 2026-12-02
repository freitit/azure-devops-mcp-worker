import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { SKILL_ENTRY_FILE_NAME, SKILL_PROMPT_NAME_PATTERN, SKILL_PUBLICATION_LIMITS } from "../../domain/constants/skill.constants";
import type { ISkillRepository } from "../../domain/contracts/skill-repository.contract";
import type { Sep2640SkillEntry, Sep2640SkillResource, SkillDetailRecord, SkillFileRecord, SkillPromptArgument, SkillSummaryRecord, SkillUpsertInput } from "../../domain/models/skill.model";
import {
  buildSkillResourceUri,
  normalizeSkillFilePath,
  normalizeSkillSlug,
  parseSkillFrontmatter,
  parseSkillResourceUri,
  resolveSkillFileMimeType,
  validateSkillDescription,
} from "../../domain/services/skill-frontmatter.service";

/**
 * @description Validation error thrown when an inbound skill bundle violates structural, security, or SEP-2640 rules.
 */
export class SkillValidationError extends Error {
  /**
   * @description Initializes a new SkillValidationError instance.
   * @param message Human-readable explanation of the validation failure.
   */
  public constructor(message: string) {
    super(message);
    this.name = "SkillValidationError";
  }
}

/**
 * @description Rendered MCP Prompt message returned to `McpServer.registerPrompt` callbacks.
 */
export interface RenderedSkillPromptResult {
  /**
   * @description Extensible prompt result metadata index signature matching MCP `GetPromptResult`.
   */
  [key: string]: unknown;

  /**
   * @description Ordered conversation messages injected into the MCP client prompt workflow.
   */
  messages: Array<{
    /**
     * @description Sender role (`"user"`).
     */
    role: "user";

    /**
     * @description Text content block carrying workflow instructions and context.
     */
    content: {
      /**
       * @description Content block type (`"text"`).
       */
      type: "text";

      /**
       * @description Rendered instruction text.
       */
      text: string;
    };
  }>;
}

/**
 * @description Shared UTF-8 encoder used for byte-size calculation during skill persistence.
 */
const UTF8_ENCODER = new TextEncoder();

/**
 * @description Cursor prefix used for base64url pagination tokens on `skills/list`.
 */
const SKILL_CURSOR_PREFIX = "after:";

/**
 * @description Application service orchestrating dynamic skill CRUD validation, SHA-256 precomputation,
 * SEP-2640 skill catalog projection, lazy resource loading, and MCP Prompt rendering.
 */
export class SkillManagementService {
  /**
   * @description Persistent skill repository port.
   */
  private readonly skillRepository: ISkillRepository;

  /**
   * @description Initializes a new SkillManagementService instance.
   * @param skillRepository Persistent skill repository adapter.
   */
  public constructor(skillRepository: ISkillRepository) {
    this.skillRepository = skillRepository;
  }

  /**
   * @description Lists all stored skills (both enabled and disabled) for the Admin Console without file bodies.
   * @returns Promise resolving to array of `SkillSummaryRecord`.
   */
  public async listAllSkills(): Promise<SkillSummaryRecord[]> {
    return this.skillRepository.listSkills({ enabledOnly: false });
  }

  /**
   * @description Lists only enabled skills without loading file text contents for low-CPU MCP request handling.
   * @returns Promise resolving to array of enabled `SkillSummaryRecord`.
   */
  public async listEnabledSkills(): Promise<SkillSummaryRecord[]> {
    return this.skillRepository.listSkills({ enabledOnly: true });
  }

  /**
   * @description Retrieves complete skill details including all file bodies for editing or bundle export.
   * @param slug Skill slug identifier.
   * @returns Promise resolving to `SkillDetailRecord` or `null` if not found.
   * @throws SkillValidationError when the slug format is invalid.
   */
  public async getSkillDetail(slug: string): Promise<SkillDetailRecord | null> {
    let normalizedSlug: string;
    try {
      normalizedSlug = normalizeSkillSlug(slug);
    } catch (error: unknown) {
      throw new SkillValidationError(error instanceof Error ? error.message : String(error));
    }

    return this.skillRepository.getSkillDetailBySlug(normalizedSlug);
  }

  /**
   * @description Validates, hashes, verifies SEP-2640 conformance, and persists a complete skill bundle in D1.
   * @param input Inbound skill bundle containing slug, optional prompt settings, and file list.
   * @returns Promise resolving to the persisted `SkillDetailRecord`.
   * @throws SkillValidationError if slug, paths, limits, frontmatter, prompt config, or SEP-2640 checks fail.
   */
  public async saveSkill(input: SkillUpsertInput): Promise<SkillDetailRecord> {
    let normalizedSlug: string;
    try {
      normalizedSlug = normalizeSkillSlug(input.slug);
    } catch (error: unknown) {
      throw new SkillValidationError(error instanceof Error ? error.message : String(error));
    }

    if (!Array.isArray(input.files) || input.files.length === 0) {
      throw new SkillValidationError("Skill bundle must contain at least one file ('SKILL.md').");
    }

    if (input.files.length > SKILL_PUBLICATION_LIMITS.MAX_FILES_PER_SKILL) {
      throw new SkillValidationError(`Skill bundle exceeds maximum of ${SKILL_PUBLICATION_LIMITS.MAX_FILES_PER_SKILL} files.`);
    }

    const existingSummary = await this.skillRepository.getSkillSummaryBySlug(normalizedSlug);
    const nowTimestamp = Date.now();
    const createdAt = existingSummary?.createdAt ?? nowTimestamp;

    const normalizedFilesMap = new Map<string, { content: string; mimeType: string; sizeBytes: number }>();
    let totalBundleBytes = 0;

    for (const fileInput of input.files) {
      if (typeof fileInput.content !== "string") {
        throw new SkillValidationError(`File '${fileInput.relativePath}' must have string UTF-8 content.`);
      }

      let normalizedPath: string;
      try {
        normalizedPath = normalizeSkillFilePath(fileInput.relativePath);
      } catch (error: unknown) {
        throw new SkillValidationError(error instanceof Error ? error.message : String(error));
      }

      if (normalizedFilesMap.has(normalizedPath)) {
        throw new SkillValidationError(`Duplicate file path '${normalizedPath}' in skill bundle.`);
      }

      const encodedBytes = UTF8_ENCODER.encode(fileInput.content);
      if (encodedBytes.byteLength > SKILL_PUBLICATION_LIMITS.MAX_SKILL_FILE_BYTES) {
        throw new SkillValidationError(`File '${normalizedPath}' exceeds maximum file size of ${SKILL_PUBLICATION_LIMITS.MAX_SKILL_FILE_BYTES} bytes.`);
      }

      totalBundleBytes += encodedBytes.byteLength;
      if (totalBundleBytes > SKILL_PUBLICATION_LIMITS.MAX_TOTAL_SKILL_BUNDLE_BYTES) {
        throw new SkillValidationError(`Total skill bundle size exceeds maximum of ${SKILL_PUBLICATION_LIMITS.MAX_TOTAL_SKILL_BUNDLE_BYTES} bytes.`);
      }

      normalizedFilesMap.set(normalizedPath, {
        content: fileInput.content,
        mimeType: resolveSkillFileMimeType(normalizedPath, fileInput.mimeType),
        sizeBytes: encodedBytes.byteLength,
      });
    }

    const entryMarkdownFile = normalizedFilesMap.get(SKILL_ENTRY_FILE_NAME);
    if (!entryMarkdownFile) {
      throw new SkillValidationError(`Skill bundle must include a root '${SKILL_ENTRY_FILE_NAME}' file.`);
    }

    let parsedFrontmatter: ReturnType<typeof parseSkillFrontmatter>;
    try {
      parsedFrontmatter = parseSkillFrontmatter(entryMarkdownFile.content);
      validateSkillDescription(parsedFrontmatter.description);
    } catch (error: unknown) {
      throw new SkillValidationError(error instanceof Error ? error.message : String(error));
    }

    if (parsedFrontmatter.name !== normalizedSlug) {
      throw new SkillValidationError(`SKILL.md frontmatter 'name' ('${parsedFrontmatter.name}') must match skill slug ('${normalizedSlug}').`);
    }

    const validatedPrompt = this.validatePromptConfiguration(input);

    // Run official MCP SDK SEP-2640 validation and SHA-256 digest computation so SkillsExtension never drops the saved skill.
    const sdkFilesInput: Record<string, string> = {};
    for (const [relativePath, fileData] of normalizedFilesMap.entries()) {
      sdkFilesInput[relativePath] = fileData.content;
    }

    let compiledEntry: Awaited<ReturnType<typeof skillEntry>>;
    try {
      compiledEntry = await skillEntry(normalizedSlug, sdkFilesInput);
    } catch (error: unknown) {
      throw new SkillValidationError(error instanceof Error ? error.message : String(error));
    }

    const digestByUri = new Map<string, string>();
    if (Array.isArray(compiledEntry.resources)) {
      for (const compiledResource of compiledEntry.resources) {
        digestByUri.set(compiledResource.uri, compiledResource.digest);
      }
    }

    const persistedFiles: SkillFileRecord[] = [...normalizedFilesMap.entries()]
      .sort(([leftPath], [rightPath]) => (leftPath < rightPath ? -1 : leftPath > rightPath ? 1 : 0))
      .map(([relativePath, fileData]) => {
        const canonicalUri = buildSkillResourceUri(normalizedSlug, relativePath);
        const computedDigest = digestByUri.get(canonicalUri);
        if (!computedDigest) {
          throw new SkillValidationError(`Failed to compute SHA-256 digest for '${canonicalUri}'.`);
        }

        return {
          skillSlug: normalizedSlug,
          relativePath,
          content: fileData.content,
          mimeType: fileData.mimeType,
          sizeBytes: fileData.sizeBytes,
          sha256Digest: computedDigest,
          updatedAt: nowTimestamp,
        };
      });

    const detailRecord: SkillDetailRecord = {
      slug: normalizedSlug,
      name: parsedFrontmatter.name,
      description: parsedFrontmatter.description,
      frontmatter: parsedFrontmatter,
      promptName: validatedPrompt.promptName,
      promptTitle: validatedPrompt.promptTitle,
      promptDescription: validatedPrompt.promptDescription,
      promptArguments: validatedPrompt.promptArguments,
      enabled: input.enabled ?? existingSummary?.enabled ?? true,
      createdAt,
      updatedAt: nowTimestamp,
      files: persistedFiles,
    };

    await this.skillRepository.upsertSkill(detailRecord);
    return detailRecord;
  }

  /**
   * @description Toggles whether an existing skill is active on the `/mcp` endpoint.
   * @param slug Skill slug identifier.
   * @param enabled Desired enabled flag.
   * @returns Promise resolving to `true` if updated, `false` if skill was not found.
   * @throws SkillValidationError when slug format is invalid.
   */
  public async setSkillEnabled(slug: string, enabled: boolean): Promise<boolean> {
    let normalizedSlug: string;
    try {
      normalizedSlug = normalizeSkillSlug(slug);
    } catch (error: unknown) {
      throw new SkillValidationError(error instanceof Error ? error.message : String(error));
    }

    return this.skillRepository.setSkillEnabled(normalizedSlug, enabled, Date.now());
  }

  /**
   * @description Deletes a skill bundle from D1 by slug.
   * @param slug Skill slug identifier.
   * @returns Promise resolving to `true` if deleted, `false` if not found.
   * @throws SkillValidationError when slug format is invalid.
   */
  public async deleteSkill(slug: string): Promise<boolean> {
    let normalizedSlug: string;
    try {
      normalizedSlug = normalizeSkillSlug(slug);
    } catch (error: unknown) {
      throw new SkillValidationError(error instanceof Error ? error.message : String(error));
    }

    return this.skillRepository.deleteSkill(normalizedSlug);
  }

  /**
   * @description Converts a lightweight `SkillSummaryRecord` into a SEP-2640 `Sep2640SkillEntry`
   * sorted deterministically by resource URI without recomputing file digests.
   * @param skillSummary Lightweight skill summary from D1.
   * @returns SEP-2640 compliant `Sep2640SkillEntry`.
   */
  public toSep2640SkillEntry(skillSummary: SkillSummaryRecord): Sep2640SkillEntry {
    const resources: Sep2640SkillResource[] = skillSummary.files
      .map((fileMetadata) => ({
        uri: buildSkillResourceUri(skillSummary.slug, fileMetadata.relativePath),
        digest: fileMetadata.sha256Digest,
        size: fileMetadata.sizeBytes,
      }))
      .sort((leftResource, rightResource) => (leftResource.uri < rightResource.uri ? -1 : leftResource.uri > rightResource.uri ? 1 : 0));

    return {
      uri: buildSkillResourceUri(skillSummary.slug, SKILL_ENTRY_FILE_NAME),
      frontmatter: skillSummary.frontmatter,
      resources,
    };
  }

  /**
   * @description Paginates preloaded enabled skills for SEP-2640 `skills/list` using opaque base64url cursors.
   * @param enabledSkills Preloaded array of enabled skill summaries.
   * @param cursor Optional pagination cursor returned by a previous `skills/list` call.
   * @param pageSize Optional maximum entries per page.
   * @returns Paginated `skills` array and optional `nextCursor`.
   * @throws SkillValidationError when `cursor` is malformed or invalid.
   */
  public paginateEnabledSkills(
    enabledSkills: readonly SkillSummaryRecord[],
    cursor?: string,
    pageSize: number = SKILL_PUBLICATION_LIMITS.DEFAULT_SKILLS_PAGE_SIZE,
  ): { skills: Sep2640SkillEntry[]; nextCursor?: string } {
    const orderedEntries = enabledSkills.map((skill) => this.toSep2640SkillEntry(skill)).sort((left, right) => (left.uri < right.uri ? -1 : left.uri > right.uri ? 1 : 0));

    let startIndex = 0;
    if (cursor !== undefined) {
      const afterUri = this.decodeSkillCursor(cursor);
      if (afterUri === undefined) {
        throw new SkillValidationError("Invalid cursor");
      }
      const nextIndex = orderedEntries.findIndex((entry) => entry.uri > afterUri);
      startIndex = nextIndex === -1 ? orderedEntries.length : nextIndex;
    }

    const endIndex = Math.min(orderedEntries.length, startIndex + pageSize);
    const pageItems = orderedEntries.slice(startIndex, endIndex);
    const lastEntry = pageItems[pageItems.length - 1];

    if (endIndex < orderedEntries.length && lastEntry) {
      return {
        skills: pageItems,
        nextCursor: this.encodeSkillCursor(lastEntry.uri),
      };
    }

    return { skills: pageItems };
  }

  /**
   * @description Looks up an enabled skill entry by its `skill://{slug}/SKILL.md` URI among preloaded enabled skills.
   * @param enabledSkills Preloaded array of enabled skill summaries.
   * @param uri Requested `SKILL.md` resource URI.
   * @returns Matching `Sep2640SkillEntry`, or `undefined` when not found or not pointing to `SKILL.md`.
   */
  public findEnabledSkillByUri(enabledSkills: readonly SkillSummaryRecord[], uri: string): Sep2640SkillEntry | undefined {
    const parsedUri = parseSkillResourceUri(uri);
    if (!parsedUri || parsedUri.relativePath !== SKILL_ENTRY_FILE_NAME) {
      return undefined;
    }

    const matchedSkill = enabledSkills.find((skill) => skill.slug === parsedUri.slug);
    return matchedSkill ? this.toSep2640SkillEntry(matchedSkill) : undefined;
  }

  /**
   * @description Lazily reads an enabled skill resource file from D1 by `skill://` URI.
   * @param uri Canonical `skill://{slug}/{relativePath}` resource URI.
   * @returns Promise resolving to `{ text, mimeType }`, or `undefined` when missing or disabled.
   */
  public async readEnabledResource(uri: string): Promise<{ text: string; mimeType: string } | undefined> {
    const parsedUri = parseSkillResourceUri(uri);
    if (!parsedUri) {
      return undefined;
    }

    const fileRecord = await this.skillRepository.getSkillFile(parsedUri.slug, parsedUri.relativePath, { enabledOnly: true });
    if (!fileRecord) {
      return undefined;
    }

    return {
      text: fileRecord.content,
      mimeType: fileRecord.mimeType,
    };
  }

  /**
   * @description Lazily loads `SKILL.md` and renders an MCP Prompt payload combining supplied argument values,
   * the skill's full Markdown instructions, and links to supporting `skill://` reference resources.
   * @param skillSummary Preloaded summary of the enabled skill owning the prompt.
   * @param suppliedArguments Argument key-value pairs provided by the MCP client in `prompts/get`.
   * @returns Promise resolving to `RenderedSkillPromptResult`.
   * @throws Error if the enabled skill's `SKILL.md` file is unexpectedly missing from D1.
   */
  public async renderEnabledSkillPrompt(skillSummary: SkillSummaryRecord, suppliedArguments: Readonly<Record<string, unknown>> = {}): Promise<RenderedSkillPromptResult> {
    const entryFile = await this.skillRepository.getSkillFile(skillSummary.slug, SKILL_ENTRY_FILE_NAME, { enabledOnly: true });
    if (!entryFile) {
      throw new Error(`Enabled skill '${skillSummary.slug}' is missing '${SKILL_ENTRY_FILE_NAME}'.`);
    }

    const argumentLines: string[] = [];
    for (const argumentDef of skillSummary.promptArguments) {
      const rawValue = suppliedArguments[argumentDef.name];
      if (typeof rawValue === "string" && rawValue.trim().length > 0) {
        argumentLines.push(`- **${argumentDef.name}**: \`${rawValue.trim()}\``);
      }
    }

    const supportingResourceUris = skillSummary.files
      .filter((fileMetadata) => fileMetadata.relativePath !== SKILL_ENTRY_FILE_NAME)
      .map((fileMetadata) => `- \`${buildSkillResourceUri(skillSummary.slug, fileMetadata.relativePath)}\``);

    const sections: string[] = [`Execute the **${skillSummary.name}** skill workflow using the attached MCP tools and follow every phase strictly.`];

    if (argumentLines.length > 0) {
      sections.push(`## Invocation Parameters\n${argumentLines.join("\n")}`);
    }

    if (supportingResourceUris.length > 0) {
      sections.push(`## Supporting Reference Resources (Fetch via \`resources/read\` if needed)\n${supportingResourceUris.join("\n")}`);
    }

    sections.push(`## Skill Instructions (\`${buildSkillResourceUri(skillSummary.slug, SKILL_ENTRY_FILE_NAME)}\`)\n\n${entryFile.content}`);

    return {
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: sections.join("\n\n"),
          },
        },
      ],
    };
  }

  /**
   * @description Validates optional MCP Prompt name, title, description, and argument schema definitions.
   * @param input Inbound skill bundle payload.
   * @returns Normalized prompt metadata ready for D1 persistence.
   * @throws SkillValidationError when prompt configuration fields are malformed.
   */
  private validatePromptConfiguration(input: SkillUpsertInput): {
    promptName: string | null;
    promptTitle: string | null;
    promptDescription: string | null;
    promptArguments: SkillPromptArgument[];
  } {
    const rawPromptName = typeof input.promptName === "string" ? input.promptName.trim() : "";
    if (rawPromptName.length === 0) {
      return {
        promptName: null,
        promptTitle: null,
        promptDescription: null,
        promptArguments: [],
      };
    }

    if (!SKILL_PROMPT_NAME_PATTERN.test(rawPromptName)) {
      throw new SkillValidationError("promptName must contain 1-128 characters matching [a-zA-Z0-9_.-].");
    }

    const promptArguments: SkillPromptArgument[] = [];
    const seenArgumentNames = new Set<string>();

    for (const rawArgument of input.promptArguments ?? []) {
      const argumentName = typeof rawArgument.name === "string" ? rawArgument.name.trim() : "";
      if (argumentName.length === 0 || !SKILL_PROMPT_NAME_PATTERN.test(argumentName)) {
        throw new SkillValidationError(`Invalid prompt argument name '${String(rawArgument.name)}'.`);
      }
      if (seenArgumentNames.has(argumentName)) {
        throw new SkillValidationError(`Duplicate prompt argument '${argumentName}'.`);
      }
      seenArgumentNames.add(argumentName);

      promptArguments.push({
        name: argumentName,
        ...(typeof rawArgument.description === "string" && rawArgument.description.trim().length > 0 ? { description: rawArgument.description.trim() } : {}),
        required: Boolean(rawArgument.required),
      });
    }

    return {
      promptName: rawPromptName,
      promptTitle: typeof input.promptTitle === "string" && input.promptTitle.trim().length > 0 ? input.promptTitle.trim() : null,
      promptDescription: typeof input.promptDescription === "string" && input.promptDescription.trim().length > 0 ? input.promptDescription.trim() : null,
      promptArguments,
    };
  }

  /**
   * @description Encodes a skill URI into a base64url pagination cursor compatible with SEP-2640.
   * @param uri Canonical `skill://{slug}/SKILL.md` URI of the last entry on the current page.
   * @returns Base64url-encoded cursor token without padding.
   */
  private encodeSkillCursor(uri: string): string {
    const encodedBytes = UTF8_ENCODER.encode(`${SKILL_CURSOR_PREFIX}${uri}`);
    let binaryString = "";
    for (const byteValue of encodedBytes) {
      binaryString += String.fromCharCode(byteValue);
    }
    return btoa(binaryString).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  }

  /**
   * @description Decodes and validates a base64url pagination cursor.
   * @param cursor Opaque cursor string supplied by the client.
   * @returns Decoded URI boundary string, or `undefined` when malformed.
   */
  private decodeSkillCursor(cursor: string): string | undefined {
    try {
      const standardBase64 = cursor.replaceAll("-", "+").replaceAll("_", "/");
      const paddedBase64 = standardBase64 + "=".repeat((4 - (standardBase64.length % 4)) % 4);
      const binaryString = atob(paddedBase64);
      const bytes = new Uint8Array(binaryString.length);
      for (let index = 0; index < binaryString.length; index++) {
        bytes[index] = binaryString.charCodeAt(index);
      }
      const decodedText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      return decodedText.startsWith(SKILL_CURSOR_PREFIX) ? decodedText.slice(SKILL_CURSOR_PREFIX.length) : undefined;
    } catch {
      return undefined;
    }
  }
}
