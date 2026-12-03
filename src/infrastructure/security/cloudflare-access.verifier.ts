import type { CloudflareAccessVerificationResult, ICloudflareAccessVerifier } from "../../domain/contracts/cloudflare-access-verifier.contract";
import type { McpWorkerEnvironment } from "../../domain/models/environment.model";

/**
 * @description Cloudflare Access HTTP assertion header populated by Zero Trust Access proxies.
 */
const CLOUDFLARE_ACCESS_ASSERTION_HEADER = "Cf-Access-Jwt-Assertion";

/**
 * @description Cloudflare Access browser session cookie name carrying the signed user JWT.
 */
const CLOUDFLARE_ACCESS_COOKIE_NAME = "CF_Authorization";

/**
 * @description Relative endpoint serving Cloudflare Access rotating JSON Web Key Sets.
 */
const CLOUDFLARE_ACCESS_CERTS_PATH = "/cdn-cgi/access/certs";

/**
 * @description Allowed JWT signature algorithm issued by Cloudflare Access.
 */
const REQUIRED_JWT_ALGORITHM = "RS256";

/**
 * @description In-memory JWKS cache duration in milliseconds (5 minutes) to minimize external key fetches.
 */
const JWKS_CACHE_TTL_MILLISECONDS = 300_000;

/**
 * @description Allowed clock skew tolerance in seconds when evaluating `exp` and `nbf` claims.
 */
const JWT_CLOCK_SKEW_SECONDS = 30;

/**
 * @description Loopback hostnames eligible for `ADMIN_LOCAL_DEV_EMAIL` bypass when Access configuration is absent.
 */
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * @description Standard HTTP status codes emitted during Cloudflare Access JWT verification.
 */
const ACCESS_HTTP_STATUS = {
  UNAUTHORIZED: 401 as const,
  FORBIDDEN: 403 as const,
  SERVICE_UNAVAILABLE: 503 as const,
};

/**
 * @description Decoded JSON Web Token header fields inspected before signature verification.
 */
interface DecodedJwtHeader {
  /**
   * @description Cryptographic signing algorithm identifier.
   */
  alg?: unknown;

  /**
   * @description Key identifier matching an entry in the Cloudflare Access JWKS.
   */
  kid?: unknown;
}

/**
 * @description Decoded JSON Web Token claims payload issued by Cloudflare Access.
 */
interface DecodedJwtClaims {
  /**
   * @description Token issuer origin matching `https://<team>.cloudflareaccess.com`.
   */
  iss?: unknown;

  /**
   * @description Token audience tag or array of audience tags matching `CF_ACCESS_AUD`.
   */
  aud?: unknown;

  /**
   * @description Token expiration Unix epoch timestamp in seconds.
   */
  exp?: unknown;

  /**
   * @description Optional not-before Unix epoch timestamp in seconds.
   */
  nbf?: unknown;

  /**
   * @description Authenticated user email address from the identity provider (such as Google).
   */
  email?: unknown;

  /**
   * @description Authenticated subject identifier.
   */
  sub?: unknown;
}

/**
 * @description Public JSON Web Key structure returned by Cloudflare Access `/cdn-cgi/access/certs`.
 */
interface CloudflareAccessJsonWebKey extends JsonWebKey {
  /**
   * @description Key identifier matched against the JWT header `kid`.
   */
  kid?: string;
}

/**
 * @description Response payload returned by Cloudflare Access `/cdn-cgi/access/certs`.
 */
interface CloudflareAccessCertsDocument {
  /**
   * @description Array of rotating public RSA keys.
   */
  keys?: CloudflareAccessJsonWebKey[];
}

/**
 * @description Cached JWKS entry keyed by normalized team issuer origin.
 */
interface CachedJwksEntry {
  /**
   * @description Imported `CryptoKey` instances indexed by key identifier (`kid`).
   */
  keysByKid: Map<string, CryptoKey>;

  /**
   * @description Unix epoch expiration timestamp in milliseconds for this cache entry.
   */
  expiresAtMs: number;
}

/**
 * @description Decodes a base64url-encoded JWT segment into raw bytes.
 * @param base64UrlSegment Base64url string without standard padding.
 * @returns Decoded `Uint8Array` bytes.
 * @throws Error if the base64url segment is malformed.
 */
function decodeBase64UrlToBytes(base64UrlSegment: string): Uint8Array {
  const standardBase64 = base64UrlSegment.replaceAll("-", "+").replaceAll("_", "/");
  const paddedBase64 = standardBase64 + "=".repeat((4 - (standardBase64.length % 4)) % 4);
  const binaryString = atob(paddedBase64);
  const bytes = new Uint8Array(binaryString.length);
  for (let index = 0; index < binaryString.length; index++) {
    bytes[index] = binaryString.charCodeAt(index);
  }
  return bytes;
}

/**
 * @description Decodes a base64url-encoded UTF-8 JSON JWT segment into a parsed object.
 * @template TargetType Expected parsed JSON shape.
 * @param base64UrlSegment Base64url-encoded JSON segment.
 * @returns Parsed JSON object, or `null` when decoding or parsing fails.
 */
function decodeBase64UrlJson<TargetType>(base64UrlSegment: string): TargetType | null {
  try {
    const decodedBytes = decodeBase64UrlToBytes(base64UrlSegment);
    const decodedJson = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(decodedBytes);
    const parsedValue = JSON.parse(decodedJson) as unknown;
    if (typeof parsedValue !== "object" || parsedValue === null || Array.isArray(parsedValue)) {
      return null;
    }
    return parsedValue as TargetType;
  } catch {
    return null;
  }
}

/**
 * @description Infrastructure security verifier validating Cloudflare Access RS256 JWT assertions
 * (`Cf-Access-Jwt-Assertion` header or `CF_Authorization` cookie) against Zero Trust rotating JWKS endpoints.
 */
export class CloudflareAccessVerifier implements ICloudflareAccessVerifier {
  /**
   * @description In-memory JWKS cache indexed by normalized team issuer origin.
   */
  private readonly jwksCache = new Map<string, CachedJwksEntry>();

  /**
   * @description Verifies an incoming HTTP request targeting an administrative endpoint against Cloudflare Access JWKS and claims.
   * @param request Incoming HTTP request.
   * @param environment MCP Worker environment containing `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, and optional allowlists.
   * @returns Promise resolving to verified identity or structured rejection (`401`, `403`, or `503`).
   */
  public async verifyRequest(request: Request, environment: McpWorkerEnvironment): Promise<CloudflareAccessVerificationResult> {
    const rawTeamDomain = environment.CF_ACCESS_TEAM_DOMAIN?.trim() ?? "";
    const expectedAudience = environment.CF_ACCESS_AUD?.trim() ?? "";
    const requestUrl = new URL(request.url);
    const normalizedHostname = requestUrl.hostname.toLowerCase();

    if (rawTeamDomain.length === 0 || expectedAudience.length === 0) {
      const localDevEmail = environment.ADMIN_LOCAL_DEV_EMAIL?.trim() ?? "";
      if (LOOPBACK_HOSTNAMES.has(normalizedHostname) && localDevEmail.length > 0) {
        return {
          authenticated: true,
          email: localDevEmail,
          subject: "local-dev-operator",
          isLocalDevBypass: true,
        };
      }

      return {
        authenticated: false,
        statusCode: ACCESS_HTTP_STATUS.SERVICE_UNAVAILABLE,
        reason: "Cloudflare Access is not configured (CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are required).",
      };
    }

    const issuerOrigin = this.normalizeTeamIssuerOrigin(rawTeamDomain);
    if (!issuerOrigin) {
      return {
        authenticated: false,
        statusCode: ACCESS_HTTP_STATUS.SERVICE_UNAVAILABLE,
        reason: "CF_ACCESS_TEAM_DOMAIN must be a valid HTTPS Cloudflare Access team domain.",
      };
    }

    const jwtToken = this.extractAccessJwt(request);
    if (!jwtToken) {
      return {
        authenticated: false,
        statusCode: ACCESS_HTTP_STATUS.UNAUTHORIZED,
        reason: "Missing Cloudflare Access JWT assertion. Sign in with Google via Cloudflare Access.",
      };
    }

    const tokenSegments = jwtToken.split(".");
    if (tokenSegments.length !== 3) {
      return {
        authenticated: false,
        statusCode: ACCESS_HTTP_STATUS.FORBIDDEN,
        reason: "Malformed Cloudflare Access JWT.",
      };
    }

    const [encodedHeader, encodedPayload, encodedSignature] = tokenSegments;
    const header = decodeBase64UrlJson<DecodedJwtHeader>(encodedHeader);
    const claims = decodeBase64UrlJson<DecodedJwtClaims>(encodedPayload);

    if (!header || !claims) {
      return {
        authenticated: false,
        statusCode: ACCESS_HTTP_STATUS.FORBIDDEN,
        reason: "Unable to decode Cloudflare Access JWT header or payload.",
      };
    }

    if (header.alg !== REQUIRED_JWT_ALGORITHM || typeof header.kid !== "string" || header.kid.trim().length === 0) {
      return {
        authenticated: false,
        statusCode: ACCESS_HTTP_STATUS.FORBIDDEN,
        reason: "Unsupported Cloudflare Access JWT algorithm or missing key ID (kid).",
      };
    }

    const verificationKey = await this.resolvePublicKey(issuerOrigin, header.kid);
    if (!verificationKey) {
      return {
        authenticated: false,
        statusCode: ACCESS_HTTP_STATUS.FORBIDDEN,
        reason: "Unknown Cloudflare Access signing key (kid).",
      };
    }

    let signatureBytes: Uint8Array;
    try {
      signatureBytes = decodeBase64UrlToBytes(encodedSignature);
    } catch {
      return {
        authenticated: false,
        statusCode: ACCESS_HTTP_STATUS.FORBIDDEN,
        reason: "Malformed Cloudflare Access JWT signature encoding.",
      };
    }

    const signedInputBytes = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);
    const isSignatureValid = await crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, verificationKey, new Uint8Array(signatureBytes), new Uint8Array(signedInputBytes));

    if (!isSignatureValid) {
      return {
        authenticated: false,
        statusCode: ACCESS_HTTP_STATUS.FORBIDDEN,
        reason: "Invalid Cloudflare Access JWT cryptographic signature.",
      };
    }

    const claimsValidationError = this.validateClaims(claims, issuerOrigin, expectedAudience, environment.CF_ACCESS_ALLOWED_EMAILS);
    if (claimsValidationError) {
      return {
        authenticated: false,
        statusCode: ACCESS_HTTP_STATUS.FORBIDDEN,
        reason: claimsValidationError,
      };
    }

    const verifiedEmail = String(claims.email).trim();
    const verifiedSubject = typeof claims.sub === "string" && claims.sub.trim().length > 0 ? claims.sub.trim() : verifiedEmail;

    return {
      authenticated: true,
      email: verifiedEmail,
      subject: verifiedSubject,
      isLocalDevBypass: false,
    };
  }

  /**
   * @description Normalizes a configured `CF_ACCESS_TEAM_DOMAIN` into a strict `https://<hostname>` origin string.
   * @param rawTeamDomain Raw team domain string (with or without `https://` scheme).
   * @returns Canonical HTTPS origin string, or `null` when invalid or containing paths/credentials.
   */
  private normalizeTeamIssuerOrigin(rawTeamDomain: string): string | null {
    const candidate = rawTeamDomain.includes("://") ? rawTeamDomain : `https://${rawTeamDomain}`;
    try {
      const parsedUrl = new URL(candidate);
      if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
        return null;
      }
      if (parsedUrl.pathname !== "/" && parsedUrl.pathname !== "") {
        return null;
      }
      return parsedUrl.origin;
    } catch {
      return null;
    }
  }

  /**
   * @description Extracts the Cloudflare Access JWT from `Cf-Access-Jwt-Assertion` header or `CF_Authorization` cookie.
   * @param request Incoming HTTP request.
   * @returns Trimmed JWT string, or `null` if absent.
   */
  private extractAccessJwt(request: Request): string | null {
    const headerToken = request.headers.get(CLOUDFLARE_ACCESS_ASSERTION_HEADER)?.trim();
    if (headerToken) {
      return headerToken;
    }

    const cookieHeader = request.headers.get("cookie");
    if (!cookieHeader) {
      return null;
    }

    for (const cookieSegment of cookieHeader.split(";")) {
      const equalsIndex = cookieSegment.indexOf("=");
      if (equalsIndex <= 0) {
        continue;
      }
      const cookieName = cookieSegment.slice(0, equalsIndex).trim();
      if (cookieName === CLOUDFLARE_ACCESS_COOKIE_NAME) {
        const cookieValue = cookieSegment.slice(equalsIndex + 1).trim();
        return cookieValue.length > 0 ? decodeURIComponent(cookieValue) : null;
      }
    }

    return null;
  }

  /**
   * @description Resolves and caches the RS256 `CryptoKey` matching `kid` from `/cdn-cgi/access/certs`,
   * refreshing the JWKS once on cache miss to handle Cloudflare's 6-week key rotation.
   * @param issuerOrigin Normalized Cloudflare Access team issuer origin.
   * @param keyId JWT header `kid` identifier.
   * @returns Promise resolving to imported `CryptoKey` or `null` if not found or fetch failed.
   */
  private async resolvePublicKey(issuerOrigin: string, keyId: string): Promise<CryptoKey | null> {
    const nowMs = Date.now();
    const cachedEntry = this.jwksCache.get(issuerOrigin);
    if (cachedEntry && cachedEntry.expiresAtMs > nowMs) {
      const cachedKey = cachedEntry.keysByKid.get(keyId);
      if (cachedKey) {
        return cachedKey;
      }
    }

    // Fetch fresh JWKS on cold cache, expiry, or unknown `kid` rotation.
    const refreshedEntry = await this.fetchAndCacheJwks(issuerOrigin);
    return refreshedEntry?.keysByKid.get(keyId) ?? null;
  }

  /**
   * @description Fetches the Cloudflare Access JWKS document and imports valid RSA verification keys into memory.
   * @param issuerOrigin Normalized Cloudflare Access team issuer origin.
   * @returns Promise resolving to populated `CachedJwksEntry` or `null` if fetching failed.
   */
  private async fetchAndCacheJwks(issuerOrigin: string): Promise<CachedJwksEntry | null> {
    let response: Response;
    try {
      response = await fetch(`${issuerOrigin}${CLOUDFLARE_ACCESS_CERTS_PATH}`, {
        headers: { Accept: "application/json" },
      });
    } catch {
      return null;
    }

    if (!response.ok) {
      return null;
    }

    let document: CloudflareAccessCertsDocument;
    try {
      document = (await response.json()) as CloudflareAccessCertsDocument;
    } catch {
      return null;
    }

    const keysByKid = new Map<string, CryptoKey>();
    for (const jwk of document.keys ?? []) {
      if (typeof jwk.kid !== "string" || jwk.kid.trim().length === 0 || jwk.kty !== "RSA") {
        continue;
      }

      try {
        const importedKey = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
        keysByKid.set(jwk.kid, importedKey);
      } catch {
        // Ignore malformed individual JWKs while importing remaining valid keys.
      }
    }

    const entry: CachedJwksEntry = {
      keysByKid,
      expiresAtMs: Date.now() + JWKS_CACHE_TTL_MILLISECONDS,
    };
    this.jwksCache.set(issuerOrigin, entry);
    return entry;
  }

  /**
   * @description Validates issuer, audience, timestamps, email claim presence, and optional email allowlist.
   * @param claims Decoded JWT claims payload.
   * @param expectedIssuer Normalized Cloudflare Access team issuer origin.
   * @param expectedAudience Configured Cloudflare Access Application Audience tag.
   * @param rawAllowedEmails Optional comma-separated email allowlist.
   * @returns Human-readable rejection reason, or `null` when all claims are valid.
   */
  private validateClaims(claims: DecodedJwtClaims, expectedIssuer: string, expectedAudience: string, rawAllowedEmails?: string): string | null {
    if (typeof claims.iss !== "string" || claims.iss.replace(/\/+$/, "") !== expectedIssuer) {
      return "Cloudflare Access JWT issuer (iss) does not match CF_ACCESS_TEAM_DOMAIN.";
    }

    const audienceMatches =
      (typeof claims.aud === "string" && claims.aud === expectedAudience) || (Array.isArray(claims.aud) && claims.aud.some((entry) => typeof entry === "string" && entry === expectedAudience));
    if (!audienceMatches) {
      return "Cloudflare Access JWT audience (aud) does not match CF_ACCESS_AUD.";
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp) || claims.exp + JWT_CLOCK_SKEW_SECONDS <= nowSeconds) {
      return "Cloudflare Access JWT has expired.";
    }

    if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf) || claims.nbf - JWT_CLOCK_SKEW_SECONDS > nowSeconds)) {
      return "Cloudflare Access JWT is not yet valid (nbf).";
    }

    const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
    if (email.length === 0) {
      return "Cloudflare Access JWT is missing an authenticated email claim.";
    }

    if (rawAllowedEmails && rawAllowedEmails.trim().length > 0) {
      const allowedSet = new Set(
        rawAllowedEmails
          .split(",")
          .map((entry) => entry.trim().toLowerCase())
          .filter((entry) => entry.length > 0),
      );
      if (allowedSet.size > 0 && !allowedSet.has(email)) {
        return `Authenticated email '${email}' is not authorized in CF_ACCESS_ALLOWED_EMAILS.`;
      }
    }

    return null;
  }
}
