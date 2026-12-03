/**
 * @description Technology-agnostic domain services barrel export.
 */
export { spotlightContent, createTextResult, createTrustedTextResult, createErrorResult } from "./spotlight.service";
export { escapeHtml } from "./html.util";
export { formatFileDiffFromBlocks, normalizeLineDiffBlockChangeType } from "./pull-request-diff.service";
export {
  buildSkillResourceUri,
  normalizeSkillFilePath,
  normalizeSkillSlug,
  parseSkillFrontmatter,
  parseSkillResourceUri,
  resolveSkillFileMimeType,
  splitSkillFrontmatter,
  validateSkillDescription,
} from "./skill-frontmatter.service";
