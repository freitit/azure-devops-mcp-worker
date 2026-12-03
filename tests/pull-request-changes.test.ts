import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthWorkerEnvironment, McpWorkerEnvironment } from "../src/domain/models/environment.model";
import type { AuthServerEntrypoint } from "../src/workers/auth-server";
import type mcpServerDefaultExport from "../src/workers/mcp-server";
import {
  type ControlledFetchController,
  createAuthWorkerEnvironment,
  createMcpPostRequest,
  createMcpWorkerEnvironment,
  createMockExecutionContext,
  installControlledFetchMock,
  issueOAuthTokenViaConsentFlow,
  loadAuthServerEntrypoint,
  loadMcpServerWorker,
  parseMcpResponseBody,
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
 * @description Extracts the inner JSON payload from a Spotlight-wrapped `tools/call` MCP response.
 * @param responseText Full Spotlighted text block returned by `tools/call`.
 * @returns Parsed JSON object inside the Spotlight delimiters.
 */
function parseSpotlightedJson(responseText: string): Record<string, unknown> {
  const lines = responseText.split("\n");
  const innerJson = lines.slice(1, -1).join("\n");
  return JSON.parse(innerJson) as Record<string, unknown>;
}

describe("Upstream-Aligned repo_pull_request get_changes (Remote Diff via Azure DevOps filediffs)", () => {
  let fetchController: ControlledFetchController;
  let authWorkerEnvironment: AuthWorkerEnvironment;
  let authServerEntrypoint: AuthServerEntrypoint;
  let mcpWorkerEnvironment: McpWorkerEnvironment;
  let readAccessToken: string;

  beforeAll(async () => {
    AuthServerEntrypointClass = await loadAuthServerEntrypoint();
    mcpServerWorker = await loadMcpServerWorker();
  }, 30_000);

  beforeEach(async () => {
    fetchController = installControlledFetchMock();
    authWorkerEnvironment = createAuthWorkerEnvironment();
    const authExecutionContext = createMockExecutionContext();
    authServerEntrypoint = new AuthServerEntrypointClass(authExecutionContext.executionContext, authWorkerEnvironment);
    mcpWorkerEnvironment = createMcpWorkerEnvironment(authServerEntrypoint);

    const readTokenResult = await issueOAuthTokenViaConsentFlow({
      authServerEntrypoint,
      scopes: ["mcp:read"],
    });
    readAccessToken = readTokenResult.accessToken;
    fetchController.restore();
  });

  afterEach(() => {
    fetchController?.restore();
  });

  it("fetches iteration changes, server-computed lineDiffBlocks, and bounded unified diffs for edit, add, and delete files", async () => {
    const fileDiffRequests: Array<Record<string, unknown>> = [];

    fetchController = installControlledFetchMock((requestUrl, requestOptions) => {
      if (requestUrl.includes("/pullRequests/42?api-version=7.1")) {
        return Response.json({
          pullRequestId: 42,
          title: "Implement remote diff",
          repository: { id: "repo-guid", name: "AppRepo", project: { id: "proj-guid", name: "CoreProject" } },
          lastMergeSourceCommit: { commitId: "commit-source-2" },
          lastMergeTargetCommit: { commitId: "commit-target-1" },
        });
      }

      if (requestUrl.includes("/pullRequests/42/iterations?api-version=7.1")) {
        return Response.json({
          value: [
            {
              id: 1,
              sourceRefCommit: { commitId: "commit-source-1" },
              targetRefCommit: { commitId: "commit-target-1" },
              commonRefCommit: { commitId: "commit-base-1" },
            },
            {
              id: 2,
              sourceRefCommit: { commitId: "commit-source-2" },
              targetRefCommit: { commitId: "commit-target-1" },
              commonRefCommit: { commitId: "commit-base-1" },
            },
          ],
        });
      }

      if (requestUrl.includes("/iterations/2/changes?")) {
        return Response.json({
          count: 4,
          changeEntries: [
            { changeType: "edit", item: { isFolder: true, path: "/src" } },
            { changeType: "edit", item: { objectId: "obj-edit", originalObjectId: "obj-orig", path: "/src/service.ts" } },
            { changeType: "add", item: { objectId: "obj-add", path: "/src/new-helper.ts" } },
            { changeType: "delete", item: { originalObjectId: "obj-del", path: "/src/legacy.ts" } },
          ],
        });
      }

      if (requestUrl.includes("/filediffs?api-version=7.1-preview.1")) {
        fileDiffRequests.push(JSON.parse(String(requestOptions?.body ?? "{}")) as Record<string, unknown>);
        return Response.json([
          {
            path: "/src/service.ts",
            originalPath: "/src/service.ts",
            lineDiffBlocks: [
              {
                changeType: 0,
                originalLineNumberStart: 1,
                originalLinesCount: 1,
                modifiedLineNumberStart: 1,
                modifiedLinesCount: 1,
              },
              {
                changeType: 3,
                originalLineNumberStart: 2,
                originalLinesCount: 1,
                modifiedLineNumberStart: 2,
                modifiedLinesCount: 2,
              },
            ],
          },
        ]);
      }

      if (requestUrl.includes("/items?path=%2Fsrc%2Fservice.ts") && requestUrl.includes("commit-base-1")) {
        return new Response("const alpha = 1;\nconst oldValue = 2;\nreturn alpha + oldValue;\n", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        });
      }

      if (requestUrl.includes("/items?path=%2Fsrc%2Fservice.ts") && requestUrl.includes("commit-source-2")) {
        return new Response("const alpha = 1;\nconst newValue = 10;\nconst bonus = 5;\nreturn alpha + oldValue;\n", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        });
      }

      if (requestUrl.includes("/items?path=%2Fsrc%2Fnew-helper.ts") && requestUrl.includes("commit-source-2")) {
        return new Response("export const helper = () => true;\n", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        });
      }

      if (requestUrl.includes("/items?path=%2Fsrc%2Flegacy.ts") && requestUrl.includes("commit-base-1")) {
        return new Response("export const obsolete = 1;\n", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        });
      }

      return undefined;
    });

    const { executionContext } = createMockExecutionContext();
    const response = await mcpServerWorker.fetch(
      createMcpPostRequest({
        accessToken: readAccessToken,
        method: "tools/call",
        toolNameHeader: "repo_pull_request",
        projectHeader: "CoreProject",
        requestId: "pr-get-changes-1",
        parameters: {
          name: "repo_pull_request",
          arguments: {
            action: "get_changes",
            pullRequestId: 42,
            project: "CoreProject",
            repositoryId: "AppRepo",
          },
        },
      }),
      mcpWorkerEnvironment,
      executionContext,
    );

    expect(response.status).toBe(200);
    const rpcPayload = await parseMcpResponseBody(response);
    const contentBlocks = rpcPayload.result?.content as Array<{ text: string }>;
    const rawText = contentBlocks[0].text;
    expect(rawText).toContain("[UNTRUSTED PULL REQUEST CHANGES CONTENT");

    const parsedChanges = parseSpotlightedJson(rawText);
    expect(parsedChanges.pullRequestId).toBe(42);
    expect(parsedChanges.iterationId).toBe(2);
    expect(parsedChanges.baseCommitId).toBe("commit-base-1");
    expect(parsedChanges.targetCommitId).toBe("commit-source-2");
    expect(parsedChanges.diffFilesProcessed).toBe(3);
    expect(parsedChanges.diffTruncated).toBe(false);

    // filediffs should only be requested for edit/rename files, never for add/delete/folder
    expect(fileDiffRequests).toHaveLength(1);
    expect(fileDiffRequests[0]).toEqual({
      baseVersionCommit: "commit-base-1",
      targetVersionCommit: "commit-source-2",
      fileDiffParams: [{ path: "/src/service.ts", originalPath: "/src/service.ts" }],
    });

    const changes = parsedChanges.changes as Array<Record<string, unknown>>;
    expect(changes).toHaveLength(3);

    const editedFile = changes[0];
    expect(editedFile.path).toBe("/src/service.ts");
    expect(String(editedFile.unifiedDiff)).toContain("@@ -1,3 +1,4 @@");
    expect(String(editedFile.unifiedDiff)).toContain("-const oldValue = 2;");
    expect(String(editedFile.unifiedDiff)).toContain("+const newValue = 10;");
    expect(String(editedFile.unifiedDiff)).toContain("+const bonus = 5;");

    const addedFile = changes[1];
    expect(addedFile.changeType).toBe("add");
    expect(String(addedFile.unifiedDiff)).toContain("+++ b//src/new-helper.ts");
    expect(String(addedFile.unifiedDiff)).toContain("+export const helper = () => true;");

    const deletedFile = changes[2];
    expect(deletedFile.changeType).toBe("delete");
    expect(String(deletedFile.unifiedDiff)).toContain("--- a//src/legacy.ts");
    expect(String(deletedFile.unifiedDiff)).toContain("-export const obsolete = 1;");
  });

  it("supports includeDiffs=false metadata-only mode, compareTo, and falls back gracefully if filediffs returns 404", async () => {
    fetchController = installControlledFetchMock((requestUrl) => {
      if (/\/pullrequests\/55\?api-version=7\.1/i.test(requestUrl)) {
        return Response.json({
          pullRequestId: 55,
          repository: { id: "repo-1", name: "WebRepo", project: { id: "proj-1", name: "WebProj" } },
        });
      }

      if (requestUrl.includes("/pullRequests/55/iterations?api-version=7.1")) {
        return Response.json({
          value: [
            { id: 1, sourceRefCommit: { commitId: "iter-1-src" }, commonRefCommit: { commitId: "base-0" } },
            { id: 2, sourceRefCommit: { commitId: "iter-2-src" }, commonRefCommit: { commitId: "base-0" } },
          ],
        });
      }

      if (requestUrl.includes("/iterations/2/changes?") && requestUrl.includes("$compareTo=1")) {
        return Response.json({
          count: 1,
          changeEntries: [{ changeType: "edit", item: { objectId: "obj-2", path: "/README.md" } }],
        });
      }

      if (requestUrl.includes("/filediffs?")) {
        return new Response("Not Found", { status: 404 });
      }

      return undefined;
    });

    const { executionContext } = createMockExecutionContext();

    // 1. Metadata-only mode
    const metadataResponse = await mcpServerWorker.fetch(
      createMcpPostRequest({
        accessToken: readAccessToken,
        method: "tools/call",
        toolNameHeader: "repo_pull_request",
        requestId: "pr-changes-meta-only",
        parameters: {
          name: "repo_pull_request",
          arguments: {
            action: "get_changes",
            pullRequestId: 55,
            compareTo: 1,
            includeDiffs: false,
          },
        },
      }),
      mcpWorkerEnvironment,
      executionContext,
    );

    expect(metadataResponse.status).toBe(200);
    const metaRpc = await parseMcpResponseBody(metadataResponse);
    expect(metaRpc.result?.isError).not.toBe(true);
    const metaPayload = parseSpotlightedJson((metaRpc.result?.content as Array<{ text: string }>)[0].text);
    expect(metaPayload.compareTo).toBe(1);
    expect(metaPayload.baseCommitId).toBe("iter-1-src");
    expect(metaPayload.diffFilesProcessed).toBe(0);
    expect((metaPayload.changes as Array<Record<string, unknown>>)[0].unifiedDiff).toBeUndefined();

    // 2. Graceful fallback when filediffs returns 404 on both preview and stable 7.1
    const fallbackResponse = await mcpServerWorker.fetch(
      createMcpPostRequest({
        accessToken: readAccessToken,
        method: "tools/call",
        toolNameHeader: "repo_pull_request",
        requestId: "pr-changes-fallback",
        parameters: {
          name: "repo_pull_request",
          arguments: {
            action: "get_changes",
            pullRequestId: 55,
            compareTo: 1,
            includeDiffs: true,
          },
        },
      }),
      mcpWorkerEnvironment,
      executionContext,
    );

    expect(fallbackResponse.status).toBe(200);
    const fallbackRpc = await parseMcpResponseBody(fallbackResponse);
    expect(fallbackRpc.result?.isError).not.toBe(true);
    const fallbackPayload = parseSpotlightedJson((fallbackRpc.result?.content as Array<{ text: string }>)[0].text);
    expect(Array.isArray(fallbackPayload.warnings)).toBe(true);
    expect((fallbackPayload.warnings as string[])[0]).toContain("filediffs endpoint was unavailable");
  });

  it("enforces MAX_DIFF_FILES_PER_REQUEST (15 files), binary omission, and >200 KiB truncation", async () => {
    const manyEntries = Array.from({ length: 17 }, (_, index) => ({
      changeType: "add",
      item: { objectId: `obj-${index}`, path: `/files/file-${index}.txt` },
    }));

    fetchController = installControlledFetchMock((requestUrl) => {
      if (/\/pullrequests\/88\?api-version=7\.1/i.test(requestUrl)) {
        return Response.json({
          pullRequestId: 88,
          repository: { id: "repo-cap", name: "CapRepo", project: { id: "proj-cap", name: "CapProj" } },
        });
      }

      if (requestUrl.includes("/pullRequests/88/iterations?api-version=7.1")) {
        return Response.json({
          value: [{ id: 1, sourceRefCommit: { commitId: "src-cap" }, commonRefCommit: { commitId: "base-cap" } }],
        });
      }

      if (requestUrl.includes("/iterations/1/changes?")) {
        return Response.json({ count: 17, changeEntries: manyEntries });
      }

      if (requestUrl.includes("file-0.txt")) {
        return new Response("binary\0payload", { status: 200, headers: { "Content-Type": "text/plain" } });
      }

      if (requestUrl.includes("file-1.txt")) {
        return new Response("x".repeat(210_000), { status: 200, headers: { "Content-Type": "text/plain" } });
      }

      if (requestUrl.includes("/items?")) {
        return new Response("line 1\n", { status: 200, headers: { "Content-Type": "text/plain" } });
      }

      return undefined;
    });

    const { executionContext } = createMockExecutionContext();
    const response = await mcpServerWorker.fetch(
      createMcpPostRequest({
        accessToken: readAccessToken,
        method: "tools/call",
        toolNameHeader: "repo_pull_request",
        requestId: "pr-changes-caps",
        parameters: {
          name: "repo_pull_request",
          arguments: {
            action: "get_changes",
            pullRequestId: 88,
          },
        },
      }),
      mcpWorkerEnvironment,
      executionContext,
    );

    expect(response.status).toBe(200);
    const capRpc = await parseMcpResponseBody(response);
    expect(capRpc.result?.isError).not.toBe(true);
    const payload = parseSpotlightedJson((capRpc.result?.content as Array<{ text: string }>)[0].text);
    expect(payload.diffFilesProcessed).toBe(15);
    expect(payload.diffTruncated).toBe(true);
    expect(payload.remainingFilesCount).toBe(2);

    const changes = payload.changes as Array<Record<string, unknown>>;
    expect(changes).toHaveLength(17);
    expect(changes[0].truncated).toBe(true);
    expect(String(changes[0].truncationReason)).toContain("Binary file");
    expect(changes[1].truncated).toBe(true);
    expect(String(changes[1].truncationReason)).toContain("200 KiB");
    expect(changes[16].truncated).toBe(true);
    expect(String(changes[16].truncationReason)).toContain("15 files");
  });
});
