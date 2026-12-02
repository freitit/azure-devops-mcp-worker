import type { McpWorkerEnvironment } from "../models/environment.model";

/**
 * @description Authenticated administrator identity verified from Cloudflare Access JWT or loopback local dev override.
 */
export interface CloudflareAccessIdentity {
  /**
   * @description Indicates successful authentication and authorization.
   */
  authenticated: true;

  /**
   * @description Verified administrator email address (for example, Google Workspace or Gmail account).
   */
  email: string;

  /**
   * @description Token subject identifier (`sub` claim) or local development subject.
   */
  subject: string;

  /**
   * @description True when authentication used the loopback-only `ADMIN_LOCAL_DEV_EMAIL` override rather than a Cloudflare Access JWT.
   */
  isLocalDevBypass: boolean;
}

/**
 * @description Failed Cloudflare Access authentication or authorization outcome.
 */
export interface CloudflareAccessRejection {
  /**
   * @description Indicates authentication or authorization was denied.
   */
  authenticated: false;

  /**
   * @description HTTP status code to return (`401` missing token, `403` invalid/unauthorized token, `503` unconfigured protection).
   */
  statusCode: 401 | 403 | 503;

  /**
   * @description Human-readable explanation of why access was denied.
   */
  reason: string;
}

/**
 * @description Discriminated union representing the outcome of verifying a request against Cloudflare Access.
 */
export type CloudflareAccessVerificationResult = CloudflareAccessIdentity | CloudflareAccessRejection;

/**
 * @description Outbound security port verifying Cloudflare Access JWT assertions (Google / OIDC SSO via Zero Trust).
 */
export interface ICloudflareAccessVerifier {
  /**
   * @description Verifies an incoming HTTP request targeting an administrative endpoint against Cloudflare Access JWKS and claims.
   * @param request Incoming HTTP request carrying `Cf-Access-Jwt-Assertion` or `CF_Authorization` cookie.
   * @param environment MCP Worker environment containing `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, and optional allowlists.
   * @returns Promise resolving to verified identity or structured rejection.
   */
  verifyRequest(request: Request, environment: McpWorkerEnvironment): Promise<CloudflareAccessVerificationResult>;
}
