import type { AuthWorkerEnvironment } from "../../domain/models/environment.model";
import { HttpProtocolStatusCode } from "../constants/mcp-protocol.constants";
import {
  AUTHORIZATION_ENDPOINT_PATH,
  DISCOVERY_ALLOWED_HTTP_METHODS,
  DISCOVERY_CACHE_CONTROL_VALUE,
  DISCOVERY_CORS_ALLOWED_HEADERS,
  DISCOVERY_CORS_MAX_AGE_SECONDS,
  JWKS_WELL_KNOWN_PATH,
  OPENID_CONFIGURATION_WELL_KNOWN_PREFIX,
  SUPPORTED_AUTHORIZATION_SCOPES,
  SUPPORTED_CLIENT_ASSERTION_SIGNING_ALGORITHMS,
  SUPPORTED_CODE_CHALLENGE_METHODS,
  SUPPORTED_ID_TOKEN_SIGNING_ALGORITHMS,
  SUPPORTED_OAUTH_GRANT_TYPES,
  SUPPORTED_OAUTH_RESPONSE_MODES,
  SUPPORTED_OAUTH_RESPONSE_TYPES,
  SUPPORTED_OPENID_SUBJECT_TYPES,
  SUPPORTED_TOKEN_ENDPOINT_AUTH_METHODS,
  TOKEN_ENDPOINT_PATH,
} from "../constants/oauth-discovery.constants";

/**
 * @description OpenID Connect Discovery 1.0 Provider Metadata document served at `/.well-known/openid-configuration`
 * (and path-insertion / path-appending variants for path-based issuers per MCP `2025-11-25`).
 */
export interface OpenIdProviderMetadata {
  /**
   * @description Exact canonical issuer URL (`OAUTH_ISSUER`) matching the discovery target.
   */
  issuer: string;

  /**
   * @description Interactive OAuth 2.1 authorization endpoint URL.
   */
  authorization_endpoint: string;

  /**
   * @description OAuth 2.1 token exchange and refresh endpoint URL.
   */
  token_endpoint: string;

  /**
   * @description OAuth 2.0 token revocation endpoint URL (RFC 7009).
   */
  revocation_endpoint: string;

  /**
   * @description JSON Web Key Set (`jwks_uri`) endpoint URL required by OpenID Connect Discovery 1.0 §3.
   */
  jwks_uri: string;

  /**
   * @description OAuth 2.1 / OpenID Connect `response_type` values supported (`["code"]`).
   */
  response_types_supported: readonly string[];

  /**
   * @description Response modes supported (`["query"]`).
   */
  response_modes_supported: readonly string[];

  /**
   * @description OAuth 2.1 grant types supported (`["authorization_code", "refresh_token"]`).
   */
  grant_types_supported: readonly string[];

  /**
   * @description Subject identifier types required by OpenID Connect Discovery 1.0 §3 (`["public"]`).
   */
  subject_types_supported: readonly string[];

  /**
   * @description JWS signing algorithms required by OpenID Connect Discovery 1.0 §3 (`["RS256"]`).
   */
  id_token_signing_alg_values_supported: readonly string[];

  /**
   * @description OAuth 2.1 scopes advertised by the authorization server.
   */
  scopes_supported: readonly string[];

  /**
   * @description Client authentication methods supported at the token endpoint.
   */
  token_endpoint_auth_methods_supported: readonly string[];

  /**
   * @description Signing algorithms accepted for `private_key_jwt` CIMD client assertions.
   */
  token_endpoint_auth_signing_alg_values_supported: readonly string[];

  /**
   * @description PKCE code challenge methods supported (`["S256"]`, mandatory for MCP `2025-11-25` OIDC discovery).
   */
  code_challenge_methods_supported: readonly string[];

  /**
   * @description Indicates RFC 9207 `iss` parameter inclusion on authorization responses.
   */
  authorization_response_iss_parameter_supported: boolean;

  /**
   * @description Indicates Client ID Metadata Documents (`SEP-991`) support without dynamic client registration.
   */
  client_id_metadata_document_supported: boolean;
}

/**
 * @description JSON Web Key Set (RFC 7517) payload returned by `/.well-known/jwks.json`.
 */
export interface JsonWebKeySetDocument {
  /**
   * @description Array of public JSON Web Keys published by the authorization server.
   */
  keys: readonly Record<string, unknown>[];
}

/**
 * @description Dedicated presentation controller serving OpenID Connect Discovery 1.0 metadata
 * (`/.well-known/openid-configuration`, path-insertion, and path-appending variants) and `/.well-known/jwks.json`
 * independently from RFC 8414 URL rewriting while sharing canonical OAuth 2.1 capability constants.
 */
export class OpenIdDiscoveryController {
  /**
   * @description Checks whether an incoming request targets a valid OpenID Connect Discovery 1.0 endpoint
   * for the configured `OAUTH_ISSUER`, supporting root issuers (`/.well-known/openid-configuration`) as well as
   * path-based issuers using path-insertion (`/.well-known/openid-configuration/<path>`) and path-appending
   * (`/<path>/.well-known/openid-configuration`) per MCP `2025-11-25`.
   * @param requestUrl Parsed incoming HTTP request URL.
   * @param issuerUrlString Configured canonical `OAUTH_ISSUER` URL string.
   * @returns `true` when the request origin and pathname match a valid OIDC Discovery 1.0 endpoint; `false` otherwise.
   */
  public matchesOpenIdConfigurationRequest(requestUrl: URL, issuerUrlString: string): boolean {
    const parsedIssuerUrl = this.parseIssuerUrl(issuerUrlString);
    if (!parsedIssuerUrl || requestUrl.origin !== parsedIssuerUrl.origin) {
      return false;
    }

    const normalizedIssuerPath = this.normalizeIssuerPath(parsedIssuerUrl);
    const pathInsertionLocation = `${OPENID_CONFIGURATION_WELL_KNOWN_PREFIX}${normalizedIssuerPath}`;
    const pathAppendingLocation = normalizedIssuerPath.length > 0 ? `${normalizedIssuerPath}${OPENID_CONFIGURATION_WELL_KNOWN_PREFIX}` : undefined;

    return requestUrl.pathname === pathInsertionLocation || (pathAppendingLocation !== undefined && requestUrl.pathname === pathAppendingLocation);
  }

  /**
   * @description Checks whether an incoming request targets the Authorization Server JWKS endpoint (`/.well-known/jwks.json`)
   * on the same origin as `OAUTH_ISSUER`.
   * @param requestUrl Parsed incoming HTTP request URL.
   * @param issuerUrlString Configured canonical `OAUTH_ISSUER` URL string.
   * @returns `true` when the request matches `/.well-known/jwks.json` for the configured issuer origin.
   */
  public matchesJwksRequest(requestUrl: URL, issuerUrlString: string): boolean {
    const parsedIssuerUrl = this.parseIssuerUrl(issuerUrlString);
    if (!parsedIssuerUrl || requestUrl.origin !== parsedIssuerUrl.origin) {
      return false;
    }

    return requestUrl.pathname === JWKS_WELL_KNOWN_PATH;
  }

  /**
   * @description Handles `GET`, `HEAD`, and `OPTIONS` requests for OpenID Connect Discovery 1.0 Provider Metadata,
   * constructing the complete OIDC Discovery 1.0 document directly without rewriting to RFC 8414.
   * @param request Incoming HTTP request targeting an OpenID Connect discovery endpoint.
   * @param environment Authorization Server Worker environment bindings providing `OAUTH_ISSUER`.
   * @returns HTTP Response containing the OIDC Discovery 1.0 JSON metadata (or `204`/`405` for preflight/unsupported methods).
   * @throws Error if `environment.OAUTH_ISSUER` is not a valid URL.
   */
  public handleOpenIdConfiguration(request: Request, environment: AuthWorkerEnvironment): Response {
    const guardResponse = this.handleDiscoveryMethodGuard(request);
    if (guardResponse) {
      return this.applyDiscoveryCorsHeaders(guardResponse, request);
    }

    const parsedIssuerUrl = this.parseIssuerUrl(environment.OAUTH_ISSUER);
    if (!parsedIssuerUrl) {
      throw new Error("Invalid OAUTH_ISSUER configuration for OpenID Connect Discovery 1.0.");
    }

    const normalizedIssuerPath = this.normalizeIssuerPath(parsedIssuerUrl);
    const canonicalIssuer = `${parsedIssuerUrl.origin}${normalizedIssuerPath}`;
    const authorizationEndpointUrl = `${parsedIssuerUrl.origin}${AUTHORIZATION_ENDPOINT_PATH}`;
    const tokenEndpointUrl = `${parsedIssuerUrl.origin}${TOKEN_ENDPOINT_PATH}`;
    const jwksUri = `${parsedIssuerUrl.origin}${JWKS_WELL_KNOWN_PATH}`;

    const metadataDocument: OpenIdProviderMetadata = {
      issuer: canonicalIssuer,
      authorization_endpoint: authorizationEndpointUrl,
      token_endpoint: tokenEndpointUrl,
      revocation_endpoint: tokenEndpointUrl,
      jwks_uri: jwksUri,
      response_types_supported: [...SUPPORTED_OAUTH_RESPONSE_TYPES],
      response_modes_supported: [...SUPPORTED_OAUTH_RESPONSE_MODES],
      grant_types_supported: [...SUPPORTED_OAUTH_GRANT_TYPES],
      subject_types_supported: [...SUPPORTED_OPENID_SUBJECT_TYPES],
      id_token_signing_alg_values_supported: [...SUPPORTED_ID_TOKEN_SIGNING_ALGORITHMS],
      scopes_supported: [...SUPPORTED_AUTHORIZATION_SCOPES],
      token_endpoint_auth_methods_supported: [...SUPPORTED_TOKEN_ENDPOINT_AUTH_METHODS],
      token_endpoint_auth_signing_alg_values_supported: [...SUPPORTED_CLIENT_ASSERTION_SIGNING_ALGORITHMS],
      code_challenge_methods_supported: [...SUPPORTED_CODE_CHALLENGE_METHODS],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    };

    const responseBody = request.method.toUpperCase() === "HEAD" ? null : JSON.stringify(metadataDocument);
    const metadataResponse = new Response(responseBody, {
      status: HttpProtocolStatusCode.Ok,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": DISCOVERY_CACHE_CONTROL_VALUE,
      },
    });

    return this.applyDiscoveryCorsHeaders(metadataResponse, request);
  }

  /**
   * @description Handles `GET`, `HEAD`, and `OPTIONS` requests for `/.well-known/jwks.json`,
   * serving the RFC 7517 JSON Web Key Set referenced by `jwks_uri` in OpenID Connect Discovery 1.0 metadata.
   * @param request Incoming HTTP request targeting `/.well-known/jwks.json`.
   * @returns HTTP Response containing the JWKS JSON document (or `204`/`405` for preflight/unsupported methods).
   */
  public handleJwks(request: Request): Response {
    const guardResponse = this.handleDiscoveryMethodGuard(request);
    if (guardResponse) {
      return this.applyDiscoveryCorsHeaders(guardResponse, request);
    }

    const jwksDocument: JsonWebKeySetDocument = {
      keys: [],
    };
    const responseBody = request.method.toUpperCase() === "HEAD" ? null : JSON.stringify(jwksDocument);
    const jwksResponse = new Response(responseBody, {
      status: HttpProtocolStatusCode.Ok,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": DISCOVERY_CACHE_CONTROL_VALUE,
      },
    });

    return this.applyDiscoveryCorsHeaders(jwksResponse, request);
  }

  /**
   * @description Safely parses the configured `OAUTH_ISSUER` URL string.
   * @param issuerUrlString Raw issuer URL configuration value.
   * @returns Parsed `URL` object when valid; `undefined` otherwise.
   */
  private parseIssuerUrl(issuerUrlString: string): URL | undefined {
    if (!issuerUrlString) {
      return undefined;
    }

    try {
      return new URL(issuerUrlString);
    } catch {
      return undefined;
    }
  }

  /**
   * @description Normalizes the issuer URL pathname by stripping trailing slashes while turning `"/"` into `""`.
   * @param parsedIssuerUrl Parsed issuer `URL`.
   * @returns Normalized pathname string (`""` for root issuers, `"/tenant"` for path-based issuers).
   */
  private normalizeIssuerPath(parsedIssuerUrl: URL): string {
    return parsedIssuerUrl.pathname === "/" ? "" : parsedIssuerUrl.pathname.replace(/\/+$/, "");
  }

  /**
   * @description Enforces allowed HTTP methods (`GET`, `HEAD`, `OPTIONS`) on discovery endpoints,
   * returning `204 No Content` for preflight `OPTIONS` or `405 Method Not Allowed` for write methods.
   * @param request Incoming HTTP request.
   * @returns Early HTTP Response when method is `OPTIONS` or disallowed; `undefined` for `GET`/`HEAD`.
   */
  private handleDiscoveryMethodGuard(request: Request): Response | undefined {
    const normalizedMethod = request.method.toUpperCase();

    if (normalizedMethod === "OPTIONS") {
      return new Response(null, {
        status: HttpProtocolStatusCode.NoContent,
        headers: {
          "Content-Length": "0",
        },
      });
    }

    if (normalizedMethod !== "GET" && normalizedMethod !== "HEAD") {
      return new Response(null, {
        status: HttpProtocolStatusCode.MethodNotAllowed,
        headers: {
          Allow: DISCOVERY_ALLOWED_HTTP_METHODS,
        },
      });
    }

    return undefined;
  }

  /**
   * @description Applies CORS headers and `Vary: Origin` onto discovery responses when an `Origin` request header is present.
   * @param response Base discovery HTTP Response.
   * @param request Incoming HTTP request.
   * @returns HTTP Response with discovery CORS headers attached when `Origin` is present.
   */
  private applyDiscoveryCorsHeaders(response: Response, request: Request): Response {
    const requestOrigin = request.headers.get("origin");
    if (!requestOrigin) {
      return response;
    }

    const responseHeaders = new Headers(response.headers);
    responseHeaders.set("Access-Control-Allow-Origin", requestOrigin);
    responseHeaders.set("Access-Control-Allow-Methods", DISCOVERY_ALLOWED_HTTP_METHODS);
    responseHeaders.set("Access-Control-Allow-Headers", DISCOVERY_CORS_ALLOWED_HEADERS);
    responseHeaders.set("Access-Control-Max-Age", String(DISCOVERY_CORS_MAX_AGE_SECONDS));

    const existingVary = responseHeaders.get("Vary");
    if (!existingVary) {
      responseHeaders.set("Vary", "Origin");
    } else if (
      !existingVary
        .split(",")
        .map((entry) => entry.trim().toLowerCase())
        .includes("origin")
    ) {
      responseHeaders.set("Vary", `${existingVary}, Origin`);
    }

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  }
}
