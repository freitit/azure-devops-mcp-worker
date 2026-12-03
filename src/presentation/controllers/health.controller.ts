import { escapeHtml } from "../../domain/services/html.util";
import { LOGO_JPEG_BASE64, LOGO_PNG_BASE64 } from "../assets/logo.constant";
import { UI_FONT_CACHE_CONTROL_HEADER, UI_FONT_MIME_TYPE, UI_FONT_ROUTE_PREFIX } from "../constants/font-assets.constants";
import { UI_TEMPLATE_TOKENS } from "../constants/ui-template.constants";
import { UI_FONT_ASSETS_BASE64 } from "../ui/generated/font-assets.generated";
import { LANDING_PAGE_STATIC_HTML_TEMPLATE } from "../ui/generated/landing-static.generated";
import { applyTemplateReplacements } from "../ui/template-renderer.util";

/**
 * @description Controller handling health checks, logo asset delivery, self-hosted web font delivery, landing page, and CORS preflight negotiation.
 */
export class HealthController {
  /**
   * @description Cached raw byte array representation of the JPEG logo to avoid repeated base64 decoding.
   */
  private cachedJpegLogoBytes: Uint8Array | null = null;

  /**
   * @description Cached raw byte array representation of the PNG logo to avoid repeated base64 decoding.
   */
  private cachedPngLogoBytes: Uint8Array | null = null;

  /**
   * @description Per-filename cache of decoded WOFF2 font byte arrays to avoid repeated base64 decoding.
   */
  private readonly cachedFontAssetBytes: Map<string, Uint8Array> = new Map<string, Uint8Array>();

  /**
   * @description Handles HTTP OPTIONS requests for Cross-Origin Resource Sharing (CORS) preflight on public routes.
   * Restricts allowed methods to `POST, OPTIONS` and excludes legacy session headers.
   * @returns HTTP 204 No Content response with modern CORS preflight headers.
   */
  public handleCorsPreflight(): Response {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
        "Access-Control-Max-Age": "86400",
      },
    });
  }

  /**
   * @description Handles GET /healthz liveness and readiness probe requests.
   * @returns HTTP 200 OK response with plain text 'ok'.
   */
  public handleHealthCheck(): Response {
    return new Response("ok", {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  }

  /**
   * @description Handles GET /logo.png, /favicon.ico, /icon.png, and /apple-touch-icon.png requests by serving the binary PNG logo directly.
   * Caches decoded bytes in memory and sets immutable HTTP cache headers for optimal client caching.
   * @returns HTTP 200 OK response with binary PNG image data and caching headers.
   */
  public handlePngLogo(): Response {
    if (!this.cachedPngLogoBytes) {
      const binaryString = atob(LOGO_PNG_BASE64);
      const binaryLength = binaryString.length;
      const bytes = new Uint8Array(binaryLength);
      for (let index = 0; index < binaryLength; index++) {
        bytes[index] = binaryString.charCodeAt(index);
      }
      this.cachedPngLogoBytes = bytes;
    }

    return new Response(this.cachedPngLogoBytes, {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=31536000, immutable",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  /**
   * @description Handles GET /logo.jpg requests by serving the binary JPEG logo image directly.
   * Caches decoded bytes in memory and sets immutable HTTP cache headers for optimal client caching.
   * @returns HTTP 200 OK response with binary JPEG data and caching headers.
   */
  public handleJpegLogo(): Response {
    if (!this.cachedJpegLogoBytes) {
      const binaryString = atob(LOGO_JPEG_BASE64);
      const binaryLength = binaryString.length;
      const bytes = new Uint8Array(binaryLength);
      for (let index = 0; index < binaryLength; index++) {
        bytes[index] = binaryString.charCodeAt(index);
      }
      this.cachedJpegLogoBytes = bytes;
    }

    return new Response(this.cachedJpegLogoBytes, {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "public, max-age=31536000, immutable",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  /**
   * @description Handles GET `/assets/fonts/*.woff2` requests by serving bundled self-hosted WOFF2 typography binaries
   * with immutable caching headers and zero external network dependencies.
   * @param requestPathname Request URL pathname starting with `/assets/fonts/`.
   * @returns HTTP 200 WOFF2 binary response, or HTTP 404 when the requested font filename is unknown or invalid.
   */
  public handleFontAsset(requestPathname: string): Response {
    if (!requestPathname.startsWith(UI_FONT_ROUTE_PREFIX)) {
      return new Response("Not Found", { status: 404 });
    }

    const fontFilename = requestPathname.slice(UI_FONT_ROUTE_PREFIX.length);
    if (!fontFilename || fontFilename.includes("/") || fontFilename.includes("..") || !Object.prototype.hasOwnProperty.call(UI_FONT_ASSETS_BASE64, fontFilename)) {
      return new Response("Not Found", { status: 404 });
    }

    let fontBytes = this.cachedFontAssetBytes.get(fontFilename);
    if (!fontBytes) {
      const base64Payload = UI_FONT_ASSETS_BASE64[fontFilename];
      const binaryString = atob(base64Payload);
      const binaryLength = binaryString.length;
      const decodedBytes = new Uint8Array(binaryLength);
      for (let index = 0; index < binaryLength; index++) {
        decodedBytes[index] = binaryString.charCodeAt(index);
      }
      this.cachedFontAssetBytes.set(fontFilename, decodedBytes);
      fontBytes = decodedBytes;
    }

    return new Response(fontBytes, {
      status: 200,
      headers: {
        "Content-Type": UI_FONT_MIME_TYPE,
        "Cache-Control": UI_FONT_CACHE_CONTROL_HEADER,
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  /**
   * @description Handles GET / landing page requests when accessed via browser or web crawler with Accept: text/html.
   * Serves the pre-rendered Vue 3 + DaisyUI HTML landing page linking to icon assets, health probe, and Skills Admin Console.
   * @param requestUrl Parsed request URL containing origin.
   * @returns HTTP 200 Response with HTML content.
   */
  public handleLandingPage(requestUrl: URL): Response {
    const html = applyTemplateReplacements(LANDING_PAGE_STATIC_HTML_TEMPLATE, {
      [UI_TEMPLATE_TOKENS.REQUEST_ORIGIN]: escapeHtml(requestUrl.origin),
    });

    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
}
