import { SkillValidationError, type SkillManagementService } from "../../application/services/skill-management.service";
import type { CloudflareAccessIdentity, ICloudflareAccessVerifier } from "../../domain/contracts/cloudflare-access-verifier.contract";
import type { McpWorkerEnvironment } from "../../domain/models/environment.model";
import type { SkillFileUpsertInput, SkillPromptArgument, SkillUpsertInput } from "../../domain/models/skill.model";
import { escapeHtml } from "../../domain/services/html.util";
import { SKILL_ADMIN_CSRF_HEADER_NAME, SKILL_ADMIN_CSRF_HEADER_VALUE, SKILL_ADMIN_ROUTES, SKILL_ADMIN_SECURITY_HEADERS } from "../constants/skill-admin.constants";
import { UI_TEMPLATE_TOKENS } from "../constants/ui-template.constants";
import { ACCESS_DENIED_STATIC_HTML_TEMPLATE } from "../ui/generated/access-denied-static.generated";
import { SKILLS_ADMIN_SPA_HTML_TEMPLATE } from "../ui/generated/skills-admin-spa.generated";
import { applyTemplateReplacements, serializeSafeInlineJson } from "../ui/template-renderer.util";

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
   * @description Renders a pre-rendered Vue 3 + DaisyUI HTML access-denied error page for unauthenticated or unauthorized requests.
   * @param requestOrigin Request origin URL used for branding assets.
   * @param statusCode HTTP status code (`401`, `403`, or `503`).
   * @param reason Human-readable explanation of the failure.
   * @returns HTML Response.
   */
  private renderAccessDeniedPage(requestOrigin: string, statusCode: 401 | 403 | 503, reason: string): Response {
    const html = applyTemplateReplacements(ACCESS_DENIED_STATIC_HTML_TEMPLATE, {
      [UI_TEMPLATE_TOKENS.REQUEST_ORIGIN]: escapeHtml(requestOrigin),
      [UI_TEMPLATE_TOKENS.STATUS_CODE]: String(statusCode),
      [UI_TEMPLATE_TOKENS.REASON]: escapeHtml(reason),
    });

    return new Response(html, {
      status: statusCode,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...SKILL_ADMIN_SECURITY_HEADERS,
      },
    });
  }

  /**
   * @description Renders the self-contained Vue 3 + DaisyUI Skills Admin Console single-file SPA at `/admin/skills`.
   * @param requestOrigin Request origin URL used for branding assets.
   * @param identity Verified Cloudflare Access administrator identity.
   * @returns HTTP 200 HTML Response.
   */
  private renderAdminConsolePage(requestOrigin: string, identity: CloudflareAccessIdentity): Response {
    const authModeBadge = identity.isLocalDevBypass ? "Local Loopback Dev" : "Google via Cloudflare Access";
    const bootstrapJson = serializeSafeInlineJson({
      apiBase: SKILL_ADMIN_ROUTES.ADMIN_SKILLS_API_PREFIX,
      csrfHeaderName: SKILL_ADMIN_CSRF_HEADER_NAME,
      csrfHeaderValue: SKILL_ADMIN_CSRF_HEADER_VALUE,
      authenticatedEmail: identity.email,
      isLocalDevBypass: identity.isLocalDevBypass,
      authModeBadge,
      logoutPath: SKILL_ADMIN_ROUTES.CLOUDFLARE_ACCESS_LOGOUT_PATH,
      requestOrigin,
    });

    const html = applyTemplateReplacements(SKILLS_ADMIN_SPA_HTML_TEMPLATE, {
      [UI_TEMPLATE_TOKENS.REQUEST_ORIGIN]: escapeHtml(requestOrigin),
      [UI_TEMPLATE_TOKENS.ADMIN_BOOTSTRAP_JSON]: bootstrapJson,
      [UI_TEMPLATE_TOKENS.ADMIN_EMAIL_PREVIEW]: escapeHtml(identity.email),
      [UI_TEMPLATE_TOKENS.ADMIN_AUTH_BADGE_PREVIEW]: escapeHtml(authModeBadge),
      [UI_TEMPLATE_TOKENS.ADMIN_LOGOUT_PATH_PREVIEW]: escapeHtml(SKILL_ADMIN_ROUTES.CLOUDFLARE_ACCESS_LOGOUT_PATH),
    });

    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...SKILL_ADMIN_SECURITY_HEADERS,
      },
    });
  }
}
