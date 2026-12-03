import type { ISkillRepository, SkillQueryOptions } from "../../../domain/contracts/skill-repository.contract";
import type { SkillDetailRecord, SkillFileMetadata, SkillFileRecord, SkillFrontmatter, SkillPromptArgument, SkillSummaryRecord } from "../../../domain/models/skill.model";

/**
 * @description Raw SQLite row structure returned from the Cloudflare D1 `skills` table.
 */
interface D1SkillRow {
  /**
   * @description Unique URL-safe skill slug.
   */
  slug: string;

  /**
   * @description Skill display name parsed from frontmatter.
   */
  name: string;

  /**
   * @description Skill description parsed from frontmatter.
   */
  description: string;

  /**
   * @description Serialized JSON string of parsed frontmatter.
   */
  frontmatter_json: string;

  /**
   * @description Optional MCP Prompt identifier.
   */
  prompt_name: string | null;

  /**
   * @description Optional MCP Prompt display title.
   */
  prompt_title: string | null;

  /**
   * @description Optional MCP Prompt description.
   */
  prompt_description: string | null;

  /**
   * @description Serialized JSON array of prompt argument definitions.
   */
  prompt_arguments_json: string;

  /**
   * @description SQLite boolean integer (`1` enabled, `0` disabled).
   */
  enabled: number;

  /**
   * @description Unix epoch creation timestamp in milliseconds.
   */
  created_at: number;

  /**
   * @description Unix epoch update timestamp in milliseconds.
   */
  updated_at: number;
}

/**
 * @description Raw SQLite metadata row returned from the Cloudflare D1 `skill_files` table without `content`.
 */
interface D1SkillFileMetadataRow {
  /**
   * @description Parent skill slug identifier.
   */
  skill_slug: string;

  /**
   * @description Relative POSIX file path inside the skill folder.
   */
  relative_path: string;

  /**
   * @description MIME media type.
   */
  mime_type: string;

  /**
   * @description UTF-8 byte length of the stored content.
   */
  size_bytes: number;

  /**
   * @description Precomputed integrity digest (`sha256:<hex>`).
   */
  sha256_digest: string;

  /**
   * @description Unix epoch update timestamp in milliseconds.
   */
  updated_at: number;
}

/**
 * @description Raw SQLite row returned from the Cloudflare D1 `skill_files` table including `content`.
 */
interface D1SkillFileFullRow extends D1SkillFileMetadataRow {
  /**
   * @description Full UTF-8 text body of the skill file.
   */
  content: string;
}

/**
 * @description Outbound persistence adapter backed by Cloudflare D1 SQLite storing dynamic MCP skills
 * and their supporting files with automatic schema initialization and metadata-first reads.
 */
export class D1SkillRepository implements ISkillRepository {
  /**
   * @description Tracks Cloudflare D1 database instances whose `skills` and `skill_files` tables have been verified.
   */
  private static readonly initializedDatabases = new WeakSet<D1Database>();

  /**
   * @description Mandatory Cloudflare D1 database binding instance.
   */
  private readonly database: D1Database;

  /**
   * @description Initializes a new D1SkillRepository instance.
   * @param database Mandatory Cloudflare D1 database binding instance.
   * @throws Error if the `D1Database` binding is missing or invalid.
   */
  public constructor(database: D1Database) {
    if (!database || typeof database.prepare !== "function") {
      throw new Error("D1SkillRepository requires a valid Cloudflare D1Database binding ('DB').");
    }
    this.database = database;
  }

  /**
   * @description Ensures the `skills` and `skill_files` tables and indexes exist in Cloudflare D1 storage.
   * @param database Target Cloudflare D1 database instance.
   * @returns Promise resolving once schema verification completes.
   * @throws Error if table or index DDL statements fail.
   */
  private async ensureSkillsTables(database: D1Database): Promise<void> {
    if (D1SkillRepository.initializedDatabases.has(database)) {
      return;
    }

    await database
      .prepare(
        `CREATE TABLE IF NOT EXISTS skills (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          frontmatter_json TEXT NOT NULL,
          prompt_name TEXT,
          prompt_title TEXT,
          prompt_description TEXT,
          prompt_arguments_json TEXT NOT NULL DEFAULT '[]',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
      )
      .run();

    await database
      .prepare(
        `CREATE TABLE IF NOT EXISTS skill_files (
          skill_slug TEXT NOT NULL,
          relative_path TEXT NOT NULL,
          content TEXT NOT NULL,
          mime_type TEXT NOT NULL DEFAULT 'text/markdown',
          size_bytes INTEGER NOT NULL,
          sha256_digest TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (skill_slug, relative_path),
          FOREIGN KEY (skill_slug) REFERENCES skills(slug) ON DELETE CASCADE
        )`,
      )
      .run();

    await database.prepare("CREATE INDEX IF NOT EXISTS idx_skills_enabled ON skills(enabled)").run();
    await database.prepare("CREATE INDEX IF NOT EXISTS idx_skill_files_slug ON skill_files(skill_slug)").run();

    D1SkillRepository.initializedDatabases.add(database);
  }

  /**
   * @description Parses a serialized `frontmatter_json` column safely into a `SkillFrontmatter` object.
   * @param serializedFrontmatter Raw JSON string stored in D1.
   * @param fallbackName Fallback skill name when JSON parsing yields an unexpected value.
   * @param fallbackDescription Fallback skill description when JSON parsing yields an unexpected value.
   * @returns Normalized `SkillFrontmatter` object.
   */
  private parseFrontmatterColumn(serializedFrontmatter: string, fallbackName: string, fallbackDescription: string): SkillFrontmatter {
    try {
      const parsedValue = JSON.parse(serializedFrontmatter) as unknown;
      if (typeof parsedValue === "object" && parsedValue !== null && !Array.isArray(parsedValue)) {
        const record = parsedValue as Record<string, unknown>;
        return {
          ...record,
          name: typeof record.name === "string" ? record.name : fallbackName,
          description: typeof record.description === "string" ? record.description : fallbackDescription,
        };
      }
    } catch {
      // Fallback safely to indexed columns if stored JSON was corrupted.
    }

    return {
      name: fallbackName,
      description: fallbackDescription,
    };
  }

  /**
   * @description Parses a serialized `prompt_arguments_json` column safely into `SkillPromptArgument[]`.
   * @param serializedArguments Raw JSON string stored in D1.
   * @returns Normalized array of `SkillPromptArgument`.
   */
  private parsePromptArgumentsColumn(serializedArguments: string): SkillPromptArgument[] {
    try {
      const parsedValue = JSON.parse(serializedArguments) as unknown;
      if (Array.isArray(parsedValue)) {
        return parsedValue.filter((entry): entry is SkillPromptArgument => typeof entry === "object" && entry !== null && typeof (entry as SkillPromptArgument).name === "string");
      }
    } catch {
      // Return empty prompt arguments list on malformed JSON.
    }
    return [];
  }

  /**
   * @description Maps a raw `D1SkillRow` and its metadata file entries into a domain `SkillSummaryRecord`.
   * @param skillRow Raw row from `skills`.
   * @param fileMetadataEntries File metadata entries belonging to the skill.
   * @returns Mapped `SkillSummaryRecord`.
   */
  private mapSkillSummaryRow(skillRow: D1SkillRow, fileMetadataEntries: SkillFileMetadata[]): SkillSummaryRecord {
    return {
      slug: skillRow.slug,
      name: skillRow.name,
      description: skillRow.description,
      frontmatter: this.parseFrontmatterColumn(skillRow.frontmatter_json, skillRow.name, skillRow.description),
      promptName: skillRow.prompt_name,
      promptTitle: skillRow.prompt_title,
      promptDescription: skillRow.prompt_description,
      promptArguments: this.parsePromptArgumentsColumn(skillRow.prompt_arguments_json),
      enabled: Boolean(skillRow.enabled),
      createdAt: Number(skillRow.created_at),
      updatedAt: Number(skillRow.updated_at),
      files: fileMetadataEntries,
    };
  }

  /**
   * @description Maps a raw `D1SkillFileMetadataRow` into a domain `SkillFileMetadata` record.
   * @param row Raw metadata row from `skill_files`.
   * @returns Mapped `SkillFileMetadata`.
   */
  private mapSkillFileMetadataRow(row: D1SkillFileMetadataRow): SkillFileMetadata {
    return {
      skillSlug: row.skill_slug,
      relativePath: row.relative_path,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes),
      sha256Digest: row.sha256_digest,
      updatedAt: Number(row.updated_at),
    };
  }

  /**
   * @description Lists skill summary metadata records (excluding file `content` bodies) sorted deterministically by slug and path.
   * @param options Optional filter controlling whether disabled skills are omitted.
   * @returns Promise resolving to array of `SkillSummaryRecord`.
   * @throws Error if Cloudflare D1 query execution fails.
   */
  public async listSkills(options?: SkillQueryOptions): Promise<SkillSummaryRecord[]> {
    await this.ensureSkillsTables(this.database);

    const enabledFilterClause = options?.enabledOnly ? "WHERE enabled = 1" : "";
    const skillsResult = await this.database
      .prepare(
        `SELECT slug, name, description, frontmatter_json, prompt_name, prompt_title, prompt_description, prompt_arguments_json, enabled, created_at, updated_at
         FROM skills ${enabledFilterClause} ORDER BY slug ASC`,
      )
      .all<D1SkillRow>();

    const skillRows = skillsResult.results ?? [];
    if (skillRows.length === 0) {
      return [];
    }

    const fileMetadataResult = await this.database
      .prepare(
        `SELECT skill_slug, relative_path, mime_type, size_bytes, sha256_digest, updated_at
         FROM skill_files ORDER BY skill_slug ASC, relative_path ASC`,
      )
      .all<D1SkillFileMetadataRow>();

    const filesBySlug = new Map<string, SkillFileMetadata[]>();
    for (const fileRow of fileMetadataResult.results ?? []) {
      const existingList = filesBySlug.get(fileRow.skill_slug) ?? [];
      existingList.push(this.mapSkillFileMetadataRow(fileRow));
      filesBySlug.set(fileRow.skill_slug, existingList);
    }

    return skillRows.map((skillRow) => this.mapSkillSummaryRow(skillRow, filesBySlug.get(skillRow.slug) ?? []));
  }

  /**
   * @description Retrieves lightweight metadata for a single skill by slug without loading file text bodies.
   * @param slug Unique skill slug identifier.
   * @param options Optional filter controlling whether disabled skills are omitted.
   * @returns Promise resolving to `SkillSummaryRecord`, or `null` if missing or filtered out.
   * @throws Error if Cloudflare D1 query execution fails.
   */
  public async getSkillSummaryBySlug(slug: string, options?: SkillQueryOptions): Promise<SkillSummaryRecord | null> {
    await this.ensureSkillsTables(this.database);

    const enabledFilterClause = options?.enabledOnly ? "AND enabled = 1" : "";
    const skillRow = await this.database
      .prepare(
        `SELECT slug, name, description, frontmatter_json, prompt_name, prompt_title, prompt_description, prompt_arguments_json, enabled, created_at, updated_at
         FROM skills WHERE slug = ? ${enabledFilterClause}`,
      )
      .bind(slug)
      .first<D1SkillRow>();

    if (!skillRow) {
      return null;
    }

    const filesResult = await this.database
      .prepare(
        `SELECT skill_slug, relative_path, mime_type, size_bytes, sha256_digest, updated_at
         FROM skill_files WHERE skill_slug = ? ORDER BY relative_path ASC`,
      )
      .bind(slug)
      .all<D1SkillFileMetadataRow>();

    const fileMetadataList = (filesResult.results ?? []).map((row) => this.mapSkillFileMetadataRow(row));
    return this.mapSkillSummaryRow(skillRow, fileMetadataList);
  }

  /**
   * @description Retrieves complete skill details including all file contents for editing or export in the Admin UI.
   * @param slug Unique skill slug identifier.
   * @returns Promise resolving to `SkillDetailRecord`, or `null` if not found.
   * @throws Error if Cloudflare D1 query execution fails.
   */
  public async getSkillDetailBySlug(slug: string): Promise<SkillDetailRecord | null> {
    await this.ensureSkillsTables(this.database);

    const skillRow = await this.database
      .prepare(
        `SELECT slug, name, description, frontmatter_json, prompt_name, prompt_title, prompt_description, prompt_arguments_json, enabled, created_at, updated_at
         FROM skills WHERE slug = ?`,
      )
      .bind(slug)
      .first<D1SkillRow>();

    if (!skillRow) {
      return null;
    }

    const filesResult = await this.database
      .prepare(
        `SELECT skill_slug, relative_path, content, mime_type, size_bytes, sha256_digest, updated_at
         FROM skill_files WHERE skill_slug = ? ORDER BY relative_path ASC`,
      )
      .bind(slug)
      .all<D1SkillFileFullRow>();

    const fullFiles: SkillFileRecord[] = (filesResult.results ?? []).map((row) => ({
      ...this.mapSkillFileMetadataRow(row),
      content: row.content,
    }));

    const summary = this.mapSkillSummaryRow(skillRow, []);
    return {
      ...summary,
      files: fullFiles,
    };
  }

  /**
   * @description Lazily retrieves a single skill file's content and metadata by slug and relative path.
   * @param slug Unique skill slug identifier.
   * @param relativePath Relative POSIX path within the skill bundle.
   * @param options Optional filter requiring the parent skill to be enabled.
   * @returns Promise resolving to `SkillFileRecord`, or `null` if missing or disabled.
   * @throws Error if Cloudflare D1 query execution fails.
   */
  public async getSkillFile(slug: string, relativePath: string, options?: SkillQueryOptions): Promise<SkillFileRecord | null> {
    await this.ensureSkillsTables(this.database);

    const querySql = options?.enabledOnly
      ? `SELECT skill_files.skill_slug, skill_files.relative_path, skill_files.content, skill_files.mime_type, skill_files.size_bytes, skill_files.sha256_digest, skill_files.updated_at
         FROM skill_files
         INNER JOIN skills ON skills.slug = skill_files.skill_slug
         WHERE skill_files.skill_slug = ? AND skill_files.relative_path = ? AND skills.enabled = 1`
      : `SELECT skill_slug, relative_path, content, mime_type, size_bytes, sha256_digest, updated_at
         FROM skill_files WHERE skill_slug = ? AND relative_path = ?`;

    const fileRow = await this.database.prepare(querySql).bind(slug, relativePath).first<D1SkillFileFullRow>();
    if (!fileRow) {
      return null;
    }

    return {
      ...this.mapSkillFileMetadataRow(fileRow),
      content: fileRow.content,
    };
  }

  /**
   * @description Persists or replaces a complete skill bundle and synchronizes its associated file records atomically via `batch`.
   * @param skillRecord Complete validated skill record to store.
   * @returns Promise resolving when persistence completes.
   * @throws Error if Cloudflare D1 batch execution fails.
   */
  public async upsertSkill(skillRecord: SkillDetailRecord): Promise<void> {
    await this.ensureSkillsTables(this.database);

    const statements: D1PreparedStatement[] = [
      this.database
        .prepare(
          `INSERT OR REPLACE INTO skills
            (slug, name, description, frontmatter_json, prompt_name, prompt_title, prompt_description, prompt_arguments_json, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          skillRecord.slug,
          skillRecord.name,
          skillRecord.description,
          JSON.stringify(skillRecord.frontmatter),
          skillRecord.promptName,
          skillRecord.promptTitle,
          skillRecord.promptDescription,
          JSON.stringify(skillRecord.promptArguments),
          skillRecord.enabled ? 1 : 0,
          skillRecord.createdAt,
          skillRecord.updatedAt,
        ),
      this.database.prepare("DELETE FROM skill_files WHERE skill_slug = ?").bind(skillRecord.slug),
    ];

    for (const fileRecord of skillRecord.files) {
      statements.push(
        this.database
          .prepare(
            `INSERT OR REPLACE INTO skill_files
              (skill_slug, relative_path, content, mime_type, size_bytes, sha256_digest, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(skillRecord.slug, fileRecord.relativePath, fileRecord.content, fileRecord.mimeType, fileRecord.sizeBytes, fileRecord.sha256Digest, fileRecord.updatedAt),
      );
    }

    await this.database.batch(statements);
  }

  /**
   * @description Updates the enabled/disabled state of an existing skill.
   * @param slug Unique skill slug identifier.
   * @param enabled Desired enabled boolean state.
   * @param updatedAt Unix epoch timestamp in milliseconds.
   * @returns Promise resolving to `true` when the skill existed and was updated; `false` otherwise.
   * @throws Error if Cloudflare D1 update fails.
   */
  public async setSkillEnabled(slug: string, enabled: boolean, updatedAt: number): Promise<boolean> {
    await this.ensureSkillsTables(this.database);

    const result = await this.database
      .prepare("UPDATE skills SET enabled = ?, updated_at = ? WHERE slug = ?")
      .bind(enabled ? 1 : 0, updatedAt, slug)
      .run();

    return (result.meta?.changes ?? 0) === 1;
  }

  /**
   * @description Deletes a skill and all of its associated files by slug.
   * @param slug Unique skill slug identifier.
   * @returns Promise resolving to `true` when the skill existed and was deleted; `false` otherwise.
   * @throws Error if Cloudflare D1 deletion fails.
   */
  public async deleteSkill(slug: string): Promise<boolean> {
    await this.ensureSkillsTables(this.database);

    await this.database.prepare("DELETE FROM skill_files WHERE skill_slug = ?").bind(slug).run();
    const deleteSkillResult = await this.database.prepare("DELETE FROM skills WHERE slug = ?").bind(slug).run();

    return (deleteSkillResult.meta?.changes ?? 0) === 1;
  }
}
