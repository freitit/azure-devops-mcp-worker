import { AzureDevOpsFileChangeType, AzureDevOpsLineDiffBlockChangeType, PULL_REQUEST_DIFF_LIMITS, PULL_REQUEST_DIFF_MESSAGES } from "../constants/pull-request-diff.constants";
import type { AzureDevOpsLineDiffBlock, FormattedPullRequestFileChange } from "../models/pull-request-diff.model";

/**
 * @description Options passed to `formatFileDiffFromBlocks` for building bounded unified diff output.
 */
export interface FormatFileDiffOptions {
  /**
   * @description Repository path of the modified file.
   */
  filePath: string;

  /**
   * @description Optional original repository path before rename.
   */
  originalPath?: string;

  /**
   * @description Azure DevOps change type (e.g., `"add"`, `"edit"`, `"delete"`, `"rename"`).
   */
  changeType: string;

  /**
   * @description Raw file text from the base commit (`undefined` when added or unavailable).
   */
  originalContent?: string | null;

  /**
   * @description Raw file text from the target commit (`undefined` when deleted or unavailable).
   */
  modifiedContent?: string | null;

  /**
   * @description Server-computed line diff blocks returned by Azure DevOps `filediffs`.
   */
  lineDiffBlocks?: AzureDevOpsLineDiffBlock[];

  /**
   * @description Optional override for maximum bytes eligible for line-level formatting.
   */
  maxFileBytes?: number;

  /**
   * @description Optional override for maximum unified diff lines emitted per file.
   */
  maxDiffLines?: number;

  /**
   * @description Optional override for context lines surrounding each modified block.
   */
  contextLineCount?: number;
}

/**
 * @description Internal inclusive-exclusive 0-based line range representing one merged unified diff hunk.
 */
interface DiffHunkWindow {
  /**
   * @description 0-based inclusive start index in the original lines array.
   */
  originalStartIndex: number;

  /**
   * @description 0-based exclusive end index in the original lines array.
   */
  originalEndIndex: number;

  /**
   * @description 0-based inclusive start index in the modified lines array.
   */
  modifiedStartIndex: number;

  /**
   * @description 0-based exclusive end index in the modified lines array.
   */
  modifiedEndIndex: number;

  /**
   * @description Non-empty change blocks falling within this merged hunk window.
   */
  blocks: AzureDevOpsLineDiffBlock[];
}

/**
 * @description Shared UTF-8 encoder reused across size checks without per-call allocations.
 */
const UTF8_TEXT_ENCODER = new TextEncoder();

/**
 * @description Mapping from lowercase Azure DevOps string `changeType` labels to numeric `AzureDevOpsLineDiffBlockChangeType` values.
 */
const LINE_DIFF_BLOCK_TYPE_BY_NAME: Readonly<Record<string, AzureDevOpsLineDiffBlockChangeType>> = {
  none: AzureDevOpsLineDiffBlockChangeType.None,
  add: AzureDevOpsLineDiffBlockChangeType.Add,
  delete: AzureDevOpsLineDiffBlockChangeType.Delete,
  edit: AzureDevOpsLineDiffBlockChangeType.Edit,
};

/**
 * @description Normalizes either numeric (`0..3`) or string (`"none"`, `"add"`, `"delete"`, `"edit"`) Azure DevOps
 * `LineDiffBlock.changeType` values into `AzureDevOpsLineDiffBlockChangeType`.
 * @param rawChangeType Raw `changeType` value from Azure DevOps `filediffs`.
 * @returns Normalized `AzureDevOpsLineDiffBlockChangeType` enum value.
 */
export function normalizeLineDiffBlockChangeType(rawChangeType: number | string): AzureDevOpsLineDiffBlockChangeType {
  if (typeof rawChangeType === "number") {
    if (rawChangeType === AzureDevOpsLineDiffBlockChangeType.Add || rawChangeType === AzureDevOpsLineDiffBlockChangeType.Delete || rawChangeType === AzureDevOpsLineDiffBlockChangeType.Edit) {
      return rawChangeType;
    }
    return AzureDevOpsLineDiffBlockChangeType.None;
  }

  return LINE_DIFF_BLOCK_TYPE_BY_NAME[rawChangeType.trim().toLowerCase()] ?? AzureDevOpsLineDiffBlockChangeType.None;
}

/**
 * @description Splits text content into lines after normalizing CRLF line endings.
 * Preserves trailing empty line only when non-empty content does not end cleanly.
 * @param content Raw file text content.
 * @returns Array of source lines.
 */
function splitNormalizedLines(content: string): string[] {
  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/**
 * @description Checks whether text contains NUL bytes or exceeds the configured byte limit.
 * @param content Optional file text to inspect.
 * @param maxFileBytes Maximum permitted UTF-8 byte length.
 * @returns Truncation reason string if disqualified, or `undefined` when safe to slice.
 */
function validateTextInspectability(content: string | null | undefined, maxFileBytes: number): string | undefined {
  if (content === null || content === undefined) {
    return undefined;
  }

  if (content.includes("\0")) {
    return PULL_REQUEST_DIFF_MESSAGES.BINARY_FILE_OMITTED;
  }

  // Fast upper-bound character count check avoids encoding huge payloads unless near the threshold.
  if (content.length > maxFileBytes || UTF8_TEXT_ENCODER.encode(content).byteLength > maxFileBytes) {
    return PULL_REQUEST_DIFF_MESSAGES.FILE_TOO_LARGE;
  }

  return undefined;
}

/**
 * @description Appends formatted diff lines up to `maxDiffLines`, returning whether truncation occurred.
 * @param targetLines Destination array receiving formatted diff lines.
 * @param candidateLines Lines to append.
 * @param maxDiffLines Maximum total lines allowed in `targetLines`.
 * @returns True if all candidate lines fit; false when truncated.
 */
function appendBoundedLines(targetLines: string[], candidateLines: readonly string[], maxDiffLines: number): boolean {
  for (const candidateLine of candidateLines) {
    if (targetLines.length >= maxDiffLines) {
      return false;
    }
    targetLines.push(candidateLine);
  }
  return true;
}

/**
 * @description Formats an added-only or deleted-only file into a single bounded unified diff hunk in O(n) time.
 * @param headerPath File path displayed in the diff header.
 * @param sourceLines Array of lines from the added or deleted file.
 * @param prefix Line prefix (`"+"` for added, `"-"` for deleted).
 * @param maxDiffLines Maximum diff lines permitted.
 * @returns Object containing the formatted `unifiedDiff` string and whether line truncation occurred.
 */
function formatSingleSideDiff(headerPath: string, sourceLines: readonly string[], prefix: "+" | "-", maxDiffLines: number): { unifiedDiff: string; truncated: boolean } {
  const totalLines = sourceLines.length;
  const headerLines = prefix === "+" ? [`--- /dev/null`, `+++ b/${headerPath}`, `@@ -0,0 +1,${totalLines} @@`] : [`--- a/${headerPath}`, `+++ /dev/null`, `@@ -1,${totalLines} +0,0 @@`];

  const outputLines: string[] = [...headerLines];
  const prefixedLines = sourceLines.map((lineText) => `${prefix}${lineText}`);
  const allFit = appendBoundedLines(outputLines, prefixedLines, maxDiffLines);

  return {
    unifiedDiff: outputLines.join("\n"),
    truncated: !allFit,
  };
}

/**
 * @description Builds merged hunk windows from Azure DevOps `lineDiffBlocks` using O(k) linear pass.
 * @param changedBlocks Non-unchanged diff blocks sorted in file order.
 * @param originalLineCount Total lines in the original file.
 * @param modifiedLineCount Total lines in the modified file.
 * @param contextLineCount Unchanged context lines surrounding each block.
 * @returns Merged hunk windows ready for line slicing.
 */
function buildHunkWindows(changedBlocks: readonly AzureDevOpsLineDiffBlock[], originalLineCount: number, modifiedLineCount: number, contextLineCount: number): DiffHunkWindow[] {
  const windows: DiffHunkWindow[] = [];

  for (const block of changedBlocks) {
    // Azure DevOps LineDiffBlock line numbers are 1-based; convert to 0-based array indices.
    const blockOriginalStart = Math.max(0, block.originalLineNumberStart - 1);
    const blockOriginalEnd = Math.min(originalLineCount, blockOriginalStart + Math.max(0, block.originalLinesCount));
    const blockModifiedStart = Math.max(0, block.modifiedLineNumberStart - 1);
    const blockModifiedEnd = Math.min(modifiedLineCount, blockModifiedStart + Math.max(0, block.modifiedLinesCount));

    const windowOriginalStart = Math.max(0, blockOriginalStart - contextLineCount);
    const windowOriginalEnd = Math.min(originalLineCount, blockOriginalEnd + contextLineCount);
    const windowModifiedStart = Math.max(0, blockModifiedStart - contextLineCount);
    const windowModifiedEnd = Math.min(modifiedLineCount, blockModifiedEnd + contextLineCount);

    const previousWindow = windows[windows.length - 1];
    if (previousWindow && windowOriginalStart <= previousWindow.originalEndIndex && windowModifiedStart <= previousWindow.modifiedEndIndex) {
      previousWindow.originalEndIndex = Math.max(previousWindow.originalEndIndex, windowOriginalEnd);
      previousWindow.modifiedEndIndex = Math.max(previousWindow.modifiedEndIndex, windowModifiedEnd);
      previousWindow.blocks.push(block);
    } else {
      windows.push({
        originalStartIndex: windowOriginalStart,
        originalEndIndex: windowOriginalEnd,
        modifiedStartIndex: windowModifiedStart,
        modifiedEndIndex: windowModifiedEnd,
        blocks: [block],
      });
    }
  }

  return windows;
}

/**
 * @description Renders unified diff text from Azure DevOps server-computed `lineDiffBlocks` and file line arrays
 * in strict O(n) linear time without executing any diff computation on the Worker.
 * @param options File paths, change type, original/modified contents, `lineDiffBlocks`, and safety bounds.
 * @returns Formatted file change record carrying bounded `unifiedDiff` and truncation metadata.
 */
export function formatFileDiffFromBlocks(options: FormatFileDiffOptions): FormattedPullRequestFileChange {
  const maxFileBytes = options.maxFileBytes ?? PULL_REQUEST_DIFF_LIMITS.MAX_FILE_BYTES_FOR_LINE_CONTENT;
  const maxDiffLines = options.maxDiffLines ?? PULL_REQUEST_DIFF_LIMITS.MAX_DIFF_LINES_PER_FILE;
  const contextLineCount = options.contextLineCount ?? PULL_REQUEST_DIFF_LIMITS.CONTEXT_LINE_COUNT;
  const normalizedChangeType = options.changeType.trim().toLowerCase();

  const nonUnchangedBlocks = (options.lineDiffBlocks ?? []).filter((block) => normalizeLineDiffBlockChangeType(block.changeType) !== AzureDevOpsLineDiffBlockChangeType.None);

  const baseResult: FormattedPullRequestFileChange = {
    path: options.filePath,
    ...(options.originalPath && options.originalPath !== options.filePath ? { originalPath: options.originalPath } : {}),
    changeType: options.changeType,
    ...(nonUnchangedBlocks.length > 0 ? { diffBlocks: nonUnchangedBlocks } : {}),
  };

  const originalCheckError = validateTextInspectability(options.originalContent, maxFileBytes);
  if (originalCheckError) {
    return {
      ...baseResult,
      truncated: true,
      truncationReason: originalCheckError,
    };
  }

  const modifiedCheckError = validateTextInspectability(options.modifiedContent, maxFileBytes);
  if (modifiedCheckError) {
    return {
      ...baseResult,
      truncated: true,
      truncationReason: modifiedCheckError,
    };
  }

  if (normalizedChangeType === AzureDevOpsFileChangeType.Add && typeof options.modifiedContent === "string") {
    const modifiedLines = splitNormalizedLines(options.modifiedContent);
    const formatted = formatSingleSideDiff(options.filePath, modifiedLines, "+", maxDiffLines);
    return {
      ...baseResult,
      unifiedDiff: formatted.unifiedDiff,
      ...(formatted.truncated
        ? {
            truncated: true,
            truncationReason: PULL_REQUEST_DIFF_MESSAGES.DIFF_LINES_TRUNCATED,
          }
        : {}),
    };
  }

  if (normalizedChangeType === AzureDevOpsFileChangeType.Delete && typeof options.originalContent === "string") {
    const originalLines = splitNormalizedLines(options.originalContent);
    const formatted = formatSingleSideDiff(options.originalPath ?? options.filePath, originalLines, "-", maxDiffLines);
    return {
      ...baseResult,
      unifiedDiff: formatted.unifiedDiff,
      ...(formatted.truncated
        ? {
            truncated: true,
            truncationReason: PULL_REQUEST_DIFF_MESSAGES.DIFF_LINES_TRUNCATED,
          }
        : {}),
    };
  }

  if (nonUnchangedBlocks.length === 0 || typeof options.originalContent !== "string" || typeof options.modifiedContent !== "string") {
    return baseResult;
  }

  const originalLines = splitNormalizedLines(options.originalContent);
  const modifiedLines = splitNormalizedLines(options.modifiedContent);
  const hunkWindows = buildHunkWindows(nonUnchangedBlocks, originalLines.length, modifiedLines.length, contextLineCount);

  const displayOriginalPath = options.originalPath ?? options.filePath;
  const outputLines: string[] = [`--- a/${displayOriginalPath}`, `+++ b/${options.filePath}`];
  let wasTruncated = false;

  for (const hunkWindow of hunkWindows) {
    const originalHunkCount = Math.max(0, hunkWindow.originalEndIndex - hunkWindow.originalStartIndex);
    const modifiedHunkCount = Math.max(0, hunkWindow.modifiedEndIndex - hunkWindow.modifiedStartIndex);
    const hunkHeader = `@@ -${hunkWindow.originalStartIndex + 1},${originalHunkCount} +${hunkWindow.modifiedStartIndex + 1},${modifiedHunkCount} @@`;

    if (!appendBoundedLines(outputLines, [hunkHeader], maxDiffLines)) {
      wasTruncated = true;
      break;
    }

    let originalCursor = hunkWindow.originalStartIndex;
    let modifiedCursor = hunkWindow.modifiedStartIndex;

    for (const block of hunkWindow.blocks) {
      const blockOriginalStart = Math.max(originalCursor, Math.min(originalLines.length, block.originalLineNumberStart - 1));
      const blockOriginalEnd = Math.max(blockOriginalStart, Math.min(originalLines.length, blockOriginalStart + Math.max(0, block.originalLinesCount)));
      const blockModifiedStart = Math.max(modifiedCursor, Math.min(modifiedLines.length, block.modifiedLineNumberStart - 1));
      const blockModifiedEnd = Math.max(blockModifiedStart, Math.min(modifiedLines.length, blockModifiedStart + Math.max(0, block.modifiedLinesCount)));

      // Emit leading unchanged context lines from modifiedLines (identical to originalLines before the block).
      while (modifiedCursor < blockModifiedStart && originalCursor < blockOriginalStart) {
        if (!appendBoundedLines(outputLines, [` ${modifiedLines[modifiedCursor] ?? ""}`], maxDiffLines)) {
          wasTruncated = true;
          break;
        }
        modifiedCursor++;
        originalCursor++;
      }
      if (wasTruncated) {
        break;
      }

      const deletedSlice = originalLines.slice(blockOriginalStart, blockOriginalEnd).map((lineText) => `-${lineText}`);
      if (!appendBoundedLines(outputLines, deletedSlice, maxDiffLines)) {
        wasTruncated = true;
        break;
      }

      const addedSlice = modifiedLines.slice(blockModifiedStart, blockModifiedEnd).map((lineText) => `+${lineText}`);
      if (!appendBoundedLines(outputLines, addedSlice, maxDiffLines)) {
        wasTruncated = true;
        break;
      }

      originalCursor = blockOriginalEnd;
      modifiedCursor = blockModifiedEnd;
    }

    if (wasTruncated) {
      break;
    }

    // Emit trailing unchanged context lines up to the end of the merged hunk window.
    while (modifiedCursor < hunkWindow.modifiedEndIndex) {
      if (!appendBoundedLines(outputLines, [` ${modifiedLines[modifiedCursor] ?? ""}`], maxDiffLines)) {
        wasTruncated = true;
        break;
      }
      modifiedCursor++;
    }

    if (wasTruncated) {
      break;
    }
  }

  return {
    ...baseResult,
    unifiedDiff: outputLines.join("\n"),
    ...(wasTruncated
      ? {
          truncated: true,
          truncationReason: PULL_REQUEST_DIFF_MESSAGES.DIFF_LINES_TRUNCATED,
        }
      : {}),
  };
}
