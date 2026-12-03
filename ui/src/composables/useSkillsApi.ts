import type { AdminSkillDetail, AdminSkillSummary, AdminSkillUpsertPayload, SkillsAdminBootstrapConfig } from "../types/skills-admin.types";

/**
 * @description Response payload returned by `GET /api/admin/skills`.
 */
export interface ListSkillsApiResponse {
  /**
   * @description Verified administrator email address.
   */
  authenticatedEmail: string;

  /**
   * @description Whether loopback local dev bypass is active.
   */
  isLocalDevBypass: boolean;

  /**
   * @description List of stored skill summaries.
   */
  skills: AdminSkillSummary[];
}

/**
 * @description Response payload returned by `GET /api/admin/skills/:slug` and `PUT /api/admin/skills/:slug`.
 */
export interface SkillDetailApiResponse {
  /**
   * @description Full skill record including file contents.
   */
  skill: AdminSkillDetail;
}

/**
 * @description Typed client interface for the Cloudflare Access-protected `/api/admin/skills` endpoints.
 */
export interface SkillsAdminApiClient {
  /**
   * @description Fetches all dynamic skill summaries stored in D1.
   * @returns Promise resolving to the skill list payload.
   * @throws Error if the HTTP request fails.
   */
  listSkills: () => Promise<ListSkillsApiResponse>;

  /**
   * @description Fetches full detail including file contents for a single skill slug.
   * @param slug Skill slug identifier.
   * @returns Promise resolving to the full skill detail record.
   * @throws Error if the skill is missing or the request fails.
   */
  getSkillDetail: (slug: string) => Promise<AdminSkillDetail>;

  /**
   * @description Creates or updates a skill bundle in D1 via `PUT /api/admin/skills/:slug`.
   * @param payload Complete skill upsert payload.
   * @returns Promise resolving to the persisted skill detail record.
   * @throws Error if validation fails or the server returns an error status.
   */
  saveSkill: (payload: AdminSkillUpsertPayload) => Promise<AdminSkillDetail>;

  /**
   * @description Toggles the `enabled` status of a stored skill via `PATCH /api/admin/skills/:slug/enabled`.
   * @param slug Target skill slug identifier.
   * @param enabled Desired enabled boolean state.
   * @returns Promise resolving once the update completes.
   * @throws Error if the update fails.
   */
  setSkillEnabled: (slug: string, enabled: boolean) => Promise<void>;

  /**
   * @description Deletes a stored skill from D1 via `DELETE /api/admin/skills/:slug`.
   * @param slug Target skill slug identifier.
   * @returns Promise resolving once deletion completes.
   * @throws Error if deletion fails.
   */
  deleteSkill: (slug: string) => Promise<void>;
}

/**
 * @description Creates a CSRF-aware fetch client bound to the Skills Admin bootstrap configuration.
 * @param bootstrapConfig Runtime configuration parsed from `#skills-admin-bootstrap`.
 * @returns Strongly typed `SkillsAdminApiClient` instance.
 */
export function createSkillsAdminApiClient(bootstrapConfig: SkillsAdminBootstrapConfig): SkillsAdminApiClient {
  /**
   * @description Executes a fetch request with mandatory anti-CSRF header and JSON error unwrapping.
   * @param path Request path relative to origin.
   * @param requestInit Optional fetch RequestInit options.
   * @returns Promise resolving to the decoded JSON response body.
   * @throws Error with server-supplied `error` field or HTTP status description.
   */
  async function requestJson<TResponse>(path: string, requestInit: RequestInit = {}): Promise<TResponse> {
    const requestHeaders = new Headers(requestInit.headers);
    requestHeaders.set(bootstrapConfig.csrfHeaderName, bootstrapConfig.csrfHeaderValue);
    if (requestInit.body && !requestHeaders.has("Content-Type")) {
      requestHeaders.set("Content-Type", "application/json");
    }

    const response = await fetch(path, {
      ...requestInit,
      headers: requestHeaders,
    });

    const responsePayload = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      throw new Error(responsePayload.error ?? `Request failed with HTTP ${response.status}`);
    }

    return responsePayload as TResponse;
  }

  return {
    listSkills(): Promise<ListSkillsApiResponse> {
      return requestJson<ListSkillsApiResponse>(bootstrapConfig.apiBase);
    },

    async getSkillDetail(slug: string): Promise<AdminSkillDetail> {
      const response = await requestJson<SkillDetailApiResponse>(`${bootstrapConfig.apiBase}/${encodeURIComponent(slug)}`);
      return response.skill;
    },

    async saveSkill(payload: AdminSkillUpsertPayload): Promise<AdminSkillDetail> {
      const response = await requestJson<SkillDetailApiResponse>(`${bootstrapConfig.apiBase}/${encodeURIComponent(payload.slug)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      return response.skill;
    },

    async setSkillEnabled(slug: string, enabled: boolean): Promise<void> {
      await requestJson(`${bootstrapConfig.apiBase}/${encodeURIComponent(slug)}/enabled`, {
        method: "PATCH",
        body: JSON.stringify({ enabled }),
      });
    },

    async deleteSkill(slug: string): Promise<void> {
      await requestJson(`${bootstrapConfig.apiBase}/${encodeURIComponent(slug)}`, {
        method: "DELETE",
      });
    },
  };
}
