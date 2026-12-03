import { OAuthAuthorizationServer, type ValidatedAccessToken } from "@cloudflare/workers-oauth-provider";
import { WorkerEntrypoint } from "cloudflare:workers";
import type { AuthenticatedUserProps, AuthWorkerEnvironment } from "../domain/models/environment.model";
import { verifySecretConstantTime } from "../infrastructure/security/constant-time.util";
import { UI_FONT_ROUTE_PREFIX } from "../presentation/constants/font-assets.constants";
import { AUTHORIZATION_ENDPOINT_PATH, SUPPORTED_AUTHORIZATION_SCOPES, TOKEN_ENDPOINT_PATH } from "../presentation/constants/oauth-discovery.constants";
import { HealthController } from "../presentation/controllers/health.controller";
import { OAuthAuthorizeController } from "../presentation/controllers/oauth-authorize.controller";
import { OpenIdDiscoveryController } from "../presentation/controllers/openid-discovery.controller";

/**
 * @description Creates a configured `OAuthAuthorizationServer` instance for the split Authorization Server Worker.
 * Enables Client ID Metadata Documents (`clientIdMetadataDocumentEnabled: true`) and omits dynamic client registration
 * so legacy RFC 7591 registration remains disabled.
 * @param environment Authorization Server Worker environment bindings.
 * @returns Configured `OAuthAuthorizationServer` instance bound to the canonical issuer and protected resource URL.
 */
export function createAuthorizationServer(environment: AuthWorkerEnvironment): OAuthAuthorizationServer<AuthWorkerEnvironment> {
  return new OAuthAuthorizationServer<AuthWorkerEnvironment>({
    issuer: environment.OAUTH_ISSUER,
    resources: [environment.MCP_RESOURCE_URL],
    authorizeEndpoint: AUTHORIZATION_ENDPOINT_PATH,
    tokenEndpoint: TOKEN_ENDPOINT_PATH,
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: [...SUPPORTED_AUTHORIZATION_SCOPES],
  });
}

/**
 * @description Cloudflare Worker `WorkerEntrypoint` for the standalone OAuth 2.1 Authorization Server (`azure-devops-mcp-auth`).
 * Serves RFC 8414 metadata, dedicated OpenID Connect Discovery 1.0 (`/.well-known/openid-configuration*` and `/.well-known/jwks.json`),
 * token issuance/revocation, the CSRF/framing-protected `/oauth/authorize` consent UI, and private Service Binding RPC
 * `validateToken(resource, token)` for the MCP Resource Server Worker.
 */
export class AuthServerEntrypoint extends WorkerEntrypoint<AuthWorkerEnvironment> {
  /**
   * @description Controller serving liveness health checks and static branding logos.
   */
  private readonly healthController: HealthController = new HealthController();

  /**
   * @description Controller handling interactive OAuth 2.1 authorization and consent at `/oauth/authorize`.
   */
  private readonly oauthAuthorizeController: OAuthAuthorizeController = new OAuthAuthorizeController(verifySecretConstantTime);

  /**
   * @description Dedicated controller serving OpenID Connect Discovery 1.0 metadata and JWKS endpoints.
   */
  private readonly openIdDiscoveryController: OpenIdDiscoveryController = new OpenIdDiscoveryController();

  /**
   * @description Handles incoming HTTP requests for the Authorization Server Worker.
   * Routes `/healthz`, branding icons, dedicated OpenID Connect Discovery 1.0 endpoints, and `/oauth/authorize` locally,
   * and delegates RFC 8414 discovery, token exchange, refresh, and revocation requests to `OAuthAuthorizationServer.fetch(...)`.
   * @param request Incoming HTTP request.
   * @returns Promise resolving to the HTTP Response.
   */
  public async fetch(request: Request): Promise<Response> {
    const requestUrl = new URL(request.url);

    if (requestUrl.pathname === "/healthz") {
      return this.healthController.handleHealthCheck();
    }

    if (requestUrl.pathname === "/logo.png" || requestUrl.pathname === "/favicon.ico" || requestUrl.pathname === "/icon.png") {
      return this.healthController.handlePngLogo();
    }

    if (requestUrl.pathname === "/logo.jpg" || requestUrl.pathname === "/logo.jpeg" || requestUrl.pathname === "/icon.jpg" || requestUrl.pathname === "/icon.jpeg") {
      return this.healthController.handleJpegLogo();
    }

    if (request.method === "GET" && requestUrl.pathname.startsWith(UI_FONT_ROUTE_PREFIX)) {
      return this.healthController.handleFontAsset(requestUrl.pathname);
    }

    if (this.openIdDiscoveryController.matchesOpenIdConfigurationRequest(requestUrl, this.env.OAUTH_ISSUER)) {
      return this.openIdDiscoveryController.handleOpenIdConfiguration(request, this.env);
    }

    if (this.openIdDiscoveryController.matchesJwksRequest(requestUrl, this.env.OAUTH_ISSUER)) {
      return this.openIdDiscoveryController.handleJwks(request);
    }

    const authorizationServer = createAuthorizationServer(this.env);

    if (requestUrl.pathname === AUTHORIZATION_ENDPOINT_PATH) {
      return this.oauthAuthorizeController.handleAuthorize(request, authorizationServer.getOAuthApi(this.env), this.env);
    }

    return authorizationServer.fetch(request, this.env, this.ctx);
  }

  /**
   * @description Service Binding RPC method called by the MCP Resource Server Worker (`AUTH_SERVER.validateToken`)
   * to verify bearer access tokens against the canonical protected resource URI and decrypt user properties.
   * @param resource Canonical protected resource identifier URL (`MCP_RESOURCE_URL`).
   * @param token Bearer access token presented by the MCP client.
   * @returns Promise resolving to the validated token context and decrypted user props, or `null` when invalid.
   * @throws TypeError if `resource` does not match any resource registered on `OAuthAuthorizationServer`.
   */
  public validateToken(resource: string, token: string): Promise<ValidatedAccessToken<AuthenticatedUserProps> | null> {
    return createAuthorizationServer(this.env).validateToken<AuthenticatedUserProps>(resource, token, this.env);
  }
}

export default AuthServerEntrypoint;
