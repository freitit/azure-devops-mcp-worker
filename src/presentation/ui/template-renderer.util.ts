/**
 * @description Replaces all occurrences of a literal sentinel token inside an HTML template string
 * without interpreting `$` replacement patterns such as `$&`, `$$`, or `$1`.
 * @param template Source HTML template or fragment string.
 * @param token Sentinel placeholder token to locate.
 * @param replacement Safe replacement string to substitute verbatim.
 * @returns Template string with every occurrence of `token` replaced.
 */
export function replaceTemplateToken(template: string, token: string, replacement: string): string {
  if (token.length === 0) {
    return template;
  }

  return template.split(token).join(replacement);
}

/**
 * @description Applies a map of sentinel placeholder tokens to literal replacement values across a template string.
 * @param template Source HTML template or fragment string.
 * @param replacements Key-value record mapping sentinel tokens to their replacement strings.
 * @returns Rendered HTML string with all supplied placeholders substituted.
 */
export function applyTemplateReplacements(template: string, replacements: Readonly<Record<string, string>>): string {
  let renderedOutput = template;

  for (const [token, replacementValue] of Object.entries(replacements)) {
    renderedOutput = replaceTemplateToken(renderedOutput, token, replacementValue);
  }

  return renderedOutput;
}

/**
 * @description Serializes a runtime value into JSON safe for embedding directly inside an HTML `<script type="application/json">` tag
 * by escaping `<`, `>`, `&`, U+2028, and U+2029 as Unicode JSON escape sequences.
 * @param value Serializable runtime configuration or bootstrap payload.
 * @returns Escaped JSON string immune to `</script>` breakout and line-separator parser errors.
 * @throws TypeError if `value` contains circular references or unsupported BigInt values.
 */
export function serializeSafeInlineJson(value: unknown): string {
  const rawJson = JSON.stringify(value);
  return rawJson
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
