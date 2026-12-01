import { AuthorizationError, CimdFetchError, type AuthRequest, type ConsentDescription, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { AuthenticatedUserProps, AuthWorkerEnvironment } from "../../domain/models/environment.model";
import { escapeHtml } from "../../domain/services/html.util";

/**
 * @description Constant-time secret verification callback injected by the worker composition root
 * so the presentation layer remains decoupled from lower-layer cryptographic utilities.
 * @param candidateSecret User-provided secret value to verify.
 * @param expectedSecret Configured expected secret value.
 * @returns Promise resolving to true when the secrets match identically; false otherwise.
 */
export type SecretVerifier = (candidateSecret: string, expectedSecret: string) => Promise<boolean>;

/**
 * @description Canonical OAuth 2.1 scopes offered on the interactive authorization consent form.
 */
const SUPPORTED_CONSENT_SCOPES: readonly string[] = ["mcp:read", "mcp:write", "offline_access"];

/**
 * @description Security headers applied to all consent UI and authorization error responses
 * to prevent clickjacking, framing, and sensitive form caching.
 */
const CONSENT_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
};

/**
 * @description Presentation controller handling interactive OAuth 2.1 authorization and consent at `/oauth/authorize`
 * using `@cloudflare/workers-oauth-provider`'s `OAuthHelpers` transaction lifecycle.
 */
export class OAuthAuthorizeController {
  /**
   * @description Constant-time secret verification callback used to validate `OAUTH_ACCESS_SECRET`.
   */
  private readonly verifySecret: SecretVerifier;

  /**
   * @description Initializes a new OAuthAuthorizeController instance.
   * @param verifySecret Constant-time secret verifier function injected from the composition root.
   */
  public constructor(verifySecret: SecretVerifier) {
    this.verifySecret = verifySecret;
  }

  /**
   * @description Handles `GET` and `POST` requests to `/oauth/authorize`.
   * On `GET`, parses the OAuth authorization request, starts a browser-bound consent transaction via `beginConsent`,
   * and renders the HTML-escaped consent form. On `POST`, validates user decision, optional `OAUTH_ACCESS_SECRET`,
   * and scope selections using `approveConsent`/`denyConsent` and `completeAuthorization`.
   * @param request Incoming HTTP request to `/oauth/authorize`.
   * @param oauthHelpers OAuth helper surface obtained from `authorizationServer.getOAuthApi(environment)`.
   * @param environment Authorization Server Worker environment containing optional `OAUTH_ACCESS_SECRET`.
   * @returns Promise resolving to an HTML consent page, OAuth 302 redirect response, or structured error response.
   * @throws Never throws directly; expected `AuthorizationError` and `CimdFetchError` failures are mapped to HTTP responses.
   */
  public async handleAuthorize(request: Request, oauthHelpers: OAuthHelpers, environment: AuthWorkerEnvironment): Promise<Response> {
    const requestUrl = new URL(request.url);

    if (request.method === "GET") {
      return this.handleGetConsent(request, requestUrl, oauthHelpers, environment);
    }

    if (request.method === "POST") {
      return this.handlePostConsent(request, requestUrl, oauthHelpers, environment);
    }

    return new Response("Method Not Allowed", {
      status: 405,
      headers: {
        Allow: "GET, POST",
        ...CONSENT_SECURITY_HEADERS,
      },
    });
  }

  /**
   * @description Handles `GET /oauth/authorize` by validating the request, describing client metadata,
   * starting a CSRF-bound consent transaction, and rendering the HTML consent page.
   * @param request Incoming HTTP GET request.
   * @param requestUrl Parsed request URL.
   * @param oauthHelpers OAuth helper API bound to the Authorization Server environment.
   * @param environment Authorization Server Worker environment.
   * @returns Promise resolving to the consent HTML page or an OAuth error response.
   */
  private async handleGetConsent(request: Request, requestUrl: URL, oauthHelpers: OAuthHelpers, environment: AuthWorkerEnvironment): Promise<Response> {
    try {
      const authorizationRequest: AuthRequest = await oauthHelpers.parseAuthRequest(request);
      const consentDescription: ConsentDescription = await oauthHelpers.describeConsent(authorizationRequest);
      const consentTransaction = await oauthHelpers.beginConsent(authorizationRequest);

      return this.renderConsentPage(requestUrl.origin, consentDescription, consentTransaction.handle, consentTransaction.headers, Boolean(environment.OAUTH_ACCESS_SECRET));
    } catch (error: unknown) {
      return this.mapAuthorizationFailureToResponse(requestUrl.origin, error);
    }
  }

  /**
   * @description Processes `POST /oauth/authorize` consent submission (`approve` or `deny`).
   * Verifies `OAUTH_ACCESS_SECRET` in constant time before calling `approveConsent` so failed secret checks
   * do not consume the single-use KV consent transaction handle.
   * @param request Incoming HTTP POST request containing form-encoded consent parameters.
   * @param requestUrl Parsed request URL.
   * @param oauthHelpers OAuth helper API bound to the Authorization Server environment.
   * @param environment Authorization Server Worker environment.
   * @returns Promise resolving to a 302 OAuth redirect or an HTTP 400/403 error response.
   */
  private async handlePostConsent(request: Request, requestUrl: URL, oauthHelpers: OAuthHelpers, environment: AuthWorkerEnvironment): Promise<Response> {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return this.renderErrorPage(requestUrl.origin, "Malformed form submission.", 400);
    }

    const consentHandle = formData.get("consentHandle")?.toString() ?? "";
    const decision = formData.get("decision")?.toString() ?? "";

    if (!consentHandle) {
      return this.renderErrorPage(requestUrl.origin, "Missing consent transaction handle.", 400);
    }

    if (decision === "deny") {
      try {
        const deniedConsent = await oauthHelpers.denyConsent(request, consentHandle);
        const responseHeaders = new Headers(deniedConsent.headers);
        responseHeaders.set("Cache-Control", CONSENT_SECURITY_HEADERS["Cache-Control"]);
        responseHeaders.set("Content-Security-Policy", CONSENT_SECURITY_HEADERS["Content-Security-Policy"]);
        responseHeaders.set("X-Frame-Options", CONSENT_SECURITY_HEADERS["X-Frame-Options"]);
        return new Response(null, {
          status: 302,
          headers: responseHeaders,
        });
      } catch (error: unknown) {
        return this.mapAuthorizationFailureToResponse(requestUrl.origin, error);
      }
    }

    if (decision !== "approve") {
      return this.renderErrorPage(requestUrl.origin, "Invalid consent decision.", 400);
    }

    // Verify access secret BEFORE calling approveConsent because approveConsent consumes the single-use KV handle immediately.
    if (environment.OAUTH_ACCESS_SECRET) {
      const providedSecret = formData.get("accessSecret")?.toString() ?? "";
      const isValidSecret = await this.verifySecret(providedSecret, environment.OAUTH_ACCESS_SECRET);
      if (!isValidSecret) {
        return this.renderErrorPage(requestUrl.origin, "Invalid access secret. Authorization was not approved.", 403);
      }
    }

    const selectedScopes = formData
      .getAll("scope")
      .map((scopeEntry) => scopeEntry.toString().trim())
      .filter(Boolean);

    if (selectedScopes.length === 0) {
      return this.renderErrorPage(requestUrl.origin, "Select at least one permission scope to approve access, or click Deny.", 400);
    }

    try {
      const approvedConsent = await oauthHelpers.approveConsent(request, consentHandle, { scope: selectedScopes });

      const finalScopes = approvedConsent.request.scope.length > 0 ? approvedConsent.request.scope : ["mcp:read"];
      const consentDescription = await oauthHelpers.describeConsent(approvedConsent.request);
      const clientDisplayName = consentDescription.clientName || approvedConsent.request.clientId;
      const userProperties: AuthenticatedUserProps = {
        userId: "authorized-operator",
        clientId: approvedConsent.request.clientId,
        clientName: clientDisplayName,
      };

      const { redirectTo } = await oauthHelpers.completeAuthorization({
        request: approvedConsent.request,
        userId: "authorized-operator",
        metadata: {
          label: clientDisplayName,
        },
        scope: finalScopes,
        props: userProperties,
      });

      const responseHeaders = new Headers(approvedConsent.headers);
      responseHeaders.set("Location", redirectTo);
      responseHeaders.set("Cache-Control", "no-store");
      responseHeaders.set("Content-Security-Policy", "frame-ancestors 'none'");
      responseHeaders.set("X-Frame-Options", "DENY");

      return new Response(null, {
        status: 302,
        headers: responseHeaders,
      });
    } catch (error: unknown) {
      return this.mapAuthorizationFailureToResponse(requestUrl.origin, error);
    }
  }

  /**
   * @description Converts `AuthorizationError`, `CimdFetchError`, and unexpected validation failures
   * into safe OAuth redirects (when `redirectTo` is verified) or local framed-protected HTML error pages.
   * @param requestOrigin Request origin URL used to reference branding icon assets.
   * @param error Unknown error thrown during OAuth request parsing, CIMD lookup, or consent verification.
   * @returns HTTP 302 redirect Response or HTTP 400 error HTML Response.
   */
  private mapAuthorizationFailureToResponse(requestOrigin: string, error: unknown): Response {
    if (error instanceof AuthorizationError) {
      if (error.redirectTo) {
        const redirectResponse = Response.redirect(error.redirectTo, 302);
        const responseHeaders = new Headers(redirectResponse.headers);
        responseHeaders.set("Cache-Control", CONSENT_SECURITY_HEADERS["Cache-Control"]);
        responseHeaders.set("Content-Security-Policy", CONSENT_SECURITY_HEADERS["Content-Security-Policy"]);
        responseHeaders.set("X-Frame-Options", CONSENT_SECURITY_HEADERS["X-Frame-Options"]);
        return new Response(null, {
          status: 302,
          headers: responseHeaders,
        });
      }
      return this.renderErrorPage(requestOrigin, error.description, 400);
    }

    if (error instanceof CimdFetchError) {
      return this.renderErrorPage(requestOrigin, `Failed to resolve client metadata document: ${error.detail}`, 400);
    }

    const errorMessage = error instanceof Error ? error.message : "Invalid OAuth authorization request.";
    return this.renderErrorPage(requestOrigin, errorMessage, 400);
  }

  /**
   * @description Renders the HTML OAuth 2.1 consent page with XSS-escaped client metadata,
   * verified CIMD domain badge (when present), redirect target host, loopback warning,
   * scope checkboxes, hidden transaction handle, and optional access secret field.
   * @param requestOrigin Request origin URL used for icon asset references.
   * @param consentDescription Validated client and redirect metadata returned by `describeConsent`.
   * @param consentHandle Single-use opaque transaction handle returned by `beginConsent`.
   * @param transactionHeaders Security and `__Host-` binding cookie headers returned by `beginConsent`.
   * @param requiresAccessSecret Whether `OAUTH_ACCESS_SECRET` is configured and must be entered.
   * @returns HTTP 200 Response containing the rendered HTML consent page and transaction headers.
   */
  private renderConsentPage(requestOrigin: string, consentDescription: ConsentDescription, consentHandle: string, transactionHeaders: Headers, requiresAccessSecret: boolean): Response {
    const requestedScopes = consentDescription.scope.length > 0 ? consentDescription.scope : ["mcp:read"];
    const clientDomainHtml = consentDescription.clientDomain
      ? `<div><strong>Verified Client Domain:</strong> <span class="verified-domain">${escapeHtml(consentDescription.clientDomain)}</span></div>`
      : `<div><strong>Client Verification:</strong> <span class="unverified-note">Unverified client name (no CIMD domain)</span></div>`;

    const loopbackWarningHtml = consentDescription.redirectIsLoopback
      ? `<p class="warning">Warning: Redirect target is a local loopback address (<code>${escapeHtml(consentDescription.redirectHost)}</code>). Ensure you initiated this login from a trusted local application.</p>`
      : "";

    const scopeCheckboxesHtml = SUPPORTED_CONSENT_SCOPES.map((scopeOption) => {
      const isChecked = requestedScopes.includes(scopeOption) ? " checked" : "";
      const scopeDescription =
        scopeOption === "mcp:read"
          ? "Read Azure DevOps repositories, work items, and pipelines"
          : scopeOption === "mcp:write"
            ? "Stage write actions (requires Telegram HITL approval)"
            : "Maintain offline refresh access";
      return `<label class="scope-item"><input type="checkbox" name="scope" value="${escapeHtml(scopeOption)}"${isChecked} /> <span><code>${escapeHtml(scopeOption)}</code> — ${escapeHtml(scopeDescription)}</span></label>`;
    }).join("\n        ");

    const secretInputHtml = requiresAccessSecret
      ? `<div class="field"><label for="accessSecret">Server Access Secret</label><input id="accessSecret" name="accessSecret" type="password" autocomplete="current-password" placeholder="Enter OAUTH_ACCESS_SECRET" required /></div>`
      : "";

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Authorize Access - Azure DevOps MCP</title>
  <link rel="icon" type="image/png" href="${escapeHtml(requestOrigin)}/logo.png" />
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #0f172a; color: #f8fafc; padding: 16px; }
    .card { background: #1e293b; border-radius: 16px; padding: 32px; max-width: 480px; width: 100%; box-shadow: 0 10px 25px rgba(0,0,0,0.5); }
    .header { text-align: center; margin-bottom: 24px; }
    img { width: 72px; height: 72px; border-radius: 16px; margin-bottom: 12px; }
    h1 { font-size: 20px; margin: 0 0 6px 0; color: #38bdf8; }
    .subtitle { font-size: 14px; color: #94a3b8; margin: 0; }
    .details { background: #0f172a; border-radius: 10px; padding: 14px 16px; margin-bottom: 18px; font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
    .details div { margin-bottom: 6px; }
    .details div:last-child { margin-bottom: 0; }
    .verified-domain { display: inline-block; background: #065f46; color: #a7f3d0; padding: 2px 8px; border-radius: 6px; font-weight: 600; }
    .unverified-note { color: #94a3b8; }
    .warning { font-size: 12px; color: #fbbf24; background: #451a03; border-radius: 8px; padding: 10px 12px; margin: 0 0 16px 0; }
    .scopes { margin-bottom: 18px; }
    .scopes-title { font-size: 13px; font-weight: 600; color: #cbd5e1; margin-bottom: 8px; }
    .scope-item { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; color: #e2e8f0; margin-bottom: 8px; cursor: pointer; }
    .field { margin-bottom: 18px; }
    .field label { display: block; font-size: 13px; color: #cbd5e1; margin-bottom: 6px; }
    input[type="password"] { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #334155; background: #0f172a; color: #f8fafc; font-size: 14px; }
    .actions { display: flex; gap: 12px; }
    button { flex: 1; padding: 10px 16px; border: none; border-radius: 8px; font-size: 14px; font-weight: 600; cursor: pointer; }
    .approve { background: #0284c7; color: #ffffff; }
    .deny { background: #334155; color: #e2e8f0; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <img src="${escapeHtml(requestOrigin)}/logo.png" alt="Azure DevOps MCP Logo" />
      <h1>Authorize MCP Access</h1>
      <p class="subtitle"><strong>${escapeHtml(consentDescription.clientName)}</strong> is requesting access to Azure DevOps MCP</p>
    </div>
    <div class="details">
      ${clientDomainHtml}
      <div><strong>Client ID:</strong> <code>${escapeHtml(consentDescription.clientId)}</code></div>
      <div><strong>Redirect Host:</strong> <code>${escapeHtml(consentDescription.redirectHost)}</code></div>
    </div>
    ${loopbackWarningHtml}
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="consentHandle" value="${escapeHtml(consentHandle)}" />
      <div class="scopes">
        <div class="scopes-title">Requested Permissions</div>
        ${scopeCheckboxesHtml}
      </div>
      ${secretInputHtml}
      <div class="actions">
        <button type="submit" name="decision" value="deny" class="deny" formnovalidate>Deny</button>
        <button type="submit" name="decision" value="approve" class="approve">Approve</button>
      </div>
    </form>
  </div>
</body>
</html>`;

    const responseHeaders = new Headers(transactionHeaders);
    responseHeaders.set("Content-Type", "text/html; charset=utf-8");
    responseHeaders.set("Cache-Control", CONSENT_SECURITY_HEADERS["Cache-Control"]);
    responseHeaders.set("Content-Security-Policy", CONSENT_SECURITY_HEADERS["Content-Security-Policy"]);
    responseHeaders.set("X-Frame-Options", CONSENT_SECURITY_HEADERS["X-Frame-Options"]);

    return new Response(html, {
      status: 200,
      headers: responseHeaders,
    });
  }

  /**
   * @description Renders a local HTML error page when an authorization request cannot safely redirect back to the client
   * or when consent validation fails (e.g., invalid access secret).
   * @param requestOrigin Origin URL used for branding assets.
   * @param errorMessage Human-readable validation failure description.
   * @param statusCode HTTP status code for the error response.
   * @returns HTTP Response containing the rendered error page with anti-framing and no-store headers.
   */
  private renderErrorPage(requestOrigin: string, errorMessage: string, statusCode: number): Response {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Authorization Error - Azure DevOps MCP</title>
  <link rel="icon" type="image/png" href="${escapeHtml(requestOrigin)}/logo.png" />
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #0f172a; color: #f8fafc; padding: 16px; }
    .card { background: #1e293b; border-radius: 16px; padding: 32px; max-width: 440px; width: 100%; text-align: center; box-shadow: 0 10px 25px rgba(0,0,0,0.5); }
    h1 { font-size: 20px; margin: 0 0 12px 0; color: #f87171; }
    p { font-size: 14px; color: #cbd5e1; margin: 0; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorization Request Error</h1>
    <p>${escapeHtml(errorMessage)}</p>
  </div>
</body>
</html>`;

    return new Response(html, {
      status: statusCode,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...CONSENT_SECURITY_HEADERS,
      },
    });
  }
}
