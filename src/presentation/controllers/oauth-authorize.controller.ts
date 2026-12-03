import { AuthorizationError, CimdFetchError, type AuthRequest, type ConsentDescription, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { AuthenticatedUserProps, AuthWorkerEnvironment } from "../../domain/models/environment.model";
import { escapeHtml } from "../../domain/services/html.util";
import { UI_TEMPLATE_TOKENS } from "../constants/ui-template.constants";
import {
  OAUTH_ACCESS_SECRET_FRAGMENT,
  OAUTH_AUTHORIZE_STATIC_HTML_TEMPLATE,
  OAUTH_LOOPBACK_WARNING_FRAGMENT,
  OAUTH_SCOPE_CHECKED_FRAGMENT,
  OAUTH_SCOPE_UNCHECKED_FRAGMENT,
  OAUTH_UNVERIFIED_DOMAIN_FRAGMENT,
  OAUTH_VERIFIED_DOMAIN_FRAGMENT,
} from "../ui/generated/oauth-authorize-static.generated";
import { OAUTH_ERROR_STATIC_HTML_TEMPLATE } from "../ui/generated/oauth-error-static.generated";
import { applyTemplateReplacements } from "../ui/template-renderer.util";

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
   * @description Renders the pre-rendered Vue 3 + DaisyUI HTML OAuth 2.1 consent page with XSS-escaped client metadata,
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
    const clientDomainSection = consentDescription.clientDomain
      ? applyTemplateReplacements(OAUTH_VERIFIED_DOMAIN_FRAGMENT, {
          [UI_TEMPLATE_TOKENS.CLIENT_DOMAIN]: escapeHtml(consentDescription.clientDomain),
        })
      : OAUTH_UNVERIFIED_DOMAIN_FRAGMENT;

    const loopbackWarningSection = consentDescription.redirectIsLoopback
      ? applyTemplateReplacements(OAUTH_LOOPBACK_WARNING_FRAGMENT, {
          [UI_TEMPLATE_TOKENS.REDIRECT_HOST]: escapeHtml(consentDescription.redirectHost),
        })
      : "";

    const scopeItemsSection = SUPPORTED_CONSENT_SCOPES.map((scopeOption) => {
      const isChecked = requestedScopes.includes(scopeOption);
      const scopeDescription =
        scopeOption === "mcp:read"
          ? "Read Azure DevOps repositories, work items, and pipelines"
          : scopeOption === "mcp:write"
            ? "Stage write actions (requires Telegram HITL approval)"
            : "Maintain offline refresh access";
      const scopeFragment = isChecked ? OAUTH_SCOPE_CHECKED_FRAGMENT : OAUTH_SCOPE_UNCHECKED_FRAGMENT;
      return applyTemplateReplacements(scopeFragment, {
        [UI_TEMPLATE_TOKENS.SCOPE_VALUE]: escapeHtml(scopeOption),
        [UI_TEMPLATE_TOKENS.SCOPE_DESCRIPTION]: escapeHtml(scopeDescription),
      });
    }).join("\n");

    const accessSecretSection = requiresAccessSecret ? OAUTH_ACCESS_SECRET_FRAGMENT : "";

    const html = applyTemplateReplacements(OAUTH_AUTHORIZE_STATIC_HTML_TEMPLATE, {
      [UI_TEMPLATE_TOKENS.REQUEST_ORIGIN]: escapeHtml(requestOrigin),
      [UI_TEMPLATE_TOKENS.CLIENT_NAME]: escapeHtml(consentDescription.clientName),
      [UI_TEMPLATE_TOKENS.CLIENT_ID]: escapeHtml(consentDescription.clientId),
      [UI_TEMPLATE_TOKENS.REDIRECT_HOST]: escapeHtml(consentDescription.redirectHost),
      [UI_TEMPLATE_TOKENS.CONSENT_HANDLE]: escapeHtml(consentHandle),
      [UI_TEMPLATE_TOKENS.CLIENT_DOMAIN_SECTION]: clientDomainSection,
      [UI_TEMPLATE_TOKENS.LOOPBACK_WARNING_SECTION]: loopbackWarningSection,
      [UI_TEMPLATE_TOKENS.SCOPE_ITEMS_SECTION]: scopeItemsSection,
      [UI_TEMPLATE_TOKENS.ACCESS_SECRET_SECTION]: accessSecretSection,
    });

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
   * @description Renders a pre-rendered Vue 3 + DaisyUI HTML error page when an authorization request cannot safely redirect
   * back to the client or when consent validation fails (e.g., invalid access secret).
   * @param requestOrigin Origin URL used for branding assets.
   * @param errorMessage Human-readable validation failure description.
   * @param statusCode HTTP status code for the error response.
   * @returns HTTP Response containing the rendered error page with anti-framing and no-store headers.
   */
  private renderErrorPage(requestOrigin: string, errorMessage: string, statusCode: number): Response {
    const html = applyTemplateReplacements(OAUTH_ERROR_STATIC_HTML_TEMPLATE, {
      [UI_TEMPLATE_TOKENS.REQUEST_ORIGIN]: escapeHtml(requestOrigin),
      [UI_TEMPLATE_TOKENS.ERROR_MESSAGE]: escapeHtml(errorMessage),
    });

    return new Response(html, {
      status: statusCode,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...CONSENT_SECURITY_HEADERS,
      },
    });
  }
}
