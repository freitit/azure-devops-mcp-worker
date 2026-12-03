/**
 * @description Request options for retrieving pull request file changes and optional diffs from Azure DevOps.
 */
export interface PullRequestChangesRequestOptions {
  /**
   * @description Optional Azure DevOps project identifier or name.
   */
  project?: string;

  /**
   * @description Optional Git repository identifier or name.
   */
  repositoryId?: string;

  /**
   * @description Numerical pull request identifier.
   */
  pullRequestId: number;

  /**
   * @description Optional specific pull request iteration identifier (defaults to the latest iteration).
   */
  iterationId?: number;

  /**
   * @description Optional baseline iteration identifier to compare changes against.
   */
  compareTo?: number;

  /**
   * @description Whether to fetch block-level diff metadata from Azure DevOps `filediffs` API.
   */
  includeDiffs: boolean;

  /**
   * @description Whether to fetch changed file contents and format unified diff hunks with line numbers.
   */
  includeLineContent: boolean;

  /**
   * @description Maximum number of changed file entries to return per page.
   */
  top?: number;

  /**
   * @description Pagination offset of changed file entries to skip.
   */
  skip?: number;
}

/**
 * @description Single line-level diff block returned by Azure DevOps `filediffs` API (1-based line numbers).
 */
export interface AzureDevOpsLineDiffBlock {
  /**
   * @description Block change type (`0`/`"none"`, `1`/`"add"`, `2`/`"delete"`, `3`/`"edit"`).
   */
  changeType: number | string;

  /**
   * @description 1-based starting line number in the original (base) file version.
   */
  originalLineNumberStart: number;

  /**
   * @description Number of lines covered by this block in the original (base) file version.
   */
  originalLinesCount: number;

  /**
   * @description 1-based starting line number in the modified (target) file version.
   */
  modifiedLineNumberStart: number;

  /**
   * @description Number of lines covered by this block in the modified (target) file version.
   */
  modifiedLinesCount: number;
}

/**
 * @description File diff entry returned by Azure DevOps `filediffs` API containing `lineDiffBlocks`.
 */
export interface AzureDevOpsFileDiffEntry {
  /**
   * @description Repository path of the file in the target commit.
   */
  path: string;

  /**
   * @description Original repository path of the file in the base commit (differs on rename).
   */
  originalPath?: string;

  /**
   * @description Ordered array of line diff blocks for the file.
   */
  lineDiffBlocks?: AzureDevOpsLineDiffBlock[];
}

/**
 * @description Formatted pull request file change entry returned by `repo_pull_request` (`action: "get_changes"`).
 */
export interface FormattedPullRequestFileChange {
  /**
   * @description Repository path of the changed file.
   */
  path: string;

  /**
   * @description Original repository path before a rename or move, when applicable.
   */
  originalPath?: string;

  /**
   * @description Azure DevOps change type string (e.g., `"add"`, `"edit"`, `"delete"`, `"rename"`).
   */
  changeType: string;

  /**
   * @description Git object SHA-1 identifier of the modified item, when provided by Azure DevOps.
   */
  objectId?: string;

  /**
   * @description Git object SHA-1 identifier of the original item, when provided by Azure DevOps.
   */
  originalObjectId?: string;

  /**
   * @description Raw non-unchanged `lineDiffBlocks` returned by Azure DevOps `filediffs`, when requested.
   */
  diffBlocks?: AzureDevOpsLineDiffBlock[];

  /**
   * @description Bounded unified diff text with `@@` hunk headers (1-based line numbers) for remote code review.
   */
  unifiedDiff?: string;

  /**
   * @description Indicates whether line-level diff output was omitted or truncated due to size, binary, or line caps.
   */
  truncated?: boolean;

  /**
   * @description Human-readable explanation when `truncated` is `true`.
   */
  truncationReason?: string;
}

/**
 * @description Structured response payload returned by `repo_pull_request` (`action: "get_changes"`).
 */
export interface PullRequestChangesPayload {
  /**
   * @description Numerical pull request identifier.
   */
  pullRequestId: number;

  /**
   * @description Resolved Azure DevOps project name or identifier.
   */
  project: string;

  /**
   * @description Resolved Azure DevOps Git repository name or identifier.
   */
  repositoryId: string;

  /**
   * @description Pull request iteration identifier inspected for changes.
   */
  iterationId: number;

  /**
   * @description Baseline iteration identifier used when `compareTo` was supplied.
   */
  compareTo?: number;

  /**
   * @description Commit SHA-1 identifier of the base (target branch or compareTo) version.
   */
  baseCommitId?: string;

  /**
   * @description Commit SHA-1 identifier of the modified (source branch iteration) version.
   */
  targetCommitId?: string;

  /**
   * @description Total number of change entries returned on this iteration page.
   */
  totalChangeCount: number;

  /**
   * @description Number of files for which diff/line content formatting was performed.
   */
  diffFilesProcessed: number;

  /**
   * @description Indicates whether diff processing was capped by `MAX_DIFF_FILES_PER_REQUEST`.
   */
  diffTruncated: boolean;

  /**
   * @description Number of files on this page whose diff content was omitted due to the per-request file cap.
   */
  remainingFilesCount: number;

  /**
   * @description Pagination offset for the next page of changes, when provided by Azure DevOps.
   */
  nextSkip?: number;

  /**
   * @description Pagination limit for the next page of changes, when provided by Azure DevOps.
   */
  nextTop?: number;

  /**
   * @description Formatted array of file changes and optional unified diffs.
   */
  changes: FormattedPullRequestFileChange[];

  /**
   * @description Optional operational warnings (for example, file cap or API fallback notifications).
   */
  warnings?: string[];
}
