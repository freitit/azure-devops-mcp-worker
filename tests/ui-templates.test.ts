import type { AuthorizationError, ConsentDescription, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { SkillManagementService } from "../src/application/services/skill-management.service";
import type { ToolDispatcherService } from "../src/application/services/tool-dispatcher.service";
import type { ToolRegistryService } from "../src/application/services/tool-registry.service";
import type { ICloudflareAccessVerifier } from "../src/domain/contracts/cloudflare-access-verifier.contract";
import type { AuthWorkerEnvironment, McpWorkerEnvironment } from "../src/domain/models/environment.model";
import { UI_FONT_CACHE_CONTROL_HEADER, UI_FONT_FILENAMES, UI_FONT_MIME_TYPE, UI_FONT_ROUTE_PREFIX } from "../src/presentation/constants/font-assets.constants";
import { UI_THEME_NAMES, UI_THEME_STORAGE_KEY } from "../src/presentation/constants/ui-template.constants";
import { HealthController } from "../src/presentation/controllers/health.controller";
import type { McpProtocolController } from "../src/presentation/controllers/mcp-protocol.controller";
import type { OAuthAuthorizeController } from "../src/presentation/controllers/oauth-authorize.controller";
import { SkillAdminController } from "../src/presentation/controllers/skill-admin.controller";
import type { TelegramWebhookController } from "../src/presentation/controllers/telegram-webhook.controller";
import { Router } from "../src/presentation/router";
import { applyTemplateReplacements, replaceTemplateToken, serializeSafeInlineJson } from "../src/presentation/ui/template-renderer.util";
import { createAuthWorkerEnvironment, createMockExecutionContext, loadAuthServerEntrypoint } from "./helpers/cloudflare-test-harness";
import { installCloudflareWorkersRuntimeShim } from "./helpers/cloudflare-workers-shim";

vi.mock("cloudflare:workers", async () => {
  const shimModule = await import("./helpers/cloudflare-workers-shim");
  return {
    WorkerEntrypoint: shimModule.installCloudflareWorkersRuntimeShim(),
  };
});

/**
 * @description Dynamically loaded `AuthorizationError` constructor bound after the `cloudflare:workers` shim is active.
 */
let AuthorizationErrorClass: typeof AuthorizationError;

/**
 * @description Dynamically loaded `OAuthAuthorizeController` class bound after the `cloudflare:workers` shim is active.
 */
let OAuthAuthorizeControllerClass: typeof OAuthAuthorizeController;

/**
 * @description Matches any unresolved sentinel placeholder token left behind in rendered HTML output.
 */
const UNRESOLVED_TOKEN_PATTERN = /%%MCP_[A-Z0-9_]+%%/;

/**
 * @description Matches external CDN stylesheet or script tags that would violate strict self-contained CSP policies.
 */
const EXTERNAL_ASSET_TAG_PATTERN = /<(?:script|link)\b[^>]*(?:src|href)=["']https?:\/\/(?:fonts|cdn|unpkg|jsdelivr)/i;

/**
 * @description Extracts and parses the inline `#skills-admin-bootstrap` JSON script block from rendered Skills Admin HTML.
 * @param htmlBody Rendered `/admin/skills` HTML response text.
 * @returns Parsed bootstrap configuration record.
 */
function extractAdminBootstrapJson(htmlBody: string): Record<string, unknown> {
  const match = htmlBody.match(/<script id="skills-admin-bootstrap" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match?.[1]) {
    throw new Error("Missing #skills-admin-bootstrap JSON script block in rendered Skills Admin HTML.");
  }
  return JSON.parse(match[1]) as Record<string, unknown>;
}

/**
 * @description Creates a minimal stub `OAuthHelpers` implementation for unit-testing consent and error rendering.
 * @param consentDescription Consent description metadata returned by `describeConsent`.
 * @returns Typed `OAuthHelpers` stub.
 */
function createMockOAuthHelpers(consentDescription: ConsentDescription): OAuthHelpers {
  const transactionHeaders = new Headers();
  transactionHeaders.append("Set-Cookie", "__Host-CONSENT=test-cookie; HttpOnly; Secure; SameSite=Lax; Path=/");

  return {
    parseAuthRequest: async () => {
      throw new AuthorizationErrorClass("invalid_request", {
        description: "Simulated invalid authorization request.",
      });
    },
    describeConsent: async () => consentDescription,
    beginConsent: async () => ({
      handle: "handle-$&-$$-$1-token",
      headers: transactionHeaders,
    }),
    approveConsent: async () => {
      throw new Error("Not used in template rendering test.");
    },
    denyConsent: async () => {
      throw new Error("Not used in template rendering test.");
    },
    completeAuthorization: async () => {
      throw new Error("Not used in template rendering test.");
    },
    lookupClient: async () => null,
    createClient: async () => {
      throw new Error("Not used in template rendering test.");
    },
    updateClient: async () => {
      throw new Error("Not used in template rendering test.");
    },
    deleteClient: async () => undefined,
    listClients: async () => ({ items: [] }),
    listTokensForUser: async () => ({ items: [] }),
    revokeToken: async () => undefined,
    revokeAllTokensForUser: async () => undefined,
    listGrantsForUser: async () => ({ items: [] }),
    revokeGrant: async () => undefined,
  } as unknown as OAuthHelpers;
}

describe("Unified Vue 3 + DaisyUI Templates & Renderer Utilities", () => {
  beforeAll(async () => {
    installCloudflareWorkersRuntimeShim();
    const oauthProviderModule = await import("@cloudflare/workers-oauth-provider");
    const oauthControllerModule = await import("../src/presentation/controllers/oauth-authorize.controller");
    AuthorizationErrorClass = oauthProviderModule.AuthorizationError;
    OAuthAuthorizeControllerClass = oauthControllerModule.OAuthAuthorizeController;
  });

  it("replaceTemplateToken and applyTemplateReplacements substitute $&, $$, and $1 literally without regex corruption", () => {
    const template = "<div>%%A%% :: %%B%% :: %%A%%</div>";
    expect(replaceTemplateToken(template, "%%A%%", "$&$$$1")).toBe("<div>$&$$$1 :: %%B%% :: $&$$$1</div>");

    const rendered = applyTemplateReplacements(template, {
      "%%A%%": "price=$100$&",
      "%%B%%": "safe-$1",
    });
    expect(rendered).toBe("<div>price=$100$& :: safe-$1 :: price=$100$&</div>");
  });

  it("serializeSafeInlineJson escapes </script>, <, >, &, and Unicode line separators safely", () => {
    const payload = {
      email: "admin+test</script><script>alert(1)</script>&$1@example.com",
      lineSep: "a\u2028b\u2029c",
    };

    const serialized = serializeSafeInlineJson(payload);
    expect(serialized).not.toContain("</script>");
    expect(serialized).not.toContain("<");
    expect(serialized).not.toContain(">");
    expect(serialized).not.toContain("&");
    expect(serialized).toContain("\\u003c/script\\u003e");
    expect(serialized).toContain("\\u0026");

    const reparsed = JSON.parse(serialized) as typeof payload;
    expect(reparsed).toEqual(payload);
  });

  it("HealthController.handleLandingPage serves unified Vue + DaisyUI static page with Dark/Light theme hooks and zero unresolved tokens", async () => {
    const controller = new HealthController();
    const response = controller.handleLandingPage(new URL("https://mcp.example.com/"));

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");

    const html = await response.text();
    expect(html).not.toMatch(UNRESOLVED_TOKEN_PATTERN);
    expect(html).not.toMatch(EXTERNAL_ASSET_TAG_PATTERN);
    expect(html).toContain(UI_THEME_NAMES.DARK);
    expect(html).toContain(UI_THEME_NAMES.LIGHT);
    expect(html).toContain(UI_THEME_STORAGE_KEY);
    expect(html).toContain("data-theme-toggle");
    expect(html).toContain("https://mcp.example.com/logo.png");
    expect(html).toContain("Azure DevOps MCP");
    expect(html).toContain("Online &amp; Ready");
  });

  it("OAuthAuthorizeController renders unified static Vue consent and error pages cleanly with theme toggle, fragment slots, and XSS escaping", async () => {
    const controller = new OAuthAuthorizeControllerClass(async () => true);
    const consentDescription: ConsentDescription = {
      clientId: "https://client.example.com/oauth/client.json",
      clientName: "<img src=x onerror=alert(1)>",
      clientDomain: "client.example.com",
      redirectUri: "http://127.0.0.1:4321/callback",
      redirectHost: "127.0.0.1:4321",
      redirectIsLoopback: true,
      scope: ["mcp:read", "mcp:write"],
    } as ConsentDescription;

    const helpers = createMockOAuthHelpers(consentDescription);
    const consentHelpers: OAuthHelpers = {
      ...helpers,
      parseAuthRequest: async () => ({
        responseType: "code",
        clientId: consentDescription.clientId,
        redirectUri: consentDescription.redirectUri,
        scope: consentDescription.scope,
        state: "state-1",
      }),
    };

    const environment = {
      OAUTH_ACCESS_SECRET: "secret-value",
    } as AuthWorkerEnvironment;

    const consentResponse = await controller.handleAuthorize(new Request("https://auth.example.com/oauth/authorize"), consentHelpers, environment);
    expect(consentResponse.status).toBe(200);
    expect(consentResponse.headers.get("X-Frame-Options")).toBe("DENY");

    const consentHtml = await consentResponse.text();
    expect(consentHtml).not.toMatch(UNRESOLVED_TOKEN_PATTERN);
    expect(consentHtml).not.toMatch(EXTERNAL_ASSET_TAG_PATTERN);
    expect(consentHtml).toContain(UI_THEME_NAMES.DARK);
    expect(consentHtml).toContain(UI_THEME_NAMES.LIGHT);
    expect(consentHtml).toContain("data-theme-toggle");
    expect(consentHtml).toContain("Verified Client Domain:");
    expect(consentHtml).toContain("client.example.com");
    expect(consentHtml).toContain("Warning: Redirect target is a local loopback address");
    expect(consentHtml).toContain('name="accessSecret"');
    expect(consentHtml).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(consentHtml).not.toContain("<img src=x onerror=alert(1)>");
    expect(consentHtml).toMatch(/name="consentHandle"\s+value="handle-\$&amp;-\$\$-\$1-token"/);

    // Error page rendering
    const errorHelpers = createMockOAuthHelpers(consentDescription);
    const errorResponse = await controller.handleAuthorize(new Request("https://auth.example.com/oauth/authorize"), errorHelpers, environment);
    expect(errorResponse.status).toBe(400);
    const errorHtml = await errorResponse.text();
    expect(errorHtml).not.toMatch(UNRESOLVED_TOKEN_PATTERN);
    expect(errorHtml).toContain("Authorization Request Error");
    expect(errorHtml).toContain("Simulated invalid authorization request.");
    expect(errorHtml).toContain("data-theme-toggle");
  });

  it("SkillAdminController serves the Vue 3 SPA and Access Denied static page with strict CSP, escaped bootstrap JSON, and unified theme tokens", async () => {
    const mockService = {} as SkillManagementService;
    const xssEmail = "admin</script><script>alert('xss')</script>$&@example.com";

    const allowVerifier: ICloudflareAccessVerifier = {
      verifyRequest: async () => ({
        authenticated: true,
        email: xssEmail,
        subject: "sub-1",
        isLocalDevBypass: false,
      }),
    };

    const denyVerifier: ICloudflareAccessVerifier = {
      verifyRequest: async () => ({
        authenticated: false,
        statusCode: 403,
        reason: "Unauthorized identity <script>alert(1)</script>.",
      }),
    };

    const adminController = new SkillAdminController(mockService, allowVerifier);
    const adminResponse = await adminController.handleRequest(new Request("https://mcp.example.com/admin/skills"), {} as McpWorkerEnvironment);

    expect(adminResponse.status).toBe(200);
    expect(adminResponse.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(adminResponse.headers.get("Content-Security-Policy")).toContain("font-src 'self'");

    const adminHtml = await adminResponse.text();
    expect(adminHtml).not.toMatch(UNRESOLVED_TOKEN_PATTERN);
    expect(adminHtml).not.toMatch(EXTERNAL_ASSET_TAG_PATTERN);
    expect(adminHtml).toContain(UI_THEME_NAMES.DARK);
    expect(adminHtml).toContain(UI_THEME_NAMES.LIGHT);
    expect(adminHtml).toContain(UI_THEME_STORAGE_KEY);
    expect(adminHtml).toContain("https://mcp.example.com/logo.png");
    expect(adminHtml).not.toContain("<script>alert('xss')</script>");

    const parsedBootstrap = extractAdminBootstrapJson(adminHtml);
    expect(parsedBootstrap.authenticatedEmail).toBe(xssEmail);
    expect(parsedBootstrap.apiBase).toBe("/api/admin/skills");
    expect(parsedBootstrap.csrfHeaderName).toBe("x-requested-with");
    expect(parsedBootstrap.csrfHeaderValue).toBe("fetch");
    expect(parsedBootstrap.authModeBadge).toBe("Google via Cloudflare Access");

    const deniedController = new SkillAdminController(mockService, denyVerifier);
    const deniedResponse = await deniedController.handleRequest(new Request("https://mcp.example.com/admin/skills"), {} as McpWorkerEnvironment);

    expect(deniedResponse.status).toBe(403);
    const deniedHtml = await deniedResponse.text();
    expect(deniedHtml).not.toMatch(UNRESOLVED_TOKEN_PATTERN);
    expect(deniedHtml).not.toMatch(EXTERNAL_ASSET_TAG_PATTERN);
    expect(deniedHtml).toContain("Skills Admin Access Denied (403)");
    expect(deniedHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(deniedHtml).toContain("data-theme-toggle");
  });

  it("HealthController, Router, and AuthServerEntrypoint serve self-hosted WOFF2 fonts with immutable caching and reject unknown or traversal paths", async () => {
    const controller = new HealthController();
    const expectedMagicBytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32]); // "wOF2"

    for (const fontFilename of Object.values(UI_FONT_FILENAMES)) {
      const fontResponse = controller.handleFontAsset(`${UI_FONT_ROUTE_PREFIX}${fontFilename}`);
      expect(fontResponse.status).toBe(200);
      expect(fontResponse.headers.get("Content-Type")).toBe(UI_FONT_MIME_TYPE);
      expect(fontResponse.headers.get("Cache-Control")).toBe(UI_FONT_CACHE_CONTROL_HEADER);

      const fontBytes = new Uint8Array(await fontResponse.arrayBuffer());
      expect(fontBytes.byteLength).toBeGreaterThan(1000);
      expect(fontBytes.subarray(0, 4)).toEqual(expectedMagicBytes);
    }

    expect(controller.handleFontAsset(`${UI_FONT_ROUTE_PREFIX}unknown-font.woff2`).status).toBe(404);
    expect(controller.handleFontAsset(`${UI_FONT_ROUTE_PREFIX}../secret.woff2`).status).toBe(404);
    expect(controller.handleFontAsset(`${UI_FONT_ROUTE_PREFIX}`).status).toBe(404);

    // Verify MCP Worker Router serves fonts via routePublic
    const router = new Router(controller, {} as TelegramWebhookController, {} as McpProtocolController, {} as ToolDispatcherService, {} as ToolRegistryService);
    const routerFontResponse = await router.routePublic(
      new Request(`https://mcp.example.com${UI_FONT_ROUTE_PREFIX}${UI_FONT_FILENAMES.JETBRAINS_MONO_LATIN_WEIGHT}`, { method: "GET" }),
      {} as McpWorkerEnvironment,
    );
    expect(routerFontResponse.status).toBe(200);
    expect(routerFontResponse.headers.get("Content-Type")).toBe(UI_FONT_MIME_TYPE);
    expect(new Uint8Array(await routerFontResponse.arrayBuffer()).subarray(0, 4)).toEqual(expectedMagicBytes);

    // Verify Auth Worker Entrypoint serves fonts directly
    const AuthServerEntrypointClass = await loadAuthServerEntrypoint();
    const authEntrypoint = new AuthServerEntrypointClass(createMockExecutionContext().executionContext, createAuthWorkerEnvironment());
    const authFontResponse = await authEntrypoint.fetch(new Request(`https://auth.example.com${UI_FONT_ROUTE_PREFIX}${UI_FONT_FILENAMES.IBM_PLEX_SANS_LATIN_400}`, { method: "GET" }));
    expect(authFontResponse.status).toBe(200);
    expect(authFontResponse.headers.get("Content-Type")).toBe(UI_FONT_MIME_TYPE);
    expect(new Uint8Array(await authFontResponse.arrayBuffer()).subarray(0, 4)).toEqual(expectedMagicBytes);
  });
});
