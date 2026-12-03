import { LOGO_JPEG_BASE64, LOGO_PNG_BASE64 } from "../assets/logo.constant";

/**
 * @description Controller handling health checks, logo asset delivery, landing page, and CORS preflight negotiation.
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
   * @description Handles GET / landing page requests when accessed via browser or web crawler with Accept: text/html.
   * Serves an informative HTML landing page linking to the icon assets and API documentation.
   * @param requestUrl Parsed request URL containing origin.
   * @returns HTTP 200 Response with HTML content.
   */
  public handleLandingPage(requestUrl: URL): Response {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Azure DevOps MCP Server</title>
  <link rel="icon" type="image/png" href="${requestUrl.origin}/logo.png" />
  <link rel="icon" type="image/jpeg" href="${requestUrl.origin}/logo.jpg" />
  <link rel="apple-touch-icon" href="${requestUrl.origin}/logo.png" />
  <meta property="og:title" content="Azure DevOps MCP Server" />
  <meta property="og:description" content="Remote Model Context Protocol Server for Azure DevOps" />
  <meta property="og:image" content="${requestUrl.origin}/logo.png" />
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #0f172a; color: #f8fafc; }
    .card { background: #1e293b; border-radius: 16px; padding: 40px; text-align: center; max-width: 440px; box-shadow: 0 10px 25px rgba(0,0,0,0.5); }
    img { width: 128px; height: 128px; border-radius: 24px; box-shadow: 0 4px 12px rgba(0,0,0,0.3); margin-bottom: 20px; }
    h1 { font-size: 24px; margin: 0 0 8px 0; color: #38bdf8; }
    p { font-size: 14px; color: #94a3b8; margin: 0 0 24px 0; line-height: 1.5; }
    .badge { display: inline-block; background: #0369a1; color: #e0f2fe; padding: 6px 12px; border-radius: 9999px; font-size: 12px; font-weight: 600; }
    .admin-link { display: inline-block; margin-top: 16px; color: #7dd3fc; font-size: 13px; text-decoration: none; }
    .admin-link:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="card">
    <img src="${requestUrl.origin}/logo.png" alt="Azure DevOps MCP Logo" />
    <h1>Azure DevOps MCP</h1>
    <p>Remote Model Context Protocol (MCP) Server running on Cloudflare Workers.</p>
    <span class="badge">Online &amp; Ready</span>
    <div><a class="admin-link" href="/admin/skills">Skills Admin Console (Cloudflare Access) &rarr;</a></div>
  </div>
</body>
</html>`;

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
