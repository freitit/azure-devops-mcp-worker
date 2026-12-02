import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthWorkerEnvironment } from "../src/domain/models/environment.model";
import type { AuthServerEntrypoint } from "../src/workers/auth-server";
import {
  type ControlledFetchController,
  createAuthWorkerEnvironment,
  createMockExecutionContext,
  DEFAULT_CLIENT_METADATA_URL,
  DEFAULT_CLIENT_REDIRECT_URL,
  DEFAULT_MCP_RESOURCE_URL,
  DEFAULT_OAUTH_ISSUER_URL,
  extractConsentHandleFromHtml,
  extractCookieNameValue,
  generateProofKeyForCodeExchangePair,
  installControlledFetchMock,
  issueOAuthTokenViaConsentFlow,
  loadAuthServerEntrypoint,
} from "./helpers/cloudflare-test-harness";

vi.mock("cloudflare:workers", async () => {
  const shimModule = await import("./helpers/cloudflare-workers-shim");
  return {
    WorkerEntrypoint: shimModule.installCloudflareWorkersRuntimeShim(),
  };
});

/**
 * @description Loaded `AuthServerEntrypoint` class bound to the Node-compatible `WorkerEntrypoint` shim.
 */
let AuthServerEntrypointClass: typeof AuthServerEntrypoint;

/**
 * @description Parameters for initiating an interactive `GET /oauth/authorize` consent request.
 */
interface StartAuthorizeRequestOptions {
  /**
   * @description Instantiated `AuthServerEntrypoint` serving `/oauth/authorize`.
   */
  authServerEntrypoint: AuthServerEntrypoint;

  /**
   * @description Client identifier (CIMD URL).
   */
  clientId?: string;

  /**
   * @description Registered redirect URI.
   */
  redirectUri?: string;

  /**
   * @description Requested OAuth scope string.
   */
  scope?: string;

  /**
   * @description OAuth CSRF state parameter.
   */
  state?: string;

  /**
   * @description PKCE `S256` challenge string.
   */
  codeChallenge: string;

  /**
   * @description Target RFC 8707 resource URL.
   */
  resourceUrl?: string;
}

/**
 * @description Executes `GET /oauth/authorize` and returns the raw HTTP response.
 * @param options Authorization request parameters.
 * @returns Promise resolving to the `/oauth/authorize` HTTP Response.
 */
async function sendAuthorizeGetRequest(options: StartAuthorizeRequestOptions): Promise<Response> {
  const authorizeUrl = new URL(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", options.clientId ?? DEFAULT_CLIENT_METADATA_URL);
  authorizeUrl.searchParams.set("redirect_uri", options.redirectUri ?? DEFAULT_CLIENT_REDIRECT_URL);
  authorizeUrl.searchParams.set("scope", options.scope ?? "mcp:read");
  authorizeUrl.searchParams.set("state", options.state ?? "state-123");
  authorizeUrl.searchParams.set("code_challenge", options.codeChallenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("resource", options.resourceUrl ?? DEFAULT_MCP_RESOURCE_URL);

  return options.authServerEntrypoint.fetch(new Request(authorizeUrl.toString(), { method: "GET" }));
}

describe("OAuth 2.1 Authorization Server (RFC 8414, CIMD, Consent UI, PKCE S256 & validateToken)", () => {
  let fetchController: ControlledFetchController;
  let authWorkerEnvironment: AuthWorkerEnvironment;
  let authServerEntrypoint: AuthServerEntrypoint;

  beforeAll(async () => {
    AuthServerEntrypointClass = await loadAuthServerEntrypoint();
  });

  beforeEach(() => {
    fetchController = installControlledFetchMock((requestUrl) => {
      if (requestUrl === "https://xss.example.com/oauth/client.json") {
        return new Response(
          JSON.stringify({
            client_id: "https://xss.example.com/oauth/client.json",
            client_name: '<script>alert("xss")</script>',
            redirect_uris: [DEFAULT_CLIENT_REDIRECT_URL],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      if (requestUrl === "https://remote-app.example.com/oauth/client.json") {
        return new Response(
          JSON.stringify({
            client_id: "https://remote-app.example.com/oauth/client.json",
            client_name: "Remote HTTPS Client",
            redirect_uris: ["https://remote-app.example.com/callback"],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      if (requestUrl === "https://missing.example.com/oauth/client.json") {
        return new Response("Not Found", { status: 404 });
      }

      return undefined;
    });

    authWorkerEnvironment = createAuthWorkerEnvironment();
    authServerEntrypoint = new AuthServerEntrypointClass(createMockExecutionContext().executionContext, authWorkerEnvironment);
  });

  afterEach(() => {
    fetchController.restore();
  });

  describe("RFC 8414 Discovery & Disabled RFC 7591 Registration", () => {
    it("publishes RFC 8414 metadata with CIMD enabled, S256 PKCE, RFC 9207 iss, and NO registration_endpoint", async () => {
      const response = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/oauth-authorization-server`));
      expect(response.status).toBe(200);

      const metadata = (await response.json()) as Record<string, unknown>;
      expect(metadata.issuer).toBe(DEFAULT_OAUTH_ISSUER_URL);
      expect(metadata.authorization_endpoint).toBe(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`);
      expect(metadata.token_endpoint).toBe(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`);
      expect(metadata.revocation_endpoint).toBe(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`);
      expect(metadata.client_id_metadata_document_supported).toBe(true);
      expect(metadata.authorization_response_iss_parameter_supported).toBe(true);
      expect(metadata.scopes_supported).toEqual(["mcp:read", "mcp:write", "offline_access"]);
      expect(metadata.code_challenge_methods_supported).toContain("S256");
      expect(metadata.registration_endpoint).toBeUndefined();
    });

    it("returns 404 Not Found on POST /oauth/register and GET /oauth/register (DCR disabled)", async () => {
      const postRegisterResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            client_name: "Legacy DCR Client",
            redirect_uris: [DEFAULT_CLIENT_REDIRECT_URL],
          }),
        }),
      );
      expect(postRegisterResponse.status).toBe(404);

      const getRegisterResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/register`, { method: "GET" }));
      expect(getRegisterResponse.status).toBe(404);
    });

    it("serves health check and branding logo endpoints on the Auth Server Worker", async () => {
      const healthResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/healthz`));
      expect(healthResponse.status).toBe(200);
      expect(await healthResponse.text()).toBe("ok");

      const pngResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/logo.png`));
      expect(pngResponse.status).toBe(200);
      expect(pngResponse.headers.get("content-type")).toBe("image/png");

      const jpegResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/logo.jpg`));
      expect(jpegResponse.status).toBe(200);
      expect(jpegResponse.headers.get("content-type")).toBe("image/jpeg");

      const faviconResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/favicon.ico`));
      expect(faviconResponse.status).toBe(200);
      expect(faviconResponse.headers.get("content-type")).toBe("image/png");

      const iconPngResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/icon.png`));
      expect(iconPngResponse.status).toBe(200);
      expect(iconPngResponse.headers.get("content-type")).toBe("image/png");

      const iconJpgResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/icon.jpg`));
      expect(iconJpgResponse.status).toBe(200);
      expect(iconJpgResponse.headers.get("content-type")).toBe("image/jpeg");

      const iconJpegResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/icon.jpeg`));
      expect(iconJpegResponse.status).toBe(200);
      expect(iconJpegResponse.headers.get("content-type")).toBe("image/jpeg");

      const unknownResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/unknown-auth-route`));
      expect(unknownResponse.status).toBe(404);
    });
  });

  describe("OAuthAuthorizeController Consent Lifecycle & Hardening", () => {
    it("beginConsent sets __Host- cookie, anti-framing headers, verified domain badge, loopback warning, and omits accessSecret when unset", async () => {
      const { codeChallenge } = await generateProofKeyForCodeExchangePair();
      const response = await sendAuthorizeGetRequest({
        authServerEntrypoint,
        codeChallenge,
        scope: "mcp:read mcp:write",
      });

      expect(response.status).toBe(200);
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
      expect(response.headers.get("cache-control")).toBe("no-store");

      const setCookie = response.headers.get("set-cookie") ?? "";
      expect(setCookie.startsWith("__Host-")).toBe(true);
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("Secure");
      expect(setCookie).toContain("SameSite=Lax");

      const htmlBody = await response.text();
      expect(htmlBody).toContain("Verified Client Domain:");
      expect(htmlBody).toContain("app.example.com");
      expect(htmlBody).toContain("127.0.0.1");
      expect(htmlBody).toContain("Warning: Redirect target is a local loopback address");
      expect(htmlBody).not.toContain('name="accessSecret"');
      expect(extractConsentHandleFromHtml(htmlBody).length).toBeGreaterThan(0);
    });

    it("does not render loopback redirect warning when redirect_uri is non-loopback HTTPS", async () => {
      const { codeChallenge } = await generateProofKeyForCodeExchangePair();
      const response = await sendAuthorizeGetRequest({
        authServerEntrypoint,
        clientId: "https://remote-app.example.com/oauth/client.json",
        redirectUri: "https://remote-app.example.com/callback",
        codeChallenge,
        scope: "mcp:read",
      });

      expect(response.status).toBe(200);
      const htmlBody = await response.text();
      expect(htmlBody).toContain("Verified Client Domain:");
      expect(htmlBody).toContain("remote-app.example.com");
      expect(htmlBody).toContain("Redirect Host:");
      expect(htmlBody).not.toContain("Warning: Redirect target is a local loopback address");
    });

    it("HTML-escapes malicious XSS payloads in CIMD client_name and metadata", async () => {
      const { codeChallenge } = await generateProofKeyForCodeExchangePair();
      const response = await sendAuthorizeGetRequest({
        authServerEntrypoint,
        clientId: "https://xss.example.com/oauth/client.json",
        codeChallenge,
      });

      expect(response.status).toBe(200);
      const htmlBody = await response.text();
      expect(htmlBody).not.toContain('<script>alert("xss")</script>');
      expect(htmlBody).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    });

    it("renders accessSecret field when OAUTH_ACCESS_SECRET is set, rejects wrong secret with 403 WITHOUT consuming KV handle, and succeeds on retry", async () => {
      const secretEnvironment = createAuthWorkerEnvironment({
        OAUTH_ACCESS_SECRET: "super-secret-passphrase",
      });
      const secretAuthEntrypoint = new AuthServerEntrypointClass(createMockExecutionContext().executionContext, secretEnvironment);
      const { codeChallenge, codeVerifier } = await generateProofKeyForCodeExchangePair();

      const getResponse = await sendAuthorizeGetRequest({
        authServerEntrypoint: secretAuthEntrypoint,
        codeChallenge,
        scope: "mcp:read mcp:write",
        state: "retry-state",
      });
      expect(getResponse.status).toBe(200);
      const consentCookie = extractCookieNameValue(getResponse.headers.get("set-cookie"));
      const htmlBody = await getResponse.text();
      expect(htmlBody).toContain('name="accessSecret"');
      const consentHandle = extractConsentHandleFromHtml(htmlBody);

      // 1. Submit wrong accessSecret -> 403 with anti-framing headers, handle remains unconsumed in KV
      const wrongSecretForm = new URLSearchParams();
      wrongSecretForm.set("consentHandle", consentHandle);
      wrongSecretForm.set("decision", "approve");
      wrongSecretForm.append("scope", "mcp:read");
      wrongSecretForm.set("accessSecret", "wrong-passphrase");

      const wrongSecretResponse = await secretAuthEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": consentCookie,
          },
          body: wrongSecretForm.toString(),
        }),
      );
      expect(wrongSecretResponse.status).toBe(403);
      expect(wrongSecretResponse.headers.get("x-frame-options")).toBe("DENY");
      expect(wrongSecretResponse.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
      expect(wrongSecretResponse.headers.get("cache-control")).toBe("no-store");

      // 2. Retry with the SAME consentHandle & cookie and the CORRECT secret -> 302 success
      const correctSecretForm = new URLSearchParams();
      correctSecretForm.set("consentHandle", consentHandle);
      correctSecretForm.set("decision", "approve");
      correctSecretForm.append("scope", "mcp:read");
      correctSecretForm.append("scope", "mcp:write");
      correctSecretForm.set("accessSecret", "super-secret-passphrase");

      const approveResponse = await secretAuthEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": consentCookie,
          },
          body: correctSecretForm.toString(),
        }),
      );
      expect(approveResponse.status).toBe(302);
      expect(approveResponse.headers.get("x-frame-options")).toBe("DENY");
      expect(approveResponse.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
      expect(approveResponse.headers.get("cache-control")).toBe("no-store");

      const redirectLocation = new URL(approveResponse.headers.get("location") ?? "");
      expect(redirectLocation.searchParams.get("state")).toBe("retry-state");
      expect(redirectLocation.searchParams.get("iss")).toBe(DEFAULT_OAUTH_ISSUER_URL);
      const authorizationCode = redirectLocation.searchParams.get("code") ?? "";
      expect(authorizationCode.length).toBeGreaterThan(0);

      // 3. Exchange authorization code with PKCE verifier -> validateToken verifies userId === "authorized-operator"
      const tokenForm = new URLSearchParams();
      tokenForm.set("grant_type", "authorization_code");
      tokenForm.set("code", authorizationCode);
      tokenForm.set("redirect_uri", DEFAULT_CLIENT_REDIRECT_URL);
      tokenForm.set("client_id", DEFAULT_CLIENT_METADATA_URL);
      tokenForm.set("code_verifier", codeVerifier);
      tokenForm.set("resource", DEFAULT_MCP_RESOURCE_URL);

      const tokenResponse = await secretAuthEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: tokenForm.toString(),
        }),
      );
      expect(tokenResponse.status).toBe(200);
      const tokenPayload = (await tokenResponse.json()) as { access_token: string };
      const validated = await secretAuthEntrypoint.validateToken(DEFAULT_MCP_RESOURCE_URL, tokenPayload.access_token);
      expect(validated?.userId).toBe("authorized-operator");
      expect(validated?.userId).not.toContain(":");
    });

    it("denyConsent redirects with error=access_denied, state, iss, and clears the binding cookie", async () => {
      const { codeChallenge } = await generateProofKeyForCodeExchangePair();
      const getResponse = await sendAuthorizeGetRequest({
        authServerEntrypoint,
        codeChallenge,
        state: "deny-state-xyz",
      });
      const consentCookie = extractCookieNameValue(getResponse.headers.get("set-cookie"));
      const consentHandle = extractConsentHandleFromHtml(await getResponse.text());

      const denyForm = new URLSearchParams();
      denyForm.set("consentHandle", consentHandle);
      denyForm.set("decision", "deny");

      const denyResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": consentCookie,
          },
          body: denyForm.toString(),
        }),
      );

      expect(denyResponse.status).toBe(302);
      expect(denyResponse.headers.get("x-frame-options")).toBe("DENY");
      expect(denyResponse.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
      expect(denyResponse.headers.get("cache-control")).toBe("no-store");
      const locationUrl = new URL(denyResponse.headers.get("location") ?? "");
      expect(locationUrl.origin + locationUrl.pathname).toBe(DEFAULT_CLIENT_REDIRECT_URL);
      expect(locationUrl.searchParams.get("error")).toBe("access_denied");
      expect(locationUrl.searchParams.get("state")).toBe("deny-state-xyz");
      expect(locationUrl.searchParams.get("iss")).toBe(DEFAULT_OAUTH_ISSUER_URL);
      expect(denyResponse.headers.get("set-cookie")).toContain("Max-Age=0");
    });

    it("rejects missing scopes, missing __Host- cookie, replayed consentHandle, unparseable CIMD, and unsupported HTTP methods", async () => {
      const { codeChallenge } = await generateProofKeyForCodeExchangePair();
      const getResponse = await sendAuthorizeGetRequest({
        authServerEntrypoint,
        codeChallenge,
      });
      const consentCookie = extractCookieNameValue(getResponse.headers.get("set-cookie"));
      const consentHandle = extractConsentHandleFromHtml(await getResponse.text());

      // Missing scope selection -> 400
      const noScopeForm = new URLSearchParams();
      noScopeForm.set("consentHandle", consentHandle);
      noScopeForm.set("decision", "approve");
      const noScopeResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": consentCookie,
          },
          body: noScopeForm.toString(),
        }),
      );
      expect(noScopeResponse.status).toBe(400);

      // Missing __Host- cookie -> 400 (CSRF protection)
      const missingCookieForm = new URLSearchParams();
      missingCookieForm.set("consentHandle", consentHandle);
      missingCookieForm.set("decision", "approve");
      missingCookieForm.append("scope", "mcp:read");
      const missingCookieResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: missingCookieForm.toString(),
        }),
      );
      expect(missingCookieResponse.status).toBe(400);

      // Missing consentHandle -> 400
      const missingHandleForm = new URLSearchParams();
      missingHandleForm.set("decision", "approve");
      const missingHandleResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": consentCookie,
          },
          body: missingHandleForm.toString(),
        }),
      );
      expect(missingHandleResponse.status).toBe(400);

      // Valid approval consumes handle; replaying the same handle fails with 400
      const validForm = new URLSearchParams();
      validForm.set("consentHandle", consentHandle);
      validForm.set("decision", "approve");
      validForm.append("scope", "mcp:read");
      const firstApproveResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": consentCookie,
          },
          body: validForm.toString(),
        }),
      );
      expect(firstApproveResponse.status).toBe(302);

      const replayResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": consentCookie,
          },
          body: validForm.toString(),
        }),
      );
      expect(replayResponse.status).toBe(400);

      // Unresolvable CIMD metadata document returns 400 HTML error page with anti-framing headers
      const invalidMetadataDocumentResponse = await sendAuthorizeGetRequest({
        authServerEntrypoint,
        clientId: "https://missing.example.com/oauth/client.json",
        codeChallenge,
      });
      expect(invalidMetadataDocumentResponse.status).toBe(400);
      expect(invalidMetadataDocumentResponse.headers.get("x-frame-options")).toBe("DENY");
      expect(invalidMetadataDocumentResponse.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");

      // PUT /oauth/authorize returns 405 with Allow: GET, POST and security headers
      const putResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, { method: "PUT" }));
      expect(putResponse.status).toBe(405);
      expect(putResponse.headers.get("allow")).toBe("GET, POST");
      expect(putResponse.headers.get("x-frame-options")).toBe("DENY");
    });

    it("attaches anti-framing headers on AuthorizationError redirects, rejects malformed/invalid POST submissions, and supports scope narrowing", async () => {
      const { codeChallenge, codeVerifier } = await generateProofKeyForCodeExchangePair();

      // 1. AuthorizationError with redirectTo (e.g., unsupported response_type=token) -> 302 with anti-framing headers
      const errorRedirectUrl = new URL(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`);
      errorRedirectUrl.searchParams.set("response_type", "token");
      errorRedirectUrl.searchParams.set("client_id", DEFAULT_CLIENT_METADATA_URL);
      errorRedirectUrl.searchParams.set("redirect_uri", DEFAULT_CLIENT_REDIRECT_URL);
      errorRedirectUrl.searchParams.set("scope", "mcp:read");
      errorRedirectUrl.searchParams.set("state", "err-redirect-state");
      errorRedirectUrl.searchParams.set("code_challenge", codeChallenge);
      errorRedirectUrl.searchParams.set("code_challenge_method", "S256");

      const errorRedirectResponse = await authServerEntrypoint.fetch(new Request(errorRedirectUrl.toString(), { method: "GET" }));
      expect(errorRedirectResponse.status).toBe(302);
      expect(errorRedirectResponse.headers.get("x-frame-options")).toBe("DENY");
      expect(errorRedirectResponse.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
      expect(errorRedirectResponse.headers.get("cache-control")).toBe("no-store");
      const errorLocation = new URL(errorRedirectResponse.headers.get("location") ?? "");
      expect(errorLocation.searchParams.get("error")).toBe("unsupported_response_type");
      expect(errorLocation.searchParams.get("state")).toBe("err-redirect-state");

      // 2. Non-form JSON POST body -> 400 Malformed form submission
      const malformedFormResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision: "approve" }),
        }),
      );
      expect(malformedFormResponse.status).toBe(400);
      expect(await malformedFormResponse.text()).toContain("Malformed form submission.");

      // 3. Invalid decision ("maybe") -> 400 Invalid consent decision
      const getResponse = await sendAuthorizeGetRequest({
        authServerEntrypoint,
        codeChallenge,
        scope: "mcp:read mcp:write",
        state: "narrow-scope-state",
      });
      const consentCookie = extractCookieNameValue(getResponse.headers.get("set-cookie"));
      const consentHandle = extractConsentHandleFromHtml(await getResponse.text());

      const invalidDecisionForm = new URLSearchParams();
      invalidDecisionForm.set("consentHandle", consentHandle);
      invalidDecisionForm.set("decision", "maybe");
      const invalidDecisionResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": consentCookie,
          },
          body: invalidDecisionForm.toString(),
        }),
      );
      expect(invalidDecisionResponse.status).toBe(400);
      expect(await invalidDecisionResponse.text()).toContain("Invalid consent decision.");

      // 4. Unsupported scope ("admin:all") -> 400 (note: check with fresh handle so handle remains usable or verify error)
      const secondGetResponse = await sendAuthorizeGetRequest({
        authServerEntrypoint,
        codeChallenge,
        scope: "mcp:read mcp:write",
        state: "invalid-scope-state",
      });
      const secondConsentCookie = extractCookieNameValue(secondGetResponse.headers.get("set-cookie"));
      const secondConsentHandle = extractConsentHandleFromHtml(await secondGetResponse.text());

      const invalidScopeForm = new URLSearchParams();
      invalidScopeForm.set("consentHandle", secondConsentHandle);
      invalidScopeForm.set("decision", "approve");
      invalidScopeForm.append("scope", "admin:all");
      const invalidScopeResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": secondConsentCookie,
          },
          body: invalidScopeForm.toString(),
        }),
      );
      expect(invalidScopeResponse.status).toBe(400);

      // 5. Scope narrowing: user requested mcp:read + mcp:write, approves only mcp:read
      const narrowedForm = new URLSearchParams();
      narrowedForm.set("consentHandle", consentHandle);
      narrowedForm.set("decision", "approve");
      narrowedForm.append("scope", "mcp:read");
      const narrowedApproveResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": consentCookie,
          },
          body: narrowedForm.toString(),
        }),
      );
      expect(narrowedApproveResponse.status).toBe(302);
      const authorizationCode = new URL(narrowedApproveResponse.headers.get("location") ?? "").searchParams.get("code") ?? "";

      const tokenForm = new URLSearchParams();
      tokenForm.set("grant_type", "authorization_code");
      tokenForm.set("code", authorizationCode);
      tokenForm.set("redirect_uri", DEFAULT_CLIENT_REDIRECT_URL);
      tokenForm.set("client_id", DEFAULT_CLIENT_METADATA_URL);
      tokenForm.set("code_verifier", codeVerifier);
      tokenForm.set("resource", DEFAULT_MCP_RESOURCE_URL);
      const tokenResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: tokenForm.toString(),
        }),
      );
      expect(tokenResponse.status).toBe(200);
      const tokenPayload = (await tokenResponse.json()) as { access_token: string; scope?: string };
      const validated = await authServerEntrypoint.validateToken(DEFAULT_MCP_RESOURCE_URL, tokenPayload.access_token);
      expect(validated?.scope).toEqual(["mcp:read"]);
    });
  });

  describe("PKCE S256 Token Exchange, Refresh Token & AuthServerEntrypoint.validateToken", () => {
    it("rejects wrong PKCE code_verifier, mismatched redirect_uri, and authorization code replay", async () => {
      const { codeVerifier, codeChallenge } = await generateProofKeyForCodeExchangePair();
      const getResponse = await sendAuthorizeGetRequest({
        authServerEntrypoint,
        codeChallenge,
      });
      const consentCookie = extractCookieNameValue(getResponse.headers.get("set-cookie"));
      const consentHandle = extractConsentHandleFromHtml(await getResponse.text());

      const approveForm = new URLSearchParams();
      approveForm.set("consentHandle", consentHandle);
      approveForm.set("decision", "approve");
      approveForm.append("scope", "mcp:read");
      const approveResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": consentCookie,
          },
          body: approveForm.toString(),
        }),
      );
      const authorizationCode = new URL(approveResponse.headers.get("location") ?? "").searchParams.get("code") ?? "";

      // Wrong code_verifier -> 400
      const wrongVerifierForm = new URLSearchParams();
      wrongVerifierForm.set("grant_type", "authorization_code");
      wrongVerifierForm.set("code", authorizationCode);
      wrongVerifierForm.set("redirect_uri", DEFAULT_CLIENT_REDIRECT_URL);
      wrongVerifierForm.set("client_id", DEFAULT_CLIENT_METADATA_URL);
      wrongVerifierForm.set("code_verifier", "completely-wrong-code-verifier-of-sufficient-length-123456");
      wrongVerifierForm.set("resource", DEFAULT_MCP_RESOURCE_URL);
      const wrongVerifierResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: wrongVerifierForm.toString(),
        }),
      );
      expect(wrongVerifierResponse.status).toBe(400);

      // Mismatched redirect_uri -> 400
      const wrongRedirectForm = new URLSearchParams();
      wrongRedirectForm.set("grant_type", "authorization_code");
      wrongRedirectForm.set("code", authorizationCode);
      wrongRedirectForm.set("redirect_uri", "http://127.0.0.1:41999/other-callback");
      wrongRedirectForm.set("client_id", DEFAULT_CLIENT_METADATA_URL);
      wrongRedirectForm.set("code_verifier", codeVerifier);
      wrongRedirectForm.set("resource", DEFAULT_MCP_RESOURCE_URL);
      const wrongRedirectResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: wrongRedirectForm.toString(),
        }),
      );
      expect(wrongRedirectResponse.status).toBe(400);

      // Valid exchange succeeds
      const validForm = new URLSearchParams();
      validForm.set("grant_type", "authorization_code");
      validForm.set("code", authorizationCode);
      validForm.set("redirect_uri", DEFAULT_CLIENT_REDIRECT_URL);
      validForm.set("client_id", DEFAULT_CLIENT_METADATA_URL);
      validForm.set("code_verifier", codeVerifier);
      validForm.set("resource", DEFAULT_MCP_RESOURCE_URL);
      const validTokenResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: validForm.toString(),
        }),
      );
      expect(validTokenResponse.status).toBe(200);

      // Reusing authorization code fails -> 400
      const replayTokenResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: validForm.toString(),
        }),
      );
      expect(replayTokenResponse.status).toBe(400);
    });

    it("supports refresh_token grant and validateToken RPC (valid, invalid, revoked, and unregistered resource)", async () => {
      const issued = await issueOAuthTokenViaConsentFlow({
        authServerEntrypoint,
        scopes: ["mcp:read", "offline_access"],
      });
      expect(issued.refreshToken).toBeDefined();

      // Validate initial access token via Service Binding RPC method
      const initialValidation = await authServerEntrypoint.validateToken(DEFAULT_MCP_RESOURCE_URL, issued.accessToken);
      expect(initialValidation).not.toBeNull();
      expect(initialValidation?.userId).toBe("authorized-operator");
      expect(initialValidation?.scope).toContain("mcp:read");
      expect(initialValidation?.props).toEqual({
        userId: "authorized-operator",
        clientId: DEFAULT_CLIENT_METADATA_URL,
        clientName: "Test MCP Client",
      });

      // Exchange refresh_token for a new access_token
      const refreshForm = new URLSearchParams();
      refreshForm.set("grant_type", "refresh_token");
      refreshForm.set("refresh_token", issued.refreshToken ?? "");
      refreshForm.set("client_id", DEFAULT_CLIENT_METADATA_URL);
      refreshForm.set("resource", DEFAULT_MCP_RESOURCE_URL);
      const refreshResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: refreshForm.toString(),
        }),
      );
      expect(refreshResponse.status).toBe(200);
      const refreshedPayload = (await refreshResponse.json()) as { access_token: string };
      expect(refreshedPayload.access_token).not.toBe(issued.accessToken);

      const refreshedValidation = await authServerEntrypoint.validateToken(DEFAULT_MCP_RESOURCE_URL, refreshedPayload.access_token);
      expect(refreshedValidation?.userId).toBe("authorized-operator");

      // Revoke the refreshed access token via RFC 7009 revocation endpoint (`metadata.revocation_endpoint`) and verify validateToken returns null
      const revocationForm = new URLSearchParams();
      revocationForm.set("token", refreshedPayload.access_token);
      revocationForm.set("token_type_hint", "access_token");
      revocationForm.set("client_id", DEFAULT_CLIENT_METADATA_URL);

      const revocationResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: revocationForm.toString(),
        }),
      );
      expect(revocationResponse.status).toBe(200);
      expect(await authServerEntrypoint.validateToken(DEFAULT_MCP_RESOURCE_URL, refreshedPayload.access_token)).toBeNull();

      // Invalid token returns null
      expect(await authServerEntrypoint.validateToken(DEFAULT_MCP_RESOURCE_URL, "non-existent-token")).toBeNull();

      // Unregistered resource throws TypeError
      await expect(authServerEntrypoint.validateToken("https://unknown-resource.example/mcp", refreshedPayload.access_token)).rejects.toThrow(TypeError);
    });
  });

  describe("OpenID Connect Discovery 1.0 (/.well-known/openid-configuration & /.well-known/jwks.json)", () => {
    it("publishes compliant OpenID Connect Discovery 1.0 metadata with OIDC REQUIRED fields, PKCE S256, CIMD enabled, and NO registration_endpoint", async () => {
      const response = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/openid-configuration`, {
          headers: { Origin: "https://client.example.com" },
        }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(response.headers.get("access-control-allow-origin")).toBe("https://client.example.com");
      expect(response.headers.get("vary")).toContain("Origin");

      const metadata = (await response.json()) as Record<string, unknown>;
      expect(metadata.issuer).toBe(DEFAULT_OAUTH_ISSUER_URL);
      expect(metadata.authorization_endpoint).toBe(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/authorize`);
      expect(metadata.token_endpoint).toBe(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`);
      expect(metadata.revocation_endpoint).toBe(`${DEFAULT_OAUTH_ISSUER_URL}/oauth/token`);
      expect(metadata.jwks_uri).toBe(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/jwks.json`);
      expect(metadata.response_types_supported).toEqual(["code"]);
      expect(metadata.subject_types_supported).toEqual(["public"]);
      expect(metadata.id_token_signing_alg_values_supported).toEqual(["RS256"]);
      expect(metadata.code_challenge_methods_supported).toContain("S256");
      expect(metadata.scopes_supported).toEqual(["mcp:read", "mcp:write", "offline_access"]);
      expect(metadata.client_id_metadata_document_supported).toBe(true);
      expect(metadata.authorization_response_iss_parameter_supported).toBe(true);
      expect(metadata.registration_endpoint).toBeUndefined();
    });

    it("supports HEAD, OPTIONS, and 405 Method Not Allowed on OIDC Discovery and serves /.well-known/jwks.json", async () => {
      const headDiscoveryResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/openid-configuration`, { method: "HEAD" }));
      expect(headDiscoveryResponse.status).toBe(200);
      expect(await headDiscoveryResponse.text()).toBe("");

      const optionsDiscoveryResponse = await authServerEntrypoint.fetch(
        new Request(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/openid-configuration`, {
          method: "OPTIONS",
          headers: { Origin: "https://client.example.com" },
        }),
      );
      expect(optionsDiscoveryResponse.status).toBe(204);
      expect(optionsDiscoveryResponse.headers.get("access-control-allow-origin")).toBe("https://client.example.com");

      const postDiscoveryResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/openid-configuration`, { method: "POST" }));
      expect(postDiscoveryResponse.status).toBe(405);
      expect(postDiscoveryResponse.headers.get("allow")).toBe("GET, HEAD, OPTIONS");

      const jwksGetResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/jwks.json`));
      expect(jwksGetResponse.status).toBe(200);
      expect(await jwksGetResponse.json()).toEqual({ keys: [] });

      const jwksHeadResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/jwks.json`, { method: "HEAD" }));
      expect(jwksHeadResponse.status).toBe(200);
      expect(await jwksHeadResponse.text()).toBe("");

      const jwksPostResponse = await authServerEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/jwks.json`, { method: "POST" }));
      expect(jwksPostResponse.status).toBe(405);
    });

    it("supports both path-insertion and path-appending OIDC Discovery 1.0 URLs for path-based issuers and rejects mismatched paths with 404", async () => {
      const tenantIssuerUrl = `${DEFAULT_OAUTH_ISSUER_URL}/tenant1`;
      const tenantEnvironment = createAuthWorkerEnvironment({
        OAUTH_ISSUER: tenantIssuerUrl,
      });
      const tenantAuthEntrypoint = new AuthServerEntrypointClass(createMockExecutionContext().executionContext, tenantEnvironment);

      const pathInsertionResponse = await tenantAuthEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/openid-configuration/tenant1`));
      expect(pathInsertionResponse.status).toBe(200);
      const pathInsertionMetadata = (await pathInsertionResponse.json()) as Record<string, unknown>;
      expect(pathInsertionMetadata.issuer).toBe(tenantIssuerUrl);
      expect(pathInsertionMetadata.jwks_uri).toBe(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/jwks.json`);

      const pathAppendingResponse = await tenantAuthEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/tenant1/.well-known/openid-configuration`));
      expect(pathAppendingResponse.status).toBe(200);
      const pathAppendingMetadata = (await pathAppendingResponse.json()) as Record<string, unknown>;
      expect(pathAppendingMetadata.issuer).toBe(tenantIssuerUrl);

      const wrongRootDiscoveryResponse = await tenantAuthEntrypoint.fetch(new Request(`${DEFAULT_OAUTH_ISSUER_URL}/.well-known/openid-configuration`));
      expect(wrongRootDiscoveryResponse.status).toBe(404);
    });
  });
});
