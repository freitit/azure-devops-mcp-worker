/**
 * @description Canonical route paths for the Cloudflare Access-protected Skills Admin Console and REST API.
 */
export const SKILL_ADMIN_ROUTES = {
  /**
   * @description Root admin route redirecting to the Skills Admin Console.
   */
  ADMIN_ROOT_PATH: "/admin",

  /**
   * @description HTML Skills Admin Console UI route.
   */
  ADMIN_SKILLS_PAGE_PATH: "/admin/skills",

  /**
   * @description Base JSON REST API route prefix for dynamic skill CRUD operations.
   */
  ADMIN_SKILLS_API_PREFIX: "/api/admin/skills",

  /**
   * @description Cloudflare Access logout endpoint path.
   */
  CLOUDFLARE_ACCESS_LOGOUT_PATH: "/cdn-cgi/access/logout",
} as const;

/**
 * @description Anti-CSRF custom request header required on mutating `/api/admin/skills` calls.
 */
export const SKILL_ADMIN_CSRF_HEADER_NAME = "x-requested-with";

/**
 * @description Expected anti-CSRF header value for browser fetch mutations.
 */
export const SKILL_ADMIN_CSRF_HEADER_VALUE = "fetch";

/**
 * @description Strict security response headers applied to all Admin Console HTML and API responses.
 */
export const SKILL_ADMIN_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "no-store",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self' data:; font-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
