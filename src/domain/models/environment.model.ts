import type { AuthorizationServerBinding } from "@cloudflare/workers-oauth-provider";

/**
 * @description Authenticated user identity properties embedded into OAuth access tokens and propagated to the MCP Worker.
 */
export type AuthenticatedUserProps = {
  /**
   * @description Canonical authenticated user identifier owning staged HITL actions.
   */
  userId: string;

  /**
   * @description OAuth 2.1 client identifier that obtained the access token.
   */
  clientId: string;

  /**
   * @description Human-readable OAuth 2.1 client display name.
   */
  clientName: string;
};

/**
 * @description Cloudflare Worker environment bindings for the OAuth 2.1 Authorization Server Worker (`azure-devops-mcp-auth`).
 */
export interface AuthWorkerEnvironment {
  /**
   * @description Cloudflare KV Namespace binding required by `@cloudflare/workers-oauth-provider`
   * to persist registered OAuth clients, grants, and access/refresh tokens.
   */
  OAUTH_KV: KVNamespace;

  /**
   * @description Canonical OAuth 2.1 issuer origin URL (RFC 8414).
   */
  OAUTH_ISSUER: string;

  /**
   * @description Canonical protected resource HTTPS URL (RFC 9728) bound as token audience.
   */
  MCP_RESOURCE_URL: string;

  /**
   * @description Optional shared passphrase protecting the `/oauth/authorize` consent form in production.
   * When omitted (such as in local development), consent approval requires no passphrase.
   */
  OAUTH_ACCESS_SECRET?: string;
}

/**
 * @description Cloudflare Worker environment bindings for the MCP Resource Server Worker (`azure-devops-mcp-worker`).
 */
export interface McpWorkerEnvironment {
  /**
   * @description Service Binding to the OAuth 2.1 Authorization Server Worker used for remote token validation.
   */
  AUTH_SERVER: AuthorizationServerBinding<AuthenticatedUserProps>;

  /**
   * @description Canonical OAuth 2.1 issuer origin URL used in RFC 9728 protected resource metadata.
   */
  OAUTH_ISSUER: string;

  /**
   * @description Canonical protected resource HTTPS URL (RFC 9728) used for OAuth audience validation.
   */
  MCP_RESOURCE_URL: string;

  /**
   * @description Mandatory Cloudflare D1 Database binding for persistent storage of action records.
   */
  DB: D1Database;

  /**
   * @description Azure DevOps organization name (e.g., 'example-org').
   */
  AZURE_DEVOPS_ORG: string;

  /**
   * @description Personal Access Token (PAT) for authenticating against Azure DevOps REST API.
   */
  PERSONAL_ACCESS_TOKEN: string;

  /**
   * @description Comma-separated enabled toolset names ('repos,wit,core,pipelines' or 'all').
   */
  MCP_ENABLED_TOOLSETS?: string;

  /**
   * @description Telegram Bot token for sending Human-in-the-Loop notifications and callbacks.
   */
  TELEGRAM_BOT_TOKEN?: string;

  /**
   * @description Target Telegram Chat ID / User ID authorized to approve or reject staged actions.
   */
  TELEGRAM_CHAT_ID?: string;

  /**
   * @description Secret token configured on Telegram Webhook for payload validation via X-Telegram-Bot-Api-Secret-Token.
   */
  TELEGRAM_WEBHOOK_SECRET?: string;

  /**
   * @description Optional comma-separated list of allowed HTTP `Host` header hostnames for MCP requests.
   */
  MCP_ALLOWED_HOSTNAMES?: string;

  /**
   * @description Optional comma-separated list of allowed `Origin` header hostnames for MCP requests.
   */
  MCP_ALLOWED_ORIGIN_HOSTNAMES?: string;

  /**
   * @description Optional comma-separated or single allowed CORS `Access-Control-Allow-Origin` value for MCP responses.
   */
  MCP_CORS_ORIGIN?: string;

  /**
   * @description Cloudflare Zero Trust Access team domain (e.g., `'my-team.cloudflareaccess.com'` or `'https://my-team.cloudflareaccess.com'`).
   */
  CF_ACCESS_TEAM_DOMAIN?: string;

  /**
   * @description Cloudflare Access Application Audience (AUD) tag protecting `/admin/*` and `/api/admin/*`.
   */
  CF_ACCESS_AUD?: string;

  /**
   * @description Optional comma-separated allowlist of Google/IdP email addresses permitted to access the Skills Admin Console.
   */
  CF_ACCESS_ALLOWED_EMAILS?: string;

  /**
   * @description Optional local development email bypass honored strictly on loopback hosts when Cloudflare Access settings are unset.
   */
  ADMIN_LOCAL_DEV_EMAIL?: string;
}
