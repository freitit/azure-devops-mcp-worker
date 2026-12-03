import { DEFAULT_SKILL_MIME_TYPE, MAX_SKILL_DESCRIPTION_LENGTH, MAX_SKILL_SLUG_LENGTH, SKILL_MIME_TYPE_BY_EXTENSION, SKILL_SLUG_PATTERN, SKILL_URI_SCHEME } from "../constants/skill.constants";
import type { ParsedSkillResourceUri, SkillFrontmatter } from "../models/skill.model";

/**
 * @description Splits `SKILL.md` text into its raw YAML frontmatter header and Markdown body.
 * @param markdown Raw `SKILL.md` file contents.
 * @returns Object containing `yaml` frontmatter block and `body` markdown text.
 * @throws Error if `SKILL.md` lacks opening or closing `---` YAML frontmatter delimiters.
 */
export function splitSkillFrontmatter(markdown: string): { yaml: string; body: string } {
  let normalizedText = markdown.replace(/\r\n/g, "\n");
  if (normalizedText.charCodeAt(0) === 0xfeff) {
    normalizedText = normalizedText.slice(1);
  }

  if (!normalizedText.startsWith("---\n")) {
    throw new Error("SKILL.md must start with a '---' YAML frontmatter delimiter on line 1.");
  }

  const remainingContent = normalizedText.slice(4);
  const closingMatch = /^---[\t ]*$/m.exec(remainingContent);
  if (!closingMatch) {
    throw new Error("SKILL.md frontmatter is missing a closing '---' delimiter.");
  }

  let body = remainingContent.slice(closingMatch.index + closingMatch[0].length);
  if (body.startsWith("\n")) {
    body = body.slice(1);
  }

  return {
    yaml: remainingContent.slice(0, closingMatch.index),
    body,
  };
}

/**
 * @description Unquotes a single-quoted or double-quoted YAML scalar value.
 * @param rawValue Raw trimmed scalar string.
 * @returns Unquoted string value.
 */
function unquoteYamlScalar(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * @description Parses standard `SKILL.md` YAML frontmatter supporting top-level scalars, folded/literal scalars,
 * and one-level nested string maps (such as `metadata:`), validating mandatory `name` and `description` fields.
 * @param markdown Full `SKILL.md` markdown content.
 * @returns Parsed `SkillFrontmatter` object.
 * @throws Error if frontmatter delimiters are missing or required `name`/`description` fields are absent or invalid.
 */
export function parseSkillFrontmatter(markdown: string): SkillFrontmatter {
  const { yaml } = splitSkillFrontmatter(markdown);
  const lines = yaml.split("\n");
  const parsedMap: Record<string, unknown> = {};

  let activeNestedMapKey: string | null = null;
  let activeBlockScalarKey: string | null = null;
  let activeBlockFolded = false;
  let blockLines: string[] = [];

  const flushBlockScalar = (): void => {
    if (!activeBlockScalarKey) {
      return;
    }
    const joined = activeBlockFolded ? blockLines.map((lineText) => lineText.trim()).join(" ") : blockLines.join("\n");
    parsedMap[activeBlockScalarKey] = joined.trim();
    activeBlockScalarKey = null;
    activeBlockFolded = false;
    blockLines = [];
  };

  for (const rawLine of lines) {
    if (activeBlockScalarKey !== null) {
      if (rawLine.trim().length === 0 || /^[ ]{2,}/.test(rawLine)) {
        blockLines.push(rawLine.trim());
        continue;
      }
      flushBlockScalar();
    }

    const trimmedLine = rawLine.trim();
    if (trimmedLine.length === 0 || trimmedLine.startsWith("#")) {
      continue;
    }

    const leadingSpaces = rawLine.length - rawLine.trimStart().length;
    if (rawLine[leadingSpaces] === "\t") {
      throw new Error("SKILL.md YAML frontmatter cannot use tabs for indentation.");
    }

    const colonIndex = trimmedLine.indexOf(":");
    if (colonIndex <= 0) {
      throw new Error(`Invalid YAML frontmatter line: '${trimmedLine}'.`);
    }

    const key = trimmedLine.slice(0, colonIndex).trim();
    const rawValue = trimmedLine.slice(colonIndex + 1).trim();

    if (leadingSpaces > 0) {
      if (!activeNestedMapKey) {
        throw new Error(`Unexpected indented frontmatter key '${key}'.`);
      }
      const nestedMap = (parsedMap[activeNestedMapKey] ?? {}) as Record<string, string>;
      nestedMap[key] = unquoteYamlScalar(rawValue);
      parsedMap[activeNestedMapKey] = nestedMap;
      continue;
    }

    activeNestedMapKey = null;

    if (rawValue === "") {
      parsedMap[key] = {};
      activeNestedMapKey = key;
      continue;
    }

    if (rawValue === ">" || rawValue === ">-" || rawValue === "|" || rawValue === "|-") {
      activeBlockScalarKey = key;
      activeBlockFolded = rawValue.startsWith(">");
      blockLines = [];
      continue;
    }

    parsedMap[key] = unquoteYamlScalar(rawValue);
  }

  flushBlockScalar();

  const skillName = parsedMap.name;
  const skillDescription = parsedMap.description;

  if (typeof skillName !== "string" || skillName.trim().length === 0) {
    throw new Error("SKILL.md frontmatter must contain a non-empty string 'name'.");
  }
  if (typeof skillDescription !== "string" || skillDescription.trim().length === 0) {
    throw new Error("SKILL.md frontmatter must contain a non-empty string 'description'.");
  }

  return parsedMap as SkillFrontmatter;
}

/**
 * @description Validates and normalizes a skill slug identifier.
 * @param rawSlug Candidate slug value.
 * @returns Normalized lowercase slug string.
 * @throws Error when the slug violates SEP-2640 / Agent Skills naming rules.
 */
export function normalizeSkillSlug(rawSlug: string): string {
  const normalizedSlug = rawSlug.trim();
  if (normalizedSlug.length === 0 || normalizedSlug.length > MAX_SKILL_SLUG_LENGTH || !SKILL_SLUG_PATTERN.test(normalizedSlug)) {
    throw new Error(`Skill slug '${rawSlug}' must be 1-${MAX_SKILL_SLUG_LENGTH} lowercase alphanumeric characters separated by single hyphens.`);
  }
  return normalizedSlug;
}

/**
 * @description Validates a skill frontmatter `description` length per SEP-2640.
 * @param description Skill description extracted from frontmatter.
 * @throws Error when description is empty or exceeds `MAX_SKILL_DESCRIPTION_LENGTH`.
 */
export function validateSkillDescription(description: string): void {
  const trimmed = description.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SKILL_DESCRIPTION_LENGTH) {
    throw new Error(`Skill frontmatter description must be 1-${MAX_SKILL_DESCRIPTION_LENGTH} characters.`);
  }
}

/**
 * @description Validates and normalizes a relative POSIX file path inside a skill bundle,
 * rejecting empty paths, leading slashes, Windows backslashes, `.` / `..` traversal segments, query/fragment characters, and control characters.
 * @param rawPath Candidate relative path (for example `'SKILL.md'` or `'references/checklist.md'`).
 * @returns Sanitized relative POSIX path.
 * @throws Error if the path contains invalid traversal segments or disallowed characters.
 */
export function normalizeSkillFilePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || trimmed.startsWith("/") || trimmed.includes("\\") || trimmed.includes("\0") || /[?#]/.test(trimmed)) {
    throw new Error(`Invalid skill file path '${rawPath}': must be a relative POSIX path without leading '/', '\\', '?', or '#'.`);
  }

  const segments = trimmed.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new Error(`Invalid skill file path '${rawPath}': traversal or empty segments are not allowed.`);
    }
  }

  return segments.join("/");
}

/**
 * @description Resolves a safe MIME type for a skill file path when an explicit MIME type is omitted.
 * @param relativePath Normalized relative POSIX file path.
 * @param explicitMimeType Optional MIME type supplied by the caller.
 * @returns Resolved MIME media type string.
 */
export function resolveSkillFileMimeType(relativePath: string, explicitMimeType?: string): string {
  const trimmedMime = explicitMimeType?.trim();
  if (trimmedMime) {
    return trimmedMime;
  }

  const lastDotIndex = relativePath.lastIndexOf(".");
  if (lastDotIndex !== -1) {
    const extension = relativePath.slice(lastDotIndex + 1).toLowerCase();
    const mappedMimeType = SKILL_MIME_TYPE_BY_EXTENSION[extension];
    if (mappedMimeType) {
      return mappedMimeType;
    }
  }

  return DEFAULT_SKILL_MIME_TYPE;
}

/**
 * @description Builds a canonical `skill://{slug}/{relativePath}` resource URI.
 * @param slug Validated skill slug.
 * @param relativePath Validated relative POSIX file path.
 * @returns Canonical `skill://` URI string.
 */
export function buildSkillResourceUri(slug: string, relativePath: string): string {
  const encodedSegments = relativePath.split("/").map((segment) => encodeURIComponent(segment));
  return `${SKILL_URI_SCHEME}${encodeURIComponent(slug)}/${encodedSegments.join("/")}`;
}

/**
 * @description Parses a `skill://{slug}/{relativePath}` resource URI into its slug and sanitized relative path.
 * Returns `null` for non-`skill://` URIs, malformed URLs, or URIs containing traversal segments, queries, or fragments.
 * @param rawUri Candidate resource URI.
 * @returns Parsed `ParsedSkillResourceUri` object or `null` if invalid.
 */
export function parseSkillResourceUri(rawUri: string): ParsedSkillResourceUri | null {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUri);
  } catch {
    return null;
  }

  if (parsedUrl.protocol !== "skill:" || parsedUrl.search.length > 0 || parsedUrl.hash.length > 0) {
    return null;
  }

  let decodedSlug: string;
  try {
    decodedSlug = decodeURIComponent(parsedUrl.hostname);
  } catch {
    return null;
  }

  if (!SKILL_SLUG_PATTERN.test(decodedSlug) || decodedSlug.length > MAX_SKILL_SLUG_LENGTH) {
    return null;
  }

  const rawPathname = parsedUrl.pathname.startsWith("/") ? parsedUrl.pathname.slice(1) : parsedUrl.pathname;
  if (rawPathname.length === 0) {
    return null;
  }

  const decodedSegments: string[] = [];
  for (const rawSegment of rawPathname.split("/")) {
    let decodedSegment: string;
    try {
      decodedSegment = decodeURIComponent(rawSegment);
    } catch {
      return null;
    }

    if (decodedSegment.length === 0 || decodedSegment === "." || decodedSegment === ".." || decodedSegment.includes("/") || decodedSegment.includes("\\") || decodedSegment.includes("\0")) {
      return null;
    }
    decodedSegments.push(decodedSegment);
  }

  return {
    slug: decodedSlug,
    relativePath: decodedSegments.join("/"),
  };
}
