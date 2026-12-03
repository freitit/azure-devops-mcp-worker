/**
 * @description Canonical DaisyUI theme identifiers supported across all Worker-rendered HTML pages.
 */
export const UI_THEME_NAMES = {
  /**
   * @description High-contrast Carbon Graphite dark theme aligned with the Developer Workbench aesthetic.
   */
  DARK: "mcp-dark",

  /**
   * @description Accessible Warm Alabaster Paper light theme for daytime environments.
   */
  LIGHT: "mcp-light",
} as const;

/**
 * @description Browser `localStorage` key used to persist the user's selected Dark/Light theme preference.
 */
export const UI_THEME_STORAGE_KEY = "azure-devops-mcp-theme";

/**
 * @description HTML-safe sentinel placeholder tokens embedded in Vue-compiled HTML templates and fragments.
 * Tokens intentionally avoid `<` and `>` characters so Vue SSR HTML escaping leaves them intact.
 */
export const UI_TEMPLATE_TOKENS = {
  /**
   * @description Request origin URL placeholder used for logo, favicon, and OpenGraph image URLs.
   */
  REQUEST_ORIGIN: "%%MCP_REQUEST_ORIGIN%%",

  /**
   * @description HTTP status code placeholder for error and access-denied pages.
   */
  STATUS_CODE: "%%MCP_STATUS_CODE%%",

  /**
   * @description Access denial explanation placeholder.
   */
  REASON: "%%MCP_REASON%%",

  /**
   * @description OAuth authorization error message placeholder.
   */
  ERROR_MESSAGE: "%%MCP_ERROR_MESSAGE%%",

  /**
   * @description OAuth client display name placeholder.
   */
  CLIENT_NAME: "%%MCP_CLIENT_NAME%%",

  /**
   * @description OAuth client identifier placeholder.
   */
  CLIENT_ID: "%%MCP_CLIENT_ID%%",

  /**
   * @description Verified CIMD client domain placeholder.
   */
  CLIENT_DOMAIN: "%%MCP_CLIENT_DOMAIN%%",

  /**
   * @description OAuth redirect target host placeholder.
   */
  REDIRECT_HOST: "%%MCP_REDIRECT_HOST%%",

  /**
   * @description Opaque CSRF-bound OAuth consent handle placeholder.
   */
  CONSENT_HANDLE: "%%MCP_CONSENT_HANDLE%%",

  /**
   * @description Slot placeholder receiving either the verified or unverified client domain HTML fragment.
   */
  CLIENT_DOMAIN_SECTION: "%%MCP_CLIENT_DOMAIN_SECTION%%",

  /**
   * @description Slot placeholder receiving the loopback redirect warning HTML fragment when applicable.
   */
  LOOPBACK_WARNING_SECTION: "%%MCP_LOOPBACK_WARNING_SECTION%%",

  /**
   * @description Slot placeholder receiving the rendered list of OAuth scope checkbox HTML fragments.
   */
  SCOPE_ITEMS_SECTION: "%%MCP_SCOPE_ITEMS_SECTION%%",

  /**
   * @description Slot placeholder receiving the optional server access secret input HTML fragment.
   */
  ACCESS_SECRET_SECTION: "%%MCP_ACCESS_SECRET_SECTION%%",

  /**
   * @description OAuth scope identifier placeholder inside a scope checkbox fragment.
   */
  SCOPE_VALUE: "%%MCP_SCOPE_VALUE%%",

  /**
   * @description Human-readable OAuth scope description placeholder inside a scope checkbox fragment.
   */
  SCOPE_DESCRIPTION: "%%MCP_SCOPE_DESCRIPTION%%",

  /**
   * @description Inline JSON bootstrap payload placeholder inside the Skills Admin SPA HTML document.
   */
  ADMIN_BOOTSTRAP_JSON: "%%MCP_ADMIN_BOOTSTRAP_JSON%%",

  /**
   * @description Authenticated administrator email placeholder used in initial metadata and `<noscript>` fallback.
   */
  ADMIN_EMAIL_PREVIEW: "%%MCP_ADMIN_EMAIL_PREVIEW%%",

  /**
   * @description Authentication mode badge label placeholder used in initial metadata and `<noscript>` fallback.
   */
  ADMIN_AUTH_BADGE_PREVIEW: "%%MCP_ADMIN_AUTH_BADGE_PREVIEW%%",

  /**
   * @description Cloudflare Access logout path placeholder used in initial metadata and `<noscript>` fallback.
   */
  ADMIN_LOGOUT_PATH_PREVIEW: "%%MCP_ADMIN_LOGOUT_PATH_PREVIEW%%",
} as const;
