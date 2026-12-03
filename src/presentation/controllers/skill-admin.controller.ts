import { SkillValidationError, type SkillManagementService } from "../../application/services/skill-management.service";
import type { CloudflareAccessIdentity, ICloudflareAccessVerifier } from "../../domain/contracts/cloudflare-access-verifier.contract";
import type { McpWorkerEnvironment } from "../../domain/models/environment.model";
import type { SkillFileUpsertInput, SkillPromptArgument, SkillUpsertInput } from "../../domain/models/skill.model";
import { escapeHtml } from "../../domain/services/html.util";
import { SKILL_ADMIN_CSRF_HEADER_NAME, SKILL_ADMIN_CSRF_HEADER_VALUE, SKILL_ADMIN_ROUTES, SKILL_ADMIN_SECURITY_HEADERS } from "../constants/skill-admin.constants";

/**
 * @description Presentation controller serving the Cloudflare Access-protected Skills Admin Console (`/admin/skills`)
 * and dynamic skill CRUD REST API (`/api/admin/skills`).
 */
export class SkillAdminController {
  /**
   * @description Initializes a new SkillAdminController instance.
   * @param skillManagementService Application service managing dynamic skills in Cloudflare D1.
   * @param cloudflareAccessVerifier Security verifier validating Google / Zero Trust Access JWTs.
   */
  public constructor(
    private readonly skillManagementService: SkillManagementService,
    private readonly cloudflareAccessVerifier: ICloudflareAccessVerifier,
  ) {}

  /**
   * @description Dispatches HTTP requests targeting `/admin`, `/admin/*`, or `/api/admin/*`,
   * enforcing Cloudflare Access authentication before executing any UI or API operation.
   * @param request Incoming HTTP request.
   * @param environment MCP Worker environment bindings.
   * @returns Promise resolving to the HTTP Response.
   */
  public async handleRequest(request: Request, environment: McpWorkerEnvironment): Promise<Response> {
    const requestUrl = new URL(request.url);
    const isApiRoute = requestUrl.pathname.startsWith(SKILL_ADMIN_ROUTES.ADMIN_SKILLS_API_PREFIX);

    const accessResult = await this.cloudflareAccessVerifier.verifyRequest(request, environment);
    if (!accessResult.authenticated) {
      if (isApiRoute) {
        return this.jsonResponse({ error: accessResult.reason }, accessResult.statusCode);
      }
      return this.renderAccessDeniedPage(requestUrl.origin, accessResult.statusCode, accessResult.reason);
    }

    if (requestUrl.pathname === SKILL_ADMIN_ROUTES.ADMIN_ROOT_PATH || requestUrl.pathname === `${SKILL_ADMIN_ROUTES.ADMIN_ROOT_PATH}/`) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: SKILL_ADMIN_ROUTES.ADMIN_SKILLS_PAGE_PATH,
          ...SKILL_ADMIN_SECURITY_HEADERS,
        },
      });
    }

    if (requestUrl.pathname === SKILL_ADMIN_ROUTES.ADMIN_SKILLS_PAGE_PATH && request.method === "GET") {
      return this.renderAdminConsolePage(requestUrl.origin, accessResult);
    }

    if (isApiRoute) {
      return this.handleApiRequest(request, requestUrl, accessResult);
    }

    return new Response("Not Found", {
      status: 404,
      headers: SKILL_ADMIN_SECURITY_HEADERS,
    });
  }

  /**
   * @description Handles authenticated JSON API requests under `/api/admin/skills`.
   * @param request Incoming HTTP request.
   * @param requestUrl Parsed request URL.
   * @param identity Verified Cloudflare Access administrator identity.
   * @returns Promise resolving to a JSON API HTTP Response.
   */
  private async handleApiRequest(request: Request, requestUrl: URL, identity: CloudflareAccessIdentity): Promise<Response> {
    const method = request.method.toUpperCase();
    const isMutatingMethod = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";

    if (isMutatingMethod) {
      const csrfRejection = this.validateMutationCsrfGuard(request, requestUrl);
      if (csrfRejection) {
        return csrfRejection;
      }
    }

    const suffix = requestUrl.pathname.slice(SKILL_ADMIN_ROUTES.ADMIN_SKILLS_API_PREFIX.length);
    const normalizedSuffix = suffix.replace(/^\/+|\/+$/g, "");

    if (normalizedSuffix.length === 0) {
      if (method === "GET") {
        const skills = await this.skillManagementService.listAllSkills();
        return this.jsonResponse({
          authenticatedEmail: identity.email,
          isLocalDevBypass: identity.isLocalDevBypass,
          skills,
        });
      }

      if (method === "POST") {
        const parsedBody = await this.parseJsonBody(request);
        if (!parsedBody.ok) {
          return this.jsonResponse({ error: parsedBody.error }, 400);
        }

        const upsertInput = this.parseUpsertInput(parsedBody.value);
        if (!upsertInput.ok) {
          return this.jsonResponse({ error: upsertInput.error }, 400);
        }

        try {
          const savedSkill = await this.skillManagementService.saveSkill(upsertInput.value);
          return this.jsonResponse({ skill: savedSkill }, 201);
        } catch (error: unknown) {
          if (error instanceof SkillValidationError) {
            return this.jsonResponse({ error: error.message }, 400);
          }
          throw error;
        }
      }

      return this.jsonResponse({ error: "Method Not Allowed" }, 405);
    }

    const pathSegments = normalizedSuffix.split("/");
    let decodedSlug: string;
    try {
      decodedSlug = decodeURIComponent(pathSegments[0] ?? "");
    } catch {
      return this.jsonResponse({ error: "Invalid skill slug encoding." }, 400);
    }

    if (pathSegments.length === 2 && pathSegments[1] === "enabled" && method === "PATCH") {
      const parsedBody = await this.parseJsonBody(request);
      if (!parsedBody.ok) {
        return this.jsonResponse({ error: parsedBody.error }, 400);
      }

      const bodyRecord = parsedBody.value;
      if (typeof bodyRecord.enabled !== "boolean") {
        return this.jsonResponse({ error: "Request body must specify boolean 'enabled'." }, 400);
      }

      try {
        const updated = await this.skillManagementService.setSkillEnabled(decodedSlug, bodyRecord.enabled);
        if (!updated) {
          return this.jsonResponse({ error: `Skill '${decodedSlug}' not found.` }, 404);
        }
        return this.jsonResponse({ slug: decodedSlug, enabled: bodyRecord.enabled });
      } catch (error: unknown) {
        if (error instanceof SkillValidationError) {
          return this.jsonResponse({ error: error.message }, 400);
        }
        throw error;
      }
    }

    if (pathSegments.length === 1) {
      if (method === "GET") {
        try {
          const skillDetail = await this.skillManagementService.getSkillDetail(decodedSlug);
          if (!skillDetail) {
            return this.jsonResponse({ error: `Skill '${decodedSlug}' not found.` }, 404);
          }
          return this.jsonResponse({ skill: skillDetail });
        } catch (error: unknown) {
          if (error instanceof SkillValidationError) {
            return this.jsonResponse({ error: error.message }, 400);
          }
          throw error;
        }
      }

      if (method === "PUT") {
        const parsedBody = await this.parseJsonBody(request);
        if (!parsedBody.ok) {
          return this.jsonResponse({ error: parsedBody.error }, 400);
        }

        const upsertInput = this.parseUpsertInput(parsedBody.value, decodedSlug);
        if (!upsertInput.ok) {
          return this.jsonResponse({ error: upsertInput.error }, 400);
        }

        try {
          const savedSkill = await this.skillManagementService.saveSkill(upsertInput.value);
          return this.jsonResponse({ skill: savedSkill });
        } catch (error: unknown) {
          if (error instanceof SkillValidationError) {
            return this.jsonResponse({ error: error.message }, 400);
          }
          throw error;
        }
      }

      if (method === "DELETE") {
        try {
          const deleted = await this.skillManagementService.deleteSkill(decodedSlug);
          if (!deleted) {
            return this.jsonResponse({ error: `Skill '${decodedSlug}' not found.` }, 404);
          }
          return this.jsonResponse({ deleted: true, slug: decodedSlug });
        } catch (error: unknown) {
          if (error instanceof SkillValidationError) {
            return this.jsonResponse({ error: error.message }, 400);
          }
          throw error;
        }
      }

      return this.jsonResponse({ error: "Method Not Allowed" }, 405);
    }

    return this.jsonResponse({ error: "Not Found" }, 404);
  }

  /**
   * @description Enforces same-origin `Origin` (when sent by browsers) and the custom `X-Requested-With: fetch`
   * anti-CSRF header on all mutating Admin API requests.
   * @param request Incoming mutating HTTP request.
   * @param requestUrl Parsed request URL.
   * @returns HTTP 403 JSON Response if CSRF check fails, or `null` when valid.
   */
  private validateMutationCsrfGuard(request: Request, requestUrl: URL): Response | null {
    const originHeader = request.headers.get("origin");
    if (originHeader && originHeader !== requestUrl.origin) {
      return this.jsonResponse({ error: "Cross-origin admin mutations are forbidden." }, 403);
    }

    const csrfHeader = request.headers.get(SKILL_ADMIN_CSRF_HEADER_NAME)?.trim().toLowerCase();
    if (csrfHeader !== SKILL_ADMIN_CSRF_HEADER_VALUE) {
      return this.jsonResponse({ error: `Missing or invalid '${SKILL_ADMIN_CSRF_HEADER_NAME}: ${SKILL_ADMIN_CSRF_HEADER_VALUE}' header.` }, 403);
    }

    return null;
  }

  /**
   * @description Parses an inbound JSON object request body safely.
   * @param request Incoming HTTP request.
   * @returns Parsed record or error description.
   */
  private async parseJsonBody(request: Request): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; error: string }> {
    try {
      const rawValue = (await request.json()) as unknown;
      if (typeof rawValue !== "object" || rawValue === null || Array.isArray(rawValue)) {
        return { ok: false, error: "Request body must be a JSON object." };
      }
      return { ok: true, value: rawValue as Record<string, unknown> };
    } catch {
      return { ok: false, error: "Invalid JSON request body." };
    }
  }

  /**
   * @description Normalizes an untyped JSON object into a strongly typed `SkillUpsertInput`.
   * @param payload Parsed JSON object body.
   * @param forcedSlug Optional route slug overriding or defaulting `payload.slug`.
   * @returns Validated `SkillUpsertInput` or error message.
   */
  private parseUpsertInput(payload: Record<string, unknown>, forcedSlug?: string): { ok: true; value: SkillUpsertInput } | { ok: false; error: string } {
    const rawSlug = forcedSlug ?? (typeof payload.slug === "string" ? payload.slug : "");
    if (forcedSlug && typeof payload.slug === "string" && payload.slug.trim().length > 0 && payload.slug.trim() !== forcedSlug) {
      return { ok: false, error: `Body slug '${payload.slug}' does not match route slug '${forcedSlug}'.` };
    }

    if (!Array.isArray(payload.files)) {
      return { ok: false, error: "Field 'files' must be an array of { relativePath, content, mimeType? }." };
    }

    const files: SkillFileUpsertInput[] = [];
    for (const rawFile of payload.files) {
      if (typeof rawFile !== "object" || rawFile === null || Array.isArray(rawFile)) {
        return { ok: false, error: "Every entry in 'files' must be an object." };
      }
      const fileRecord = rawFile as Record<string, unknown>;
      if (typeof fileRecord.relativePath !== "string" || typeof fileRecord.content !== "string") {
        return { ok: false, error: "Each file entry must provide string 'relativePath' and 'content'." };
      }
      files.push({
        relativePath: fileRecord.relativePath,
        content: fileRecord.content,
        ...(typeof fileRecord.mimeType === "string" ? { mimeType: fileRecord.mimeType } : {}),
      });
    }

    const promptArguments: SkillPromptArgument[] = [];
    if (payload.promptArguments !== undefined) {
      if (!Array.isArray(payload.promptArguments)) {
        return { ok: false, error: "Field 'promptArguments' must be an array when provided." };
      }
      for (const rawArgument of payload.promptArguments) {
        if (typeof rawArgument !== "object" || rawArgument === null || Array.isArray(rawArgument)) {
          return { ok: false, error: "Each entry in 'promptArguments' must be an object." };
        }
        const argumentRecord = rawArgument as Record<string, unknown>;
        if (typeof argumentRecord.name !== "string") {
          return { ok: false, error: "Each prompt argument must include string 'name'." };
        }
        promptArguments.push({
          name: argumentRecord.name,
          ...(typeof argumentRecord.description === "string" ? { description: argumentRecord.description } : {}),
          required: Boolean(argumentRecord.required),
        });
      }
    }

    return {
      ok: true,
      value: {
        slug: rawSlug,
        ...(typeof payload.enabled === "boolean" ? { enabled: payload.enabled } : {}),
        ...(typeof payload.promptName === "string" || payload.promptName === null ? { promptName: payload.promptName } : {}),
        ...(typeof payload.promptTitle === "string" || payload.promptTitle === null ? { promptTitle: payload.promptTitle } : {}),
        ...(typeof payload.promptDescription === "string" || payload.promptDescription === null ? { promptDescription: payload.promptDescription } : {}),
        ...(payload.promptArguments !== undefined ? { promptArguments } : {}),
        files,
      },
    };
  }

  /**
   * @description Builds a JSON HTTP response carrying strict Admin Console security headers.
   * @param body Serializable response body.
   * @param status HTTP status code (defaults to 200).
   * @returns HTTP Response.
   */
  private jsonResponse(body: unknown, status = 200): Response {
    return Response.json(body, {
      status,
      headers: SKILL_ADMIN_SECURITY_HEADERS,
    });
  }

  /**
   * @description Renders a styled HTML access-denied error page for unauthenticated or unauthorized browser requests.
   * @param requestOrigin Request origin URL used for branding assets.
   * @param statusCode HTTP status code (`401`, `403`, or `503`).
   * @param reason Human-readable explanation of the failure.
   * @returns HTML Response.
   */
  private renderAccessDeniedPage(requestOrigin: string, statusCode: 401 | 403 | 503, reason: string): Response {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Access Denied - Azure DevOps MCP Skills Admin</title>
  <link rel="icon" type="image/png" href="${escapeHtml(requestOrigin)}/logo.png" />
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #0f172a; color: #f8fafc; padding: 16px; }
    .card { background: #1e293b; border-radius: 16px; padding: 32px; max-width: 480px; width: 100%; text-align: center; box-shadow: 0 10px 25px rgba(0,0,0,0.5); border: 1px solid #334155; }
    h1 { font-size: 20px; margin: 0 0 12px 0; color: #f87171; }
    p { font-size: 14px; color: #cbd5e1; margin: 0 0 16px 0; line-height: 1.5; }
    code { background: #0f172a; padding: 2px 6px; border-radius: 6px; color: #38bdf8; font-size: 12px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Skills Admin Access Denied (${statusCode})</h1>
    <p>${escapeHtml(reason)}</p>
    <p>Protect <code>/admin/*</code> and <code>/api/admin/*</code> behind a Cloudflare Zero Trust Access Application with Google Identity Provider.</p>
  </div>
</body>
</html>`;

    return new Response(html, {
      status: statusCode,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...SKILL_ADMIN_SECURITY_HEADERS,
      },
    });
  }

  /**
   * @description Renders the self-contained dark-slate Skills Admin Console web application at `/admin/skills`.
   * @param requestOrigin Request origin URL used for branding assets.
   * @param identity Verified Cloudflare Access administrator identity.
   * @returns HTTP 200 HTML Response.
   */
  private renderAdminConsolePage(requestOrigin: string, identity: CloudflareAccessIdentity): Response {
    const authModeBadge = identity.isLocalDevBypass ? "Local Loopback Dev" : "Google via Cloudflare Access";
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Skills Admin Console - Azure DevOps MCP</title>
  <link rel="icon" type="image/png" href="${escapeHtml(requestOrigin)}/logo.png" />
  <style>
    :root { --bg: #0f172a; --panel: #1e293b; --border: #334155; --text: #f8fafc; --muted: #94a3b8; --accent: #38bdf8; --accent-strong: #0284c7; --danger: #ef4444; --success: #10b981; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; background: var(--bg); color: var(--text); min-height: 100vh; }
    header { background: var(--panel); border-bottom: 1px solid var(--border); padding: 14px 24px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
    .brand { display: flex; align-items: center; gap: 12px; }
    .brand img { width: 36px; height: 36px; border-radius: 8px; }
    .brand h1 { font-size: 18px; margin: 0; color: var(--accent); }
    .brand span { font-size: 12px; color: var(--muted); display: block; }
    .user-bar { display: flex; align-items: center; gap: 10px; font-size: 13px; }
    .pill { background: #0f172a; border: 1px solid var(--border); padding: 5px 10px; border-radius: 999px; color: #e2e8f0; }
    .pill.ok { border-color: #065f46; background: #064e3b; color: #a7f3d0; }
    .container { max-width: 1280px; margin: 0 auto; padding: 24px; display: grid; grid-template-columns: 360px 1fr; gap: 20px; }
    @media (max-width: 960px) { .container { grid-template-columns: 1fr; } }
    .card { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 18px; }
    .card-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 14px; }
    .card-header h2 { font-size: 15px; margin: 0; color: #e2e8f0; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
    button, .btn-link { background: #334155; color: var(--text); border: 1px solid transparent; border-radius: 8px; padding: 7px 12px; font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; }
    button.primary { background: var(--accent-strong); }
    button.danger { background: #7f1d1d; color: #fecaca; }
    button.small { padding: 4px 8px; font-size: 12px; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .skill-list { display: flex; flex-direction: column; gap: 10px; }
    .skill-item { background: #0f172a; border: 1px solid var(--border); border-radius: 10px; padding: 12px; }
    .skill-item.active { border-color: var(--accent); }
    .skill-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
    .skill-title { font-weight: 600; font-size: 14px; color: #f1f5f9; }
    .skill-meta { font-size: 12px; color: var(--muted); margin-top: 4px; word-break: break-all; }
    .skill-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    .field { margin-bottom: 14px; }
    .field label { display: block; font-size: 12px; font-weight: 600; color: #cbd5e1; margin-bottom: 5px; }
    input[type="text"], textarea { width: 100%; background: #0f172a; color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; font-size: 13px; font-family: inherit; }
    textarea.mono, input.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    @media (max-width: 640px) { .grid-2 { grid-template-columns: 1fr; } }
    .file-card { background: #0f172a; border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 12px; }
    .file-card-head { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
    .banner { padding: 10px 12px; border-radius: 8px; font-size: 13px; margin-bottom: 14px; display: none; }
    .banner.show { display: block; }
    .banner.error { background: #450a0a; border: 1px solid #991b1b; color: #fecaca; }
    .banner.success { background: #064e3b; border: 1px solid #047857; color: #a7f3d0; }
    .checkbox-row { display: flex; align-items: center; gap: 8px; font-size: 13px; margin-bottom: 12px; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <img src="${escapeHtml(requestOrigin)}/logo.png" alt="Azure DevOps MCP Logo" />
      <div>
        <h1>Skills Admin Console</h1>
        <span>Dynamic SEP-2640 Skills, skill:// Resources &amp; MCP Prompts (Cloudflare D1)</span>
      </div>
    </div>
    <div class="user-bar">
      <span class="pill ok">${escapeHtml(authModeBadge)}</span>
      <span class="pill">${escapeHtml(identity.email)}</span>
      <a class="btn-link" href="${escapeHtml(SKILL_ADMIN_ROUTES.CLOUDFLARE_ACCESS_LOGOUT_PATH)}">Sign out</a>
    </div>
  </header>

  <main class="container">
    <section class="card">
      <div class="card-header">
        <h2>Installed Skills</h2>
        <button id="newSkillBtn" type="button" class="primary small">+ New Skill</button>
      </div>
      <div class="toolbar">
        <button id="importBundleBtn" type="button">Import JSON Bundle</button>
        <button id="uploadFilesBtn" type="button">Upload .md Files</button>
        <input id="bundleFileInput" type="file" accept=".json" hidden />
        <input id="markdownFilesInput" type="file" multiple accept=".md,.txt,.json" hidden />
      </div>
      <div id="skillsList" class="skill-list">Loading skills...</div>
    </section>

    <section class="card">
      <div class="card-header">
        <h2 id="editorHeading">Create / Edit Skill</h2>
        <button id="exportJsonBtn" type="button" class="small">Export JSON</button>
      </div>
      <div id="statusBanner" class="banner"></div>

      <form id="skillEditorForm">
        <div class="grid-2">
          <div class="field">
            <label for="slugInput">Skill Slug (must match SKILL.md frontmatter name)</label>
            <input id="slugInput" type="text" class="mono" placeholder="azure-devops-pr-reviewer" required />
          </div>
          <div class="field">
            <label for="promptNameInput">Optional MCP Prompt Name (slash command)</label>
            <input id="promptNameInput" type="text" class="mono" placeholder="review_pull_request" />
          </div>
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="promptTitleInput">Optional Prompt Title</label>
            <input id="promptTitleInput" type="text" placeholder="Review Azure DevOps Pull Request" />
          </div>
          <div class="field">
            <label for="promptDescriptionInput">Optional Prompt Description</label>
            <input id="promptDescriptionInput" type="text" placeholder="Perform 100% remote peer PR review via MCP tools." />
          </div>
        </div>

        <div class="field">
          <label for="promptArgumentsInput">Prompt Arguments JSON (array of { name, description, required })</label>
          <textarea id="promptArgumentsInput" class="mono" rows="3">[]</textarea>
        </div>

        <label class="checkbox-row">
          <input id="enabledInput" type="checkbox" checked />
          <span>Enabled on <code>/mcp</code> (exposed via SEP-2640 <code>skills/list</code>, <code>resources/list</code>, and <code>prompts/list</code>)</span>
        </label>

        <div class="card-header">
          <h2>Skill Files (<code>SKILL.md</code> required)</h2>
          <button id="addFileBtn" type="button" class="small">+ Add File</button>
        </div>
        <div id="filesContainer"></div>

        <div class="toolbar">
          <button id="saveSkillBtn" type="submit" class="primary">Save Skill to D1</button>
        </div>
      </form>
    </section>
  </main>

  <script>
    const API_BASE = ${JSON.stringify(SKILL_ADMIN_ROUTES.ADMIN_SKILLS_API_PREFIX)};
    const CSRF_HEADER = ${JSON.stringify(SKILL_ADMIN_CSRF_HEADER_NAME)};
    const CSRF_VALUE = ${JSON.stringify(SKILL_ADMIN_CSRF_HEADER_VALUE)};
    const DEFAULT_SKILL_MD = "---\\nname: my-custom-skill\\ndescription: Describe when and how the agent should use this skill.\\n---\\n\\n# My Custom Skill\\n\\n## Instructions\\n1. Use Azure DevOps MCP tools.\\n";

    let currentSkills = [];
    let activeSlug = null;
    let editorFiles = [{ relativePath: "SKILL.md", content: DEFAULT_SKILL_MD }];

    const skillsListEl = document.getElementById("skillsList");
    const statusBannerEl = document.getElementById("statusBanner");
    const filesContainerEl = document.getElementById("filesContainer");
    const slugInputEl = document.getElementById("slugInput");
    const promptNameInputEl = document.getElementById("promptNameInput");
    const promptTitleInputEl = document.getElementById("promptTitleInput");
    const promptDescriptionInputEl = document.getElementById("promptDescriptionInput");
    const promptArgumentsInputEl = document.getElementById("promptArgumentsInput");
    const enabledInputEl = document.getElementById("enabledInput");

    function showBanner(type, message) {
      statusBannerEl.className = "banner show " + type;
      statusBannerEl.textContent = message;
    }

    function clearBanner() {
      statusBannerEl.className = "banner";
      statusBannerEl.textContent = "";
    }

    async function apiFetch(path, options = {}) {
      const headers = new Headers(options.headers || {});
      headers.set(CSRF_HEADER, CSRF_VALUE);
      if (options.body && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      const response = await fetch(path, { ...options, headers });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || "Request failed with HTTP " + response.status);
      }
      return data;
    }

    function renderFilesEditor() {
      filesContainerEl.innerHTML = "";
      editorFiles.forEach((fileEntry, index) => {
        const card = document.createElement("div");
        card.className = "file-card";

        const head = document.createElement("div");
        head.className = "file-card-head";

        const pathInput = document.createElement("input");
        pathInput.type = "text";
        pathInput.className = "mono";
        pathInput.value = fileEntry.relativePath;
        pathInput.placeholder = "references/checklist.md";
        pathInput.addEventListener("input", () => {
          editorFiles[index].relativePath = pathInput.value;
        });

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "danger small";
        removeBtn.textContent = "Remove";
        removeBtn.disabled = editorFiles.length <= 1;
        removeBtn.addEventListener("click", () => {
          editorFiles.splice(index, 1);
          renderFilesEditor();
        });

        head.appendChild(pathInput);
        head.appendChild(removeBtn);

        const contentArea = document.createElement("textarea");
        contentArea.className = "mono";
        contentArea.rows = fileEntry.relativePath === "SKILL.md" ? 14 : 8;
        contentArea.value = fileEntry.content;
        contentArea.addEventListener("input", () => {
          editorFiles[index].content = contentArea.value;
        });

        card.appendChild(head);
        card.appendChild(contentArea);
        filesContainerEl.appendChild(card);
      });
    }

    function loadIntoEditor(skillDetail) {
      activeSlug = skillDetail.slug;
      slugInputEl.value = skillDetail.slug;
      promptNameInputEl.value = skillDetail.promptName || "";
      promptTitleInputEl.value = skillDetail.promptTitle || "";
      promptDescriptionInputEl.value = skillDetail.promptDescription || "";
      promptArgumentsInputEl.value = JSON.stringify(skillDetail.promptArguments || [], null, 2);
      enabledInputEl.checked = skillDetail.enabled !== false;
      editorFiles = (skillDetail.files || []).map((f) => ({ relativePath: f.relativePath, content: f.content }));
      if (editorFiles.length === 0) {
        editorFiles = [{ relativePath: "SKILL.md", content: DEFAULT_SKILL_MD }];
      }
      renderFilesEditor();
      renderSkillsList();
    }

    function resetEditor() {
      activeSlug = null;
      slugInputEl.value = "";
      promptNameInputEl.value = "";
      promptTitleInputEl.value = "";
      promptDescriptionInputEl.value = "";
      promptArgumentsInputEl.value = "[]";
      enabledInputEl.checked = true;
      editorFiles = [{ relativePath: "SKILL.md", content: DEFAULT_SKILL_MD }];
      renderFilesEditor();
      renderSkillsList();
    }

    function renderSkillsList() {
      skillsListEl.innerHTML = "";
      if (currentSkills.length === 0) {
        skillsListEl.textContent = "No dynamic skills stored in D1 yet. Click '+ New Skill' or 'Import JSON Bundle'.";
        return;
      }

      currentSkills.forEach((skill) => {
        const item = document.createElement("div");
        item.className = "skill-item" + (skill.slug === activeSlug ? " active" : "");

        const top = document.createElement("div");
        top.className = "skill-top";

        const titleWrap = document.createElement("div");
        const title = document.createElement("div");
        title.className = "skill-title";
        title.textContent = skill.name;
        const uriMeta = document.createElement("div");
        uriMeta.className = "skill-meta";
        uriMeta.textContent = "skill://" + skill.slug + "/SKILL.md · " + (skill.files || []).length + " file(s)" + (skill.promptName ? " · prompt: /" + skill.promptName : "");
        titleWrap.appendChild(title);
        titleWrap.appendChild(uriMeta);

        const statusBadge = document.createElement("span");
        statusBadge.className = "pill" + (skill.enabled ? " ok" : "");
        statusBadge.textContent = skill.enabled ? "Enabled" : "Disabled";

        top.appendChild(titleWrap);
        top.appendChild(statusBadge);

        const desc = document.createElement("div");
        desc.className = "skill-meta";
        desc.textContent = skill.description;

        const actions = document.createElement("div");
        actions.className = "skill-actions";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "small";
        editBtn.textContent = "Edit";
        editBtn.addEventListener("click", async () => {
          clearBanner();
          try {
            const detail = await apiFetch(API_BASE + "/" + encodeURIComponent(skill.slug));
            loadIntoEditor(detail.skill);
          } catch (error) {
            showBanner("error", error.message);
          }
        });

        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "small";
        toggleBtn.textContent = skill.enabled ? "Disable" : "Enable";
        toggleBtn.addEventListener("click", async () => {
          clearBanner();
          try {
            await apiFetch(API_BASE + "/" + encodeURIComponent(skill.slug) + "/enabled", {
              method: "PATCH",
              body: JSON.stringify({ enabled: !skill.enabled }),
            });
            await refreshSkills();
            showBanner("success", "Updated skill '" + skill.slug + "' status.");
          } catch (error) {
            showBanner("error", error.message);
          }
        });

        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "danger small";
        deleteBtn.textContent = "Delete";
        deleteBtn.addEventListener("click", async () => {
          if (!confirm("Delete skill '" + skill.slug + "' from D1?")) return;
          clearBanner();
          try {
            await apiFetch(API_BASE + "/" + encodeURIComponent(skill.slug), { method: "DELETE" });
            if (activeSlug === skill.slug) resetEditor();
            await refreshSkills();
            showBanner("success", "Deleted skill '" + skill.slug + "'.");
          } catch (error) {
            showBanner("error", error.message);
          }
        });

        actions.appendChild(editBtn);
        actions.appendChild(toggleBtn);
        actions.appendChild(deleteBtn);

        item.appendChild(top);
        item.appendChild(desc);
        item.appendChild(actions);
        skillsListEl.appendChild(item);
      });
    }

    async function refreshSkills() {
      try {
        const data = await apiFetch(API_BASE);
        currentSkills = data.skills || [];
        renderSkillsList();
      } catch (error) {
        skillsListEl.textContent = "Failed to load skills: " + error.message;
      }
    }

    document.getElementById("newSkillBtn").addEventListener("click", () => {
      clearBanner();
      resetEditor();
    });

    document.getElementById("addFileBtn").addEventListener("click", () => {
      editorFiles.push({ relativePath: "references/notes.md", content: "" });
      renderFilesEditor();
    });

    document.getElementById("importBundleBtn").addEventListener("click", () => {
      document.getElementById("bundleFileInput").click();
    });

    document.getElementById("bundleFileInput").addEventListener("change", async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      clearBanner();
      try {
        const parsed = JSON.parse(await file.text());
        loadIntoEditor(parsed);
        showBanner("success", "Loaded bundle '" + (parsed.slug || file.name) + "' into editor. Click 'Save Skill to D1' to publish.");
      } catch (error) {
        showBanner("error", "Invalid JSON bundle: " + error.message);
      }
      event.target.value = "";
    });

    document.getElementById("uploadFilesBtn").addEventListener("click", () => {
      document.getElementById("markdownFilesInput").click();
    });

    document.getElementById("markdownFilesInput").addEventListener("change", async (event) => {
      const selected = Array.from(event.target.files || []);
      if (selected.length === 0) return;
      clearBanner();
      const loaded = [];
      for (const file of selected) {
        const rel = file.name === "SKILL.md" ? "SKILL.md" : "references/" + file.name;
        loaded.push({ relativePath: rel, content: await file.text() });
      }
      editorFiles = loaded;
      renderFilesEditor();
      showBanner("success", "Loaded " + loaded.length + " file(s) into editor.");
      event.target.value = "";
    });

    document.getElementById("exportJsonBtn").addEventListener("click", () => {
      let parsedArgs = [];
      try {
        parsedArgs = JSON.parse(promptArgumentsInputEl.value || "[]");
      } catch {}
      const bundle = {
        slug: slugInputEl.value.trim(),
        enabled: enabledInputEl.checked,
        promptName: promptNameInputEl.value.trim() || null,
        promptTitle: promptTitleInputEl.value.trim() || null,
        promptDescription: promptDescriptionInputEl.value.trim() || null,
        promptArguments: parsedArgs,
        files: editorFiles,
      };
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = (bundle.slug || "skill") + ".bundle.json";
      anchor.click();
      URL.revokeObjectURL(url);
    });

    document.getElementById("skillEditorForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      clearBanner();
      let parsedArgs = [];
      try {
        parsedArgs = JSON.parse(promptArgumentsInputEl.value || "[]");
      } catch (error) {
        showBanner("error", "Invalid Prompt Arguments JSON: " + error.message);
        return;
      }

      const payload = {
        slug: slugInputEl.value.trim(),
        enabled: enabledInputEl.checked,
        promptName: promptNameInputEl.value.trim() || null,
        promptTitle: promptTitleInputEl.value.trim() || null,
        promptDescription: promptDescriptionInputEl.value.trim() || null,
        promptArguments: parsedArgs,
        files: editorFiles,
      };

      try {
        const result = await apiFetch(API_BASE + "/" + encodeURIComponent(payload.slug), {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        loadIntoEditor(result.skill);
        await refreshSkills();
        showBanner("success", "Saved skill '" + result.skill.slug + "' to D1. Immediately live on /mcp.");
      } catch (error) {
        showBanner("error", error.message);
      }
    });

    renderFilesEditor();
    refreshSkills();
  </script>
</body>
</html>`;

    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...SKILL_ADMIN_SECURITY_HEADERS,
      },
    });
  }
}
