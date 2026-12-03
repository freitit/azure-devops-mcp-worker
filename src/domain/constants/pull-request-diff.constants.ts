/**
 * @description Supported Azure DevOps Git change types returned by pull request iteration change entries.
 */
export enum AzureDevOpsFileChangeType {
  /**
   * @description Newly added file in the pull request.
   */
  Add = "add",

  /**
   * @description Existing file modified in the pull request.
   */
  Edit = "edit",

  /**
   * @description File deleted in the pull request.
   */
  Delete = "delete",

  /**
   * @description File renamed (and optionally edited) in the pull request.
   */
  Rename = "rename",

  /**
   * @description Branching operation entry.
   */
  Branch = "branch",

  /**
   * @description Merge operation entry.
   */
  Merge = "merge",
}

/**
 * @description Normalized change types for Azure DevOps `LineDiffBlock` entries returned by the `filediffs` API.
 */
export enum AzureDevOpsLineDiffBlockChangeType {
  /**
   * @description Unchanged context block.
   */
  None = 0,

  /**
   * @description Lines added in the modified version.
   */
  Add = 1,

  /**
   * @description Lines deleted from the original version.
   */
  Delete = 2,

  /**
   * @description Lines modified between original and modified versions.
   */
  Edit = 3,
}

/**
 * @description Bounded CPU and payload limits protecting Cloudflare Workers Free-plan CPU limits during PR diff formatting.
 */
export const PULL_REQUEST_DIFF_LIMITS = {
  /**
   * @description Default maximum number of iteration change entries requested from Azure DevOps per page.
   */
  DEFAULT_TOP: 100,

  /**
   * @description Maximum number of non-folder files for which diff blocks and line content are fetched per tool invocation.
   */
  MAX_DIFF_FILES_PER_REQUEST: 15,

  /**
   * @description Maximum file payload size in bytes (200 KiB) eligible for line-level diff formatting.
   */
  MAX_FILE_BYTES_FOR_LINE_CONTENT: 204_800,

  /**
   * @description Maximum number of formatted diff lines emitted per file before truncation.
   */
  MAX_DIFF_LINES_PER_FILE: 300,

  /**
   * @description Number of unchanged context lines included before and after each modified diff block.
   */
  CONTEXT_LINE_COUNT: 3,
} as const;

/**
 * @description Azure DevOps Git REST API version identifiers used for pull request changes and file diffs.
 */
export const AZURE_DEVOPS_PULL_REQUEST_API_VERSIONS = {
  /**
   * @description Stable Azure DevOps REST API version for pull requests, iterations, changes, and repository items.
   */
  STABLE_GIT_API_VERSION: "7.1",

  /**
   * @description Preview API version supported by Azure DevOps `filediffs` endpoint.
   */
  FILE_DIFFS_PREVIEW_API_VERSION: "7.1-preview.1",
} as const;

/**
 * @description Standardized truncation and fallback messages surfaced in formatted pull request diff payloads.
 */
export const PULL_REQUEST_DIFF_MESSAGES = {
  /**
   * @description Reason attached when file content contains NUL bytes indicating a binary file.
   */
  BINARY_FILE_OMITTED: "Binary file detected; line-level diff omitted. Inspect metadata or repository path directly.",

  /**
   * @description Reason attached when a file exceeds `MAX_FILE_BYTES_FOR_LINE_CONTENT`.
   */
  FILE_TOO_LARGE: "File exceeds 200 KiB line-content limit; use repo_file to inspect targeted sections.",

  /**
   * @description Reason attached when formatted unified diff lines exceed `MAX_DIFF_LINES_PER_FILE`.
   */
  DIFF_LINES_TRUNCATED: "Diff output truncated after reaching maximum per-file line limit; use repo_file to inspect full file.",

  /**
   * @description Warning attached when more changed files exist on the page than `MAX_DIFF_FILES_PER_REQUEST`.
   */
  FILES_PER_REQUEST_CAPPED: "Diff content was capped to 15 files per request to protect worker latency; paginate with skip/top or inspect remaining files via repo_file.",

  /**
   * @description Warning attached when Azure DevOps `filediffs` endpoint is unavailable and metadata-only fallback was used.
   */
  FILE_DIFFS_UNAVAILABLE_FALLBACK: "Azure DevOps filediffs endpoint was unavailable; returned change metadata (use repo_file on source and target branches if needed).",
} as const;
