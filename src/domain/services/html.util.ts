/**
 * @description Escapes HTML special characters for safe inclusion in Telegram HTML-formatted messages.
 * Telegram Bot API HTML mode strictly requires escaping '&', '<', '>', '"', and '''.
 * @param rawString The unescaped input string.
 * @returns The escaped HTML string safe for Telegram messaging.
 */
export function escapeHtml(rawString: string): string {
  return (rawString || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}
