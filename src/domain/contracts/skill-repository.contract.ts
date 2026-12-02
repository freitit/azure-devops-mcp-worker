import type { SkillDetailRecord, SkillFileRecord, SkillSummaryRecord } from "../models/skill.model";

/**
 * @description Options controlling repository queries for dynamic skills.
 */
export interface SkillQueryOptions {
  /**
   * @description When true, returns only enabled skills (`enabled = 1`).
   */
  enabledOnly?: boolean;
}

/**
 * @description Outbound persistence port contract for storing and querying dynamic MCP skills and their files in Cloudflare D1.
 */
export interface ISkillRepository {
  /**
   * @description Lists skill summary metadata records (excluding file `content` bodies) sorted deterministically by slug and path.
   * @param options Optional filter controlling whether disabled skills are omitted.
   * @returns Promise resolving to array of `SkillSummaryRecord`.
   * @throws Error if persistence query execution fails.
   */
  listSkills(options?: SkillQueryOptions): Promise<SkillSummaryRecord[]>;

  /**
   * @description Retrieves lightweight metadata for a single skill by slug without loading file text bodies.
   * @param slug Unique skill slug identifier.
   * @param options Optional filter controlling whether disabled skills are omitted.
   * @returns Promise resolving to `SkillSummaryRecord`, or `null` if missing or filtered out.
   * @throws Error if persistence query execution fails.
   */
  getSkillSummaryBySlug(slug: string, options?: SkillQueryOptions): Promise<SkillSummaryRecord | null>;

  /**
   * @description Retrieves complete skill details including all file contents for editing or export in the Admin UI.
   * @param slug Unique skill slug identifier.
   * @returns Promise resolving to `SkillDetailRecord`, or `null` if not found.
   * @throws Error if persistence query execution fails.
   */
  getSkillDetailBySlug(slug: string): Promise<SkillDetailRecord | null>;

  /**
   * @description Lazily retrieves a single skill file's content and metadata by slug and relative path.
   * @param slug Unique skill slug identifier.
   * @param relativePath Relative POSIX path within the skill bundle.
   * @param options Optional filter requiring the parent skill to be enabled.
   * @returns Promise resolving to `SkillFileRecord`, or `null` if missing or disabled.
   * @throws Error if persistence query execution fails.
   */
  getSkillFile(slug: string, relativePath: string, options?: SkillQueryOptions): Promise<SkillFileRecord | null>;

  /**
   * @description Persists or replaces a complete skill bundle and synchronizes its associated file records.
   * @param skillRecord Complete validated skill record to store.
   * @returns Promise resolving when persistence completes.
   * @throws Error if persistence write fails.
   */
  upsertSkill(skillRecord: SkillDetailRecord): Promise<void>;

  /**
   * @description Updates the enabled/disabled state of an existing skill.
   * @param slug Unique skill slug identifier.
   * @param enabled Desired enabled boolean state.
   * @param updatedAt Unix epoch timestamp in milliseconds.
   * @returns Promise resolving to `true` when the skill existed and was updated; `false` otherwise.
   * @throws Error if persistence update fails.
   */
  setSkillEnabled(slug: string, enabled: boolean, updatedAt: number): Promise<boolean>;

  /**
   * @description Deletes a skill and all of its associated files by slug.
   * @param slug Unique skill slug identifier.
   * @returns Promise resolving to `true` when a skill was deleted; `false` otherwise.
   * @throws Error if persistence deletion fails.
   */
  deleteSkill(slug: string): Promise<boolean>;
}
