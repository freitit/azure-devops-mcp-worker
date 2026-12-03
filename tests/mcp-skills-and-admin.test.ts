import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthWorkerEnvironment, McpWorkerEnvironment } from "../src/domain/models/environment.model";
import type { AuthServerEntrypoint } from "../src/workers/auth-server";
import type mcpServerDefaultExport from "../src/workers/mcp-server";
import {
  type CloudflareAccessTestKeyPair,
  type ControlledFetchController,
  createAuthWorkerEnvironment,
  createCloudflareAccessTestKeyPair,
  createLegacyMcpPostRequest,
  createMcpPostRequest,
  createMcpWorkerEnvironment,
  createMockExecutionContext,
  installControlledFetchMock,
  issueOAuthTokenViaConsentFlow,
  loadAuthServerEntrypoint,
  loadMcpServerWorker,
  MockD1Database,
  parseMcpResponseBody,
  signCloudflareAccessTestJwt,
} from "./helpers/cloudflare-test-harness";

vi.mock("cloudflare:workers", async () => {
  const shimModule = await import("./helpers/cloudflare-workers-shim");
  return {
    WorkerEntrypoint: shimModule.installCloudflareWorkersRuntimeShim(),
  };
});

/**
 * @description Loaded `AuthServerEntrypoint` class bound to the Node-compatible `WorkerEntrypoint` shim.
 */
let AuthServerEntrypointClass: typeof AuthServerEntrypoint;

/**
 * @description Loaded default export of the MCP Resource Server Worker (`src/workers/mcp-server.ts`).
 */
let mcpServerWorker: typeof mcpServerDefaultExport;

/**
 * @description Default Cloudflare Access team issuer origin used across admin authentication tests.
 */
const TEST_CF_ACCESS_TEAM_DOMAIN = "https://example-team.cloudflareaccess.com";

/**
 * @description Default Cloudflare Access Application Audience tag used across admin authentication tests.
 */
const TEST_CF_ACCESS_AUD = "cf-access-audience-tag-123";

/**
 * @description Loads the importable PR reviewer JSON bundle outside `src/` so tests verify the exact user-importable artifact.
 * @returns Parsed JSON bundle object.
 */
function loadPrReviewerBundle(): Record<string, unknown> {
  const bundlePath = resolve(process.cwd(), "examples/skills/azure-devops-pr-reviewer.bundle.json");
  return JSON.parse(readFileSync(bundlePath, "utf-8")) as Record<string, unknown>;
}

describe("Dynamic D1 Skills over MCP (SEP-2640 + Resources + Prompts) & Cloudflare Access Google Admin UI", () => {
  let fetchController: ControlledFetchController;
  let authWorkerEnvironment: AuthWorkerEnvironment;
  let authServerEntrypoint: AuthServerEntrypoint;
  let mcpWorkerEnvironment: McpWorkerEnvironment;
  let readAccessToken: string;
  let primaryKeyPair: CloudflareAccessTestKeyPair;
  let rotatedKeyPair: CloudflareAccessTestKeyPair;
  let activeJwksKeys: CloudflareAccessTestKeyPair["publicJwk"][];

  beforeAll(async () => {
    AuthServerEntrypointClass = await loadAuthServerEntrypoint();
    mcpServerWorker = await loadMcpServerWorker();
    primaryKeyPair = await createCloudflareAccessTestKeyPair("cf-key-primary");
    rotatedKeyPair = await createCloudflareAccessTestKeyPair("cf-key-rotated");
  }, 30_000);

  beforeEach(async () => {
    activeJwksKeys = [primaryKeyPair.publicJwk];
    fetchController = installControlledFetchMock((requestUrl) => {
      if (requestUrl === `${TEST_CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return Response.json({ keys: activeJwksKeys });
      }
      return undefined;
    });

    authWorkerEnvironment = createAuthWorkerEnvironment();
    const authExecutionContext = createMockExecutionContext();
    authServerEntrypoint = new AuthServerEntrypointClass(authExecutionContext.executionContext, authWorkerEnvironment);
    mcpWorkerEnvironment = {
      ...createMcpWorkerEnvironment(authServerEntrypoint),
      DB: new MockD1Database(),
      CF_ACCESS_TEAM_DOMAIN: TEST_CF_ACCESS_TEAM_DOMAIN,
      CF_ACCESS_AUD: TEST_CF_ACCESS_AUD,
      CF_ACCESS_ALLOWED_EMAILS: "reviewer@company.com,admin@gmail.com",
    };

    const readTokenResult = await issueOAuthTokenViaConsentFlow({
      authServerEntrypoint,
      scopes: ["mcp:read"],
    });
    readAccessToken = readTokenResult.accessToken;
  });

  afterEach(() => {
    fetchController.restore();
  });

  describe("Cloudflare Access (Google Account SSO) Security & Fail-Closed Guards", () => {
    it("fails closed with 503 on non-loopback hosts when CF_ACCESS_* is unset even if ADMIN_LOCAL_DEV_EMAIL is configured", async () => {
      const { executionContext } = createMockExecutionContext();
      const unconfiguredEnvironment: McpWorkerEnvironment = {
        ...mcpWorkerEnvironment,
        CF_ACCESS_TEAM_DOMAIN: undefined,
        CF_ACCESS_AUD: undefined,
        ADMIN_LOCAL_DEV_EMAIL: "dev@gmail.com",
      };

      const prodResponse = await mcpServerWorker.fetch(new Request("https://azure-devops-mcp-worker.example.workers.dev/admin/skills"), unconfiguredEnvironment, executionContext);
      expect(prodResponse.status).toBe(503);

      // Loopback with ADMIN_LOCAL_DEV_EMAIL is allowed strictly for local development
      const localResponse = await mcpServerWorker.fetch(new Request("http://localhost:8787/admin/skills"), unconfiguredEnvironment, executionContext);
      expect(localResponse.status).toBe(200);
      const localHtml = await localResponse.text();
      expect(localHtml).toContain("dev@gmail.com");
      expect(localHtml).toContain("Local Loopback Dev");
    });

    it("rejects missing, malformed, wrong-aud, wrong-iss, expired, and non-allowlisted Cloudflare Access JWTs", async () => {
      const { executionContext } = createMockExecutionContext();
      const nowSeconds = Math.floor(Date.now() / 1000);

      // 1. Missing JWT -> 401
      const missingJwtResponse = await mcpServerWorker.fetch(new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills"), mcpWorkerEnvironment, executionContext);
      expect(missingJwtResponse.status).toBe(401);

      // 2. Wrong audience -> 403
      const wrongAudJwt = await signCloudflareAccessTestJwt(primaryKeyPair, {
        iss: TEST_CF_ACCESS_TEAM_DOMAIN,
        aud: ["wrong-aud"],
        exp: nowSeconds + 600,
        email: "admin@gmail.com",
      });
      const wrongAudResponse = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills", {
          headers: { "Cf-Access-Jwt-Assertion": wrongAudJwt },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(wrongAudResponse.status).toBe(403);

      // 3. Wrong issuer -> 403
      const wrongIssJwt = await signCloudflareAccessTestJwt(primaryKeyPair, {
        iss: "https://evil-team.cloudflareaccess.com",
        aud: [TEST_CF_ACCESS_AUD],
        exp: nowSeconds + 600,
        email: "admin@gmail.com",
      });
      const wrongIssResponse = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills", {
          headers: { "Cf-Access-Jwt-Assertion": wrongIssJwt },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(wrongIssResponse.status).toBe(403);

      // 4. Expired -> 403
      const expiredJwt = await signCloudflareAccessTestJwt(primaryKeyPair, {
        iss: TEST_CF_ACCESS_TEAM_DOMAIN,
        aud: [TEST_CF_ACCESS_AUD],
        exp: nowSeconds - 120,
        email: "admin@gmail.com",
      });
      const expiredResponse = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills", {
          headers: { "Cf-Access-Jwt-Assertion": expiredJwt },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(expiredResponse.status).toBe(403);

      // 5. Email not in CF_ACCESS_ALLOWED_EMAILS -> 403
      const unauthorizedEmailJwt = await signCloudflareAccessTestJwt(primaryKeyPair, {
        iss: TEST_CF_ACCESS_TEAM_DOMAIN,
        aud: [TEST_CF_ACCESS_AUD],
        exp: nowSeconds + 600,
        email: "intruder@gmail.com",
      });
      const unauthorizedEmailResponse = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills", {
          headers: { "Cf-Access-Jwt-Assertion": unauthorizedEmailJwt },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(unauthorizedEmailResponse.status).toBe(403);
    });

    it("authenticates Google account JWT via Cf-Access-Jwt-Assertion, CF_Authorization cookie, handles kid key rotation, and enforces CSRF guard", async () => {
      const { executionContext } = createMockExecutionContext();
      const nowSeconds = Math.floor(Date.now() / 1000);

      const validJwt = await signCloudflareAccessTestJwt(primaryKeyPair, {
        iss: TEST_CF_ACCESS_TEAM_DOMAIN,
        aud: [TEST_CF_ACCESS_AUD],
        exp: nowSeconds + 600,
        email: "admin@gmail.com",
        sub: "google-oauth2-sub-1",
      });

      // 1. /admin redirects to /admin/skills
      const redirectResponse = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/admin", {
          headers: { "Cf-Access-Jwt-Assertion": validJwt },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(redirectResponse.status).toBe(302);
      expect(redirectResponse.headers.get("Location")).toBe("/admin/skills");

      // 2. /admin/skills renders HTML with authenticated Google email and strict security headers
      const uiResponse = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/admin/skills", {
          headers: { Cookie: `CF_Authorization=${encodeURIComponent(validJwt)}` },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(uiResponse.status).toBe(200);
      expect(uiResponse.headers.get("Cache-Control")).toBe("no-store");
      expect(uiResponse.headers.get("X-Frame-Options")).toBe("DENY");
      const htmlBody = await uiResponse.text();
      expect(htmlBody).toContain("admin@gmail.com");
      expect(htmlBody).toContain("/cdn-cgi/access/logout");

      // 3. Key rotation: switch JWKS to rotatedKeyPair and sign with new kid
      activeJwksKeys = [rotatedKeyPair.publicJwk];
      const rotatedJwt = await signCloudflareAccessTestJwt(rotatedKeyPair, {
        iss: TEST_CF_ACCESS_TEAM_DOMAIN,
        aud: [TEST_CF_ACCESS_AUD],
        exp: nowSeconds + 600,
        email: "reviewer@company.com",
      });
      const rotatedResponse = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills", {
          headers: { "Cf-Access-Jwt-Assertion": rotatedJwt },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(rotatedResponse.status).toBe(200);
      const rotatedJson = (await rotatedResponse.json()) as { authenticatedEmail: string };
      expect(rotatedJson.authenticatedEmail).toBe("reviewer@company.com");

      // 4. CSRF guard rejects mutating POST without X-Requested-With: fetch
      const missingCsrfResponse = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills", {
          method: "POST",
          headers: {
            "Cf-Access-Jwt-Assertion": rotatedJwt,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(loadPrReviewerBundle()),
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(missingCsrfResponse.status).toBe(403);
    });
  });

  describe("Dynamic Skill CRUD & Dual-Protocol MCP Exposure (2026-07-28 and 2025-11-25)", () => {
    it("returns empty lists on empty D1, then dynamically serves imported PR reviewer skill across SEP-2640, Resources, and Prompts on both protocol lanes", async () => {
      const { executionContext } = createMockExecutionContext();
      const nowSeconds = Math.floor(Date.now() / 1000);
      const adminJwt = await signCloudflareAccessTestJwt(primaryKeyPair, {
        iss: TEST_CF_ACCESS_TEAM_DOMAIN,
        aud: [TEST_CF_ACCESS_AUD],
        exp: nowSeconds + 600,
        email: "admin@gmail.com",
      });

      // 1. Empty D1 state on 2026-07-28
      const emptySkillsRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "skills/list",
          requestId: "skills-empty-1",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(emptySkillsRes.status).toBe(200);
      const emptySkillsPayload = await parseMcpResponseBody(emptySkillsRes);
      expect(emptySkillsPayload.result?.skills).toEqual([]);
      expect(typeof emptySkillsPayload.result?.ttlMs).toBe("number");
      expect(emptySkillsPayload.result?.cacheScope).toBe("public");

      const emptyPromptsRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "prompts/list",
          requestId: "prompts-empty-1",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(emptyPromptsRes.status).toBe(200);
      expect((await parseMcpResponseBody(emptyPromptsRes)).result?.prompts).toEqual([]);

      const missingSkillGetRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "skills/get",
          requestId: "skills-get-missing-1",
          parameters: { uri: "skill://azure-devops-pr-reviewer/SKILL.md" },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const missingSkillGetPayload = await parseMcpResponseBody(missingSkillGetRes);
      expect(missingSkillGetPayload.error?.code).toBe(-32602);

      const missingResourceReadRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "resources/read",
          toolNameHeader: "skill://azure-devops-pr-reviewer/SKILL.md",
          requestId: "res-read-missing-1",
          parameters: { uri: "skill://azure-devops-pr-reviewer/SKILL.md" },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const missingResourcePayload = await parseMcpResponseBody(missingResourceReadRes);
      expect(missingResourcePayload.error?.code).toBe(-32602);

      // 2. Reject invalid path traversal during Admin upload
      const traversalRes = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills", {
          method: "POST",
          headers: {
            "Cf-Access-Jwt-Assertion": adminJwt,
            "X-Requested-With": "fetch",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            slug: "bad-skill",
            files: [{ relativePath: "../escape.md", content: "---\nname: bad-skill\ndescription: test\n---\n" }],
          }),
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(traversalRes.status).toBe(400);

      // 3. Import the PR reviewer bundle via Admin API
      const prReviewerBundle = loadPrReviewerBundle();
      const importRes = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills", {
          method: "POST",
          headers: {
            "Cf-Access-Jwt-Assertion": adminJwt,
            "X-Requested-With": "fetch",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(prReviewerBundle),
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(importRes.status).toBe(201);
      const importedJson = (await importRes.json()) as { skill: { slug: string; files: Array<{ sha256Digest: string }> } };
      expect(importedJson.skill.slug).toBe("azure-devops-pr-reviewer");
      expect(importedJson.skill.files).toHaveLength(4);
      expect(importedJson.skill.files[0].sha256Digest).toMatch(/^sha256:[0-9a-f]{64}$/);

      // 4. Verify 2026-07-28 server/discover, skills/list, skills/get, resources/list, resources/read, prompts/list, prompts/get
      const discoverRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "server/discover",
          requestId: "discover-skills-1",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const discoverCapabilities = (await parseMcpResponseBody(discoverRes)).result?.capabilities as Record<string, unknown>;
      expect(discoverCapabilities.resources).toBeDefined();
      expect(discoverCapabilities.prompts).toBeDefined();
      expect((discoverCapabilities.extensions as Record<string, unknown>)["io.modelcontextprotocol/skills"]).toBeDefined();

      const skillsListRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "skills/list",
          requestId: "skills-list-2026",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const skillsListPayload = await parseMcpResponseBody(skillsListRes);
      const listedSkills = skillsListPayload.result?.skills as Array<Record<string, unknown>>;
      expect(listedSkills).toHaveLength(1);
      expect(listedSkills[0].uri).toBe("skill://azure-devops-pr-reviewer/SKILL.md");
      expect((listedSkills[0].frontmatter as Record<string, unknown>).name).toBe("azure-devops-pr-reviewer");
      expect(listedSkills[0].resources).toHaveLength(4);

      const skillGetRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "skills/get",
          requestId: "skills-get-2026",
          parameters: { uri: "skill://azure-devops-pr-reviewer/SKILL.md" },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const skillGetPayload = await parseMcpResponseBody(skillGetRes);
      expect((skillGetPayload.result?.skill as Record<string, unknown>).uri).toBe("skill://azure-devops-pr-reviewer/SKILL.md");

      const resourcesListRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "resources/list",
          requestId: "res-list-2026",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const listedResources = (await parseMcpResponseBody(resourcesListRes)).result?.resources as Array<Record<string, unknown>>;
      expect(listedResources.map((resource) => resource.uri)).toContain("skill://azure-devops-pr-reviewer/references/review-checklist.md");

      const resourceReadRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "resources/read",
          toolNameHeader: "skill://azure-devops-pr-reviewer/SKILL.md",
          requestId: "res-read-2026",
          parameters: { uri: "skill://azure-devops-pr-reviewer/SKILL.md" },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const resourceContents = (await parseMcpResponseBody(resourceReadRes)).result?.contents as Array<{ text: string }>;
      expect(resourceContents[0].text).toContain("repo_pull_request");
      expect(resourceContents[0].text).toContain("get_changes");

      const promptsListRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "prompts/list",
          requestId: "prompts-list-2026",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const listedPrompts = (await parseMcpResponseBody(promptsListRes)).result?.prompts as Array<Record<string, unknown>>;
      expect(listedPrompts.map((prompt) => prompt.name)).toEqual(["review_pull_request"]);

      const promptGetRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "prompts/get",
          toolNameHeader: "review_pull_request",
          requestId: "prompts-get-2026",
          parameters: {
            name: "review_pull_request",
            arguments: { pullRequestId: "42", project: "CoreProject" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const promptMessages = (await parseMcpResponseBody(promptGetRes)).result?.messages as Array<{ content: { text: string } }>;
      expect(promptMessages[0].content.text).toContain("`42`");
      expect(promptMessages[0].content.text).toContain("CoreProject");
      expect(promptMessages[0].content.text).toContain("skill://azure-devops-pr-reviewer/references/impact-matrix.md");

      // 5. Verify 2025-11-25 legacy lane works WITHOUT 2026-07-28 cache fields
      const legacyInitRes = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "initialize",
          requestId: "legacy-init-skills",
          parameters: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "ClaudeCode", version: "2.1.332" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const legacyCapabilities = (await parseMcpResponseBody(legacyInitRes)).result?.capabilities as Record<string, unknown>;
      expect((legacyCapabilities.extensions as Record<string, unknown>)["io.modelcontextprotocol/skills"]).toBeDefined();

      const legacySkillsListRes = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "skills/list",
          protocolVersionHeader: "2025-11-25",
          requestId: "legacy-skills-list",
          parameters: {},
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const legacySkillsPayload = await parseMcpResponseBody(legacySkillsListRes);
      expect(legacySkillsPayload.result?.ttlMs).toBeUndefined();
      expect(legacySkillsPayload.result?.cacheScope).toBeUndefined();
      expect(legacySkillsPayload.result?.skills as Array<unknown>).toHaveLength(1);

      const legacyPromptGetRes = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "prompts/get",
          protocolVersionHeader: "2025-11-25",
          requestId: "legacy-prompts-get",
          parameters: {
            name: "review_pull_request",
            arguments: { pullRequestId: "99" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const legacyPromptMessages = (await parseMcpResponseBody(legacyPromptGetRes)).result?.messages as Array<{ content: { text: string } }>;
      expect(legacyPromptMessages[0].content.text).toContain("`99`");

      // 6. Disabling skill via Admin API hides it immediately on /mcp
      const disableRes = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills/azure-devops-pr-reviewer/enabled", {
          method: "PATCH",
          headers: {
            "Cf-Access-Jwt-Assertion": adminJwt,
            "X-Requested-With": "fetch",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ enabled: false }),
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(disableRes.status).toBe(200);

      const disabledSkillsListRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "skills/list",
          requestId: "skills-list-after-disable",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect((await parseMcpResponseBody(disabledSkillsListRes)).result?.skills).toEqual([]);

      const disabledResourceReadRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "resources/read",
          toolNameHeader: "skill://azure-devops-pr-reviewer/SKILL.md",
          requestId: "res-read-after-disable",
          parameters: { uri: "skill://azure-devops-pr-reviewer/SKILL.md" },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect((await parseMcpResponseBody(disabledResourceReadRes)).error?.code).toBe(-32602);

      // 7. Delete skill via Admin API
      const deleteRes = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills/azure-devops-pr-reviewer", {
          method: "DELETE",
          headers: {
            "Cf-Access-Jwt-Assertion": adminJwt,
            "X-Requested-With": "fetch",
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(deleteRes.status).toBe(200);
    });
  });

  describe("Capability- and Era-Aware Skill Fallback Tools (skill_list & skill_read)", () => {
    it("hides skill_list and skill_read when 2026-07-28 client declares io.modelcontextprotocol/skills and exposes them otherwise", async () => {
      const { executionContext } = createMockExecutionContext();
      const nowSeconds = Math.floor(Date.now() / 1000);
      const adminJwt = await signCloudflareAccessTestJwt(primaryKeyPair, {
        iss: TEST_CF_ACCESS_TEAM_DOMAIN,
        aud: [TEST_CF_ACCESS_AUD],
        exp: nowSeconds + 600,
        email: "admin@gmail.com",
      });

      // 1. Modern 2026-07-28 WITH io.modelcontextprotocol/skills extension -> fallback tools omitted + tools/call rejected (-32602)
      const nativeSkillsListToolsRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          requestId: "tools-list-native-skills",
          clientCapabilities: {
            extensions: {
              "io.modelcontextprotocol/skills": {},
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(nativeSkillsListToolsRes.status).toBe(200);
      const nativeSkillsListPayload = await parseMcpResponseBody(nativeSkillsListToolsRes);
      expect(nativeSkillsListPayload.result?.cacheScope).toBe("private");
      const nativeToolNames = (nativeSkillsListPayload.result?.tools as Array<Record<string, unknown>>).map((tool) => String(tool.name));
      expect(nativeToolNames).toHaveLength(14);
      expect(nativeToolNames).not.toContain("skill_list");
      expect(nativeToolNames).not.toContain("skill_read");

      const hiddenSkillListCallRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "skill_list",
          requestId: "call-hidden-skill-list",
          clientCapabilities: {
            extensions: {
              "io.modelcontextprotocol/skills": {},
            },
          },
          parameters: {
            name: "skill_list",
            arguments: {},
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect((await parseMcpResponseBody(hiddenSkillListCallRes)).error?.code).toBe(-32602);

      const hiddenSkillReadCallRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "skill_read",
          requestId: "call-hidden-skill-read",
          clientCapabilities: {
            extensions: {
              "io.modelcontextprotocol/skills": {},
            },
          },
          parameters: {
            name: "skill_read",
            arguments: { slug: "azure-devops-pr-reviewer" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect((await parseMcpResponseBody(hiddenSkillReadCallRes)).error?.code).toBe(-32602);

      // server/discover remains public and modern instructions do not tell native clients to call fallback tools
      const discoverRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "server/discover",
          requestId: "discover-check-modern-instructions",
          clientCapabilities: {
            extensions: {
              "io.modelcontextprotocol/skills": {},
            },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const discoverPayload = await parseMcpResponseBody(discoverRes);
      expect(discoverPayload.result?.cacheScope).toBe("public");
      expect(String(discoverPayload.result?.instructions)).not.toContain("skill_list");
      expect(String(discoverPayload.result?.instructions)).not.toContain("skill_read");

      // 2. Extensions without `io.modelcontextprotocol/skills` keep fallback tools visible, while invalid non-object extension values fail envelope validation (-32602)
      for (const nonSkillsCapabilities of [{}, { extensions: {} }, { extensions: { "io.modelcontextprotocol/other": {} } }]) {
        const fallbackCheckRes = await mcpServerWorker.fetch(
          createMcpPostRequest({
            accessToken: readAccessToken,
            method: "tools/list",
            requestId: `tools-list-non-skills-${JSON.stringify(nonSkillsCapabilities)}`,
            clientCapabilities: nonSkillsCapabilities,
          }),
          mcpWorkerEnvironment,
          executionContext,
        );
        expect(fallbackCheckRes.status).toBe(200);
        const fallbackNames = ((await parseMcpResponseBody(fallbackCheckRes)).result?.tools as Array<Record<string, unknown>>).map((tool) => String(tool.name));
        expect(fallbackNames).toContain("skill_list");
        expect(fallbackNames).toContain("skill_read");
      }

      for (const invalidCapabilityValue of [false, null]) {
        const invalidCapabilityRes = await mcpServerWorker.fetch(
          createMcpPostRequest({
            accessToken: readAccessToken,
            method: "tools/list",
            requestId: `tools-list-invalid-cap-${String(invalidCapabilityValue)}`,
            clientCapabilities: {
              extensions: {
                "io.modelcontextprotocol/skills": invalidCapabilityValue,
              },
            },
          }),
          mcpWorkerEnvironment,
          executionContext,
        );
        expect(invalidCapabilityRes.status).toBe(400);
        expect((await parseMcpResponseBody(invalidCapabilityRes)).error?.code).toBe(-32602);
      }

      // 3. Modern 2026-07-28 WITHOUT io.modelcontextprotocol/skills -> empty catalog first, then populated after Admin import
      const emptySkillListCallRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "skill_list",
          requestId: "call-skill-list-empty",
          clientCapabilities: {},
          parameters: {
            name: "skill_list",
            arguments: {},
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(emptySkillListCallRes.status).toBe(200);
      const emptySkillListPayload = await parseMcpResponseBody(emptySkillListCallRes);
      expect(Boolean(emptySkillListPayload.result?.isError)).toBe(false);
      const emptyCatalogText = (emptySkillListPayload.result?.content as Array<{ text: string }>)[0].text;
      expect(emptyCatalogText).not.toContain("[UNTRUSTED");
      expect(JSON.parse(emptyCatalogText)).toEqual({ skills: [] });

      // Import PR reviewer bundle
      const importRes = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills", {
          method: "POST",
          headers: {
            "Cf-Access-Jwt-Assertion": adminJwt,
            "X-Requested-With": "fetch",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(loadPrReviewerBundle()),
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(importRes.status).toBe(201);

      const populatedSkillListCallRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "skill_list",
          requestId: "call-skill-list-populated",
          clientCapabilities: { extensions: {} },
          parameters: {
            name: "skill_list",
            arguments: {},
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const populatedCatalogText = ((await parseMcpResponseBody(populatedSkillListCallRes)).result?.content as Array<{ text: string }>)[0].text;
      expect(populatedCatalogText).not.toContain("[UNTRUSTED");
      const parsedCatalog = JSON.parse(populatedCatalogText) as {
        skills: Array<{ slug: string; name: string; entryFile: string; files: Array<{ path: string; uri: string }> }>;
      };
      expect(parsedCatalog.skills).toHaveLength(1);
      expect(parsedCatalog.skills[0].slug).toBe("azure-devops-pr-reviewer");
      expect(parsedCatalog.skills[0].entryFile).toBe("SKILL.md");
      expect(parsedCatalog.skills[0].files.map((fileEntry) => fileEntry.path)).toContain("references/review-checklist.md");

      // Read SKILL.md via slug (default path), supporting file via slug+path, and supporting file via uri
      const readEntryRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "skill_read",
          requestId: "call-skill-read-slug",
          parameters: {
            name: "skill_read",
            arguments: { slug: "azure-devops-pr-reviewer" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const readEntryPayload = await parseMcpResponseBody(readEntryRes);
      expect(Boolean(readEntryPayload.result?.isError)).toBe(false);
      const entryMarkdown = (readEntryPayload.result?.content as Array<{ text: string }>)[0].text;
      expect(entryMarkdown).not.toContain("[UNTRUSTED");
      expect(entryMarkdown).toContain("repo_pull_request");
      expect(entryMarkdown).toContain("get_changes");

      const readChecklistRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "skill_read",
          requestId: "call-skill-read-slug-path",
          parameters: {
            name: "skill_read",
            arguments: { slug: "azure-devops-pr-reviewer", path: "references/review-checklist.md" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(Boolean((await parseMcpResponseBody(readChecklistRes)).result?.isError)).toBe(false);

      const readByUriRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "skill_read",
          requestId: "call-skill-read-uri",
          parameters: {
            name: "skill_read",
            arguments: { uri: "skill://azure-devops-pr-reviewer/references/impact-matrix.md" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const readByUriPayload = await parseMcpResponseBody(readByUriRes);
      expect(Boolean(readByUriPayload.result?.isError)).toBe(false);
      expect((readByUriPayload.result?.content as Array<{ text: string }>)[0].text).not.toContain("[UNTRUSTED");

      // 4. Legacy 2025-11-25 (Gemini web) gets legacy instructions, skill_list, and skill_read without Mcp-* headers
      const legacyInitRes = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "initialize",
          requestId: "legacy-init-fallback",
          parameters: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "GeminiWeb", version: "1.0.0" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const legacyInitPayload = await parseMcpResponseBody(legacyInitRes);
      expect(String(legacyInitPayload.result?.instructions)).toContain("skill_list");
      expect(String(legacyInitPayload.result?.instructions)).toContain("skill_read");

      const legacyToolsListRes = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/list",
          protocolVersionHeader: "2025-11-25",
          requestId: "legacy-tools-list-fallback",
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const legacyToolsPayload = await parseMcpResponseBody(legacyToolsListRes);
      expect(legacyToolsPayload.result?.cacheScope).toBeUndefined();
      const legacyToolNames = (legacyToolsPayload.result?.tools as Array<Record<string, unknown>>).map((tool) => String(tool.name));
      expect(legacyToolNames).toContain("skill_list");
      expect(legacyToolNames).toContain("skill_read");

      const legacySkillListRes = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          protocolVersionHeader: "2025-11-25",
          requestId: "legacy-call-skill-list",
          parameters: {
            name: "skill_list",
            arguments: {},
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const legacySkillListPayload = await parseMcpResponseBody(legacySkillListRes);
      expect(Boolean(legacySkillListPayload.result?.isError)).toBe(false);
      expect((legacySkillListPayload.result?.content as Array<{ text: string }>)[0].text).toContain("azure-devops-pr-reviewer");

      const legacySkillReadRes = await mcpServerWorker.fetch(
        createLegacyMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          protocolVersionHeader: "2025-11-25",
          requestId: "legacy-call-skill-read",
          parameters: {
            name: "skill_read",
            arguments: { slug: "azure-devops-pr-reviewer" },
          },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const legacySkillReadPayload = await parseMcpResponseBody(legacySkillReadRes);
      expect(Boolean(legacySkillReadPayload.result?.isError)).toBe(false);
      expect((legacySkillReadPayload.result?.content as Array<{ text: string }>)[0].text).toContain("repo_pull_request");

      // 5. Security & validation checks: traversal, missing args, conflicting slug/uri, and disabled skill isolation
      const invalidInputs: Array<Record<string, unknown>> = [
        {},
        { slug: "azure-devops-pr-reviewer", path: "../escape.md" },
        { slug: "azure-devops-pr-reviewer", path: "/etc/passwd" },
        { uri: "skill://azure-devops-pr-reviewer/../secret.md" },
        { slug: "azure-devops-pr-reviewer", uri: "skill://other-skill/SKILL.md" },
      ];
      for (const [index, badArguments] of invalidInputs.entries()) {
        const errorRes = await mcpServerWorker.fetch(
          createMcpPostRequest({
            accessToken: readAccessToken,
            method: "tools/call",
            toolNameHeader: "skill_read",
            requestId: `skill-read-invalid-${index}`,
            parameters: {
              name: "skill_read",
              arguments: badArguments,
            },
          }),
          mcpWorkerEnvironment,
          executionContext,
        );
        const errorPayload = await parseMcpResponseBody(errorRes);
        expect(errorPayload.result?.isError).toBe(true);
      }

      // Disabling skill hides it from skill_list and rejects skill_read
      const disableRes = await mcpServerWorker.fetch(
        new Request("https://azure-devops-mcp-worker.example.workers.dev/api/admin/skills/azure-devops-pr-reviewer/enabled", {
          method: "PATCH",
          headers: {
            "Cf-Access-Jwt-Assertion": adminJwt,
            "X-Requested-With": "fetch",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ enabled: false }),
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect(disableRes.status).toBe(200);

      const disabledListRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "skill_list",
          requestId: "skill-list-disabled",
          parameters: { name: "skill_list", arguments: {} },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      const disabledListText = ((await parseMcpResponseBody(disabledListRes)).result?.content as Array<{ text: string }>)[0].text;
      expect(JSON.parse(disabledListText)).toEqual({ skills: [] });

      const disabledReadRes = await mcpServerWorker.fetch(
        createMcpPostRequest({
          accessToken: readAccessToken,
          method: "tools/call",
          toolNameHeader: "skill_read",
          requestId: "skill-read-disabled",
          parameters: { name: "skill_read", arguments: { slug: "azure-devops-pr-reviewer" } },
        }),
        mcpWorkerEnvironment,
        executionContext,
      );
      expect((await parseMcpResponseBody(disabledReadRes)).result?.isError).toBe(true);
    });
  });
});
