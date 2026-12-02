/**
 * @description Canonical OAuth 2.1 scopes advertised by the Authorization Server (`RFC 8414` and `OpenID Connect Discovery 1.0`).
 */
export const SUPPORTED_AUTHORIZATION_SCOPES: readonly string[] = ["mcp:read", "mcp:write", "offline_access"];

/**
 * @description Interactive OAuth 2.1 authorization and consent endpoint path.
 */
export const AUTHORIZATION_ENDPOINT_PATH = "/oauth/authorize";

/**
 * @description OAuth 2.1 token exchange, refresh, and revocation endpoint path.
 */
export const TOKEN_ENDPOINT_PATH = "/oauth/token";

/**
 * @description OpenID Connect Discovery 1.0 well-known metadata pathname prefix.
 */
export const OPENID_CONFIGURATION_WELL_KNOWN_PREFIX = "/.well-known/openid-configuration";

/**
 * @description JSON Web Key Set (`jwks_uri`) well-known pathname served alongside OpenID Connect Discovery 1.0 metadata.
 */
export const JWKS_WELL_KNOWN_PATH = "/.well-known/jwks.json";

/**
 * @description OAuth 2.1 / OpenID Connect `response_type` values supported by the authorization endpoint.
 */
export const SUPPORTED_OAUTH_RESPONSE_TYPES: readonly string[] = ["code"];

/**
 * @description OAuth 2.1 / OpenID Connect `response_mode` values supported by the authorization endpoint.
 */
export const SUPPORTED_OAUTH_RESPONSE_MODES: readonly string[] = ["query"];

/**
 * @description OAuth 2.1 grant types supported by the token endpoint.
 */
export const SUPPORTED_OAUTH_GRANT_TYPES: readonly string[] = ["authorization_code", "refresh_token"];

/**
 * @description PKCE code challenge methods supported by the authorization server (OAuth 2.1 requires `S256`).
 */
export const SUPPORTED_CODE_CHALLENGE_METHODS: readonly string[] = ["S256"];

/**
 * @description Client authentication methods accepted at the token endpoint, including `private_key_jwt` for CIMD clients.
 */
export const SUPPORTED_TOKEN_ENDPOINT_AUTH_METHODS: readonly string[] = ["client_secret_basic", "client_secret_post", "none", "private_key_jwt"];

/**
 * @description JWS signing algorithms accepted for `private_key_jwt` client assertions.
 */
export const SUPPORTED_CLIENT_ASSERTION_SIGNING_ALGORITHMS: readonly string[] = ["RS256", "ES256"];

/**
 * @description Subject identifier types advertised per OpenID Connect Discovery 1.0 §3 (`subject_types_supported`).
 */
export const SUPPORTED_OPENID_SUBJECT_TYPES: readonly string[] = ["public"];

/**
 * @description JWS signing algorithms advertised per OpenID Connect Discovery 1.0 §3 (`id_token_signing_alg_values_supported`).
 */
export const SUPPORTED_ID_TOKEN_SIGNING_ALGORITHMS: readonly string[] = ["RS256"];

/**
 * @description HTTP methods permitted on Authorization Server and OpenID Connect discovery metadata endpoints.
 */
export const DISCOVERY_ALLOWED_HTTP_METHODS = "GET, HEAD, OPTIONS";

/**
 * @description Cache-Control header value emitted on public OIDC Discovery 1.0 and JWKS responses.
 */
export const DISCOVERY_CACHE_CONTROL_VALUE = "public, max-age=3600";

/**
 * @description Allowed CORS request headers on OpenID Connect Discovery 1.0 and JWKS responses.
 */
export const DISCOVERY_CORS_ALLOWED_HEADERS = "Authorization, Content-Type, Accept";

/**
 * @description Maximum CORS preflight cache age in seconds for discovery endpoints.
 */
export const DISCOVERY_CORS_MAX_AGE_SECONDS = 86_400;
