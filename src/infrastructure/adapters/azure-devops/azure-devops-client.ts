import { AZURE_DEVOPS_PULL_REQUEST_API_VERSIONS, AzureDevOpsFileChangeType, PULL_REQUEST_DIFF_LIMITS, PULL_REQUEST_DIFF_MESSAGES } from "../../../domain/constants/pull-request-diff.constants";
import type { IAzureDevOpsClient } from "../../../domain/contracts/azure-devops-client.contract";
import type { AzureDevOpsFileDiffEntry, FormattedPullRequestFileChange, PullRequestChangesPayload, PullRequestChangesRequestOptions } from "../../../domain/models/pull-request-diff.model";
import { formatFileDiffFromBlocks } from "../../../domain/services/pull-request-diff.service";
import { buildJsonPatch } from "./json-patch.builder";

/**
 * @description Structure representing a project reference within an Azure DevOps repository entity.
 */
interface AzureDevOpsRepositoryProject {
  /**
   * @description Unique project identifier GUID.
   */
  id?: string;

  /**
   * @description Human-readable name of the project.
   */
  name?: string;
}

/**
 * @description Structure representing a repository reference within a pull request entity.
 */
interface AzureDevOpsRepositoryRef {
  /**
   * @description Unique repository identifier GUID.
   */
  id?: string;

  /**
   * @description Name of the Git repository.
   */
  name?: string;

  /**
   * @description Parent project reference for the repository.
   */
  project?: AzureDevOpsRepositoryProject;
}

/**
 * @description Git commit reference containing a commit SHA-1 identifier.
 */
interface AzureDevOpsCommitRef {
  /**
   * @description Git commit SHA-1 identifier.
   */
  commitId?: string;
}

/**
 * @description Internal structure for pull request detail response augmentation.
 */
interface AzureDevOpsPullRequestDetail extends Record<string, unknown> {
  /**
   * @description Repository reference containing project and repository details.
   */
  repository?: AzureDevOpsRepositoryRef;

  /**
   * @description Latest merge source commit reference from the pull request source branch.
   */
  lastMergeSourceCommit?: AzureDevOpsCommitRef;

  /**
   * @description Latest merge target commit reference from the pull request target branch.
   */
  lastMergeTargetCommit?: AzureDevOpsCommitRef;

  /**
   * @description Associated work item references linked to the pull request.
   */
  workItemRefs?: unknown[];

  /**
   * @description Aggregated changed files summary across iterations.
   */
  changedFilesSummary?: unknown;
}

/**
 * @description Structure representing a list of work item references returned by Azure DevOps.
 */
interface AzureDevOpsWorkItemReferenceList {
  /**
   * @description Array of work item reference objects.
   */
  value?: unknown[];
}

/**
 * @description Structure representing an individual iteration entry within a pull request.
 */
interface AzureDevOpsIterationItem {
  /**
   * @description Sequential numeric iteration identifier.
   */
  id: number;

  /**
   * @description Source branch commit reference for this iteration.
   */
  sourceRefCommit?: AzureDevOpsCommitRef;

  /**
   * @description Target branch commit reference for this iteration.
   */
  targetRefCommit?: AzureDevOpsCommitRef;

  /**
   * @description Merge-base common ancestor commit reference for this iteration.
   */
  commonRefCommit?: AzureDevOpsCommitRef;
}

/**
 * @description Structure representing a collection of iterations returned by Azure DevOps.
 */
interface AzureDevOpsIterationList {
  /**
   * @description Array of iteration items.
   */
  value?: AzureDevOpsIterationItem[];
}

/**
 * @description Git item metadata embedded inside a pull request iteration change entry.
 */
interface AzureDevOpsChangeItemDescriptor {
  /**
   * @description Git object SHA-1 identifier of the item.
   */
  objectId?: string;

  /**
   * @description Original Git object SHA-1 identifier before edit or rename.
   */
  originalObjectId?: string;

  /**
   * @description Repository path of the item.
   */
  path?: string;

  /**
   * @description Indicates whether the changed item is a directory rather than a file.
   */
  isFolder?: boolean;
}

/**
 * @description Single change entry returned by Azure DevOps pull request iteration changes endpoint.
 */
interface AzureDevOpsIterationChangeEntry {
  /**
   * @description Change type string (for example `'add'`, `'edit'`, `'delete'`, `'rename'`).
   */
  changeType?: string;

  /**
   * @description Modified item metadata descriptor.
   */
  item?: AzureDevOpsChangeItemDescriptor;

  /**
   * @description Original repository path prior to rename or move.
   */
  sourceServerItem?: string;
}

/**
 * @description Structure representing file changes in a pull request iteration.
 */
interface AzureDevOpsIterationChanges {
  /**
   * @description List of changed file entries.
   */
  changeEntries?: AzureDevOpsIterationChangeEntry[];

  /**
   * @description Total count of changed files.
   */
  count?: number;

  /**
   * @description Pagination skip token for the next page of changes.
   */
  nextSkip?: number;

  /**
   * @description Pagination top limit for the next page of changes.
   */
  nextTop?: number;
}

/**
 * @description Normalized response wrapper returned by Azure DevOps `filediffs` endpoint.
 */
interface AzureDevOpsFileDiffsApiResponse {
  /**
   * @description Array of file diff entries when wrapped under `value`.
   */
  value?: AzureDevOpsFileDiffEntry[];
}

/**
 * @description File diff request parameter entry posted to Azure DevOps `filediffs` API.
 */
interface AzureDevOpsFileDiffParameter {
  /**
   * @description Current repository path of the file.
   */
  path: string;

  /**
   * @description Original repository path of the file (matches `path` unless renamed).
   */
  originalPath: string;
}

/**
 * @description Outbound adapter implementing Azure DevOps REST API interactions using standard Web fetch.
 */
export class AzureDevOpsClient implements IAzureDevOpsClient {
  /**
   * @description Azure DevOps organization identifier or URL segment.
   */
  private readonly organization: string;

  /**
   * @description Personal Access Token (PAT) used for authentication.
   */
  private readonly personalAccessToken: string;

  /**
   * @description Pre-formatted HTTP Basic Authorization header value.
   */
  private readonly authorizationHeader: string;

  /**
   * @description Initializes a new Azure DevOps API client instance.
   * @param organization Azure DevOps organization name (e.g., 'example-org').
   * @param personalAccessToken Azure DevOps Personal Access Token.
   */
  public constructor(organization: string, personalAccessToken: string) {
    this.organization = (organization || "").trim();
    this.personalAccessToken = (personalAccessToken || "").trim();
    this.authorizationHeader = this.getBasicAuth(this.personalAccessToken);
  }

  /**
   * @description Formats a Personal Access Token into an HTTP Basic Authorization header string.
   * Azure DevOps Basic Authentication uses an empty username with the PAT as the password (`:PAT`).
   * @param personalAccessToken The raw or base64-encoded Personal Access Token.
   * @returns The formatted HTTP Basic header string.
   */
  private getBasicAuth(personalAccessToken: string): string {
    const trimmedToken = (personalAccessToken || "").trim();
    if (!trimmedToken) {
      return "";
    }
    try {
      const decodedToken = atob(trimmedToken);
      if (decodedToken.startsWith(":")) {
        return `Basic ${trimmedToken}`;
      }
    } catch {
      // The token is a raw string, not yet base64-encoded
    }
    return `Basic ${btoa(":" + trimmedToken)}`;
  }

  /**
   * @description Dispatches an authenticated HTTP request to the Azure DevOps REST API endpoint.
   * Enforces security checks for 401 Unauthorized, 203 Non-Authoritative, and 302 Microsoft Login redirects.
   * @param path API path relative to organization root (e.g., 'project/_apis/git/...').
   * @param options Standard fetch RequestInit options.
   * @returns Promise resolving to the HTTP Response object.
   * @throws Error if authentication credentials are missing, rejected, or redirected to login HTML.
   */
  private async fetchApi(path: string, options: RequestInit = {}): Promise<Response> {
    if (!this.personalAccessToken) {
      throw new Error(
        "PERSONAL_ACCESS_TOKEN is missing or empty! Please configure the PERSONAL_ACCESS_TOKEN secret in Cloudflare Dashboard (Workers & Pages > azure-devops-mcp-worker > Settings > Variables and Secrets).",
      );
    }
    if (!this.organization) {
      throw new Error("AZURE_DEVOPS_ORG is missing! Please configure the AZURE_DEVOPS_ORG variable in Cloudflare Worker settings.");
    }

    const apiUrl = `https://dev.azure.com/${encodeURIComponent(this.organization)}/${path}`;
    const requestHeaders = new Headers(options.headers || {});
    requestHeaders.set("Authorization", this.authorizationHeader);
    requestHeaders.set("Accept", "application/json");

    const response = await fetch(apiUrl, {
      ...options,
      headers: requestHeaders,
      redirect: "manual",
    });

    if (response.status === 302 || response.status === 401 || response.status === 203) {
      const redirectLocation = response.headers.get("Location") || "";
      throw new Error(
        `Azure DevOps Authentication Failed (HTTP ${response.status}): Access denied or redirected to Microsoft Login (${redirectLocation.slice(0, 60)}...). Please ensure PERSONAL_ACCESS_TOKEN in Cloudflare has Code (Read) permissions and is not expired, and AZURE_DEVOPS_ORG is correct.`,
      );
    }

    const contentType = (response.headers.get("Content-Type") || "").toLowerCase();
    // Allow 204 No Content and responses without a Content-Type header, rejecting only unexpected non-JSON/text/binary payloads such as HTML login pages.
    if (response.ok && response.status !== 204 && contentType.length > 0 && !contentType.includes("application/json") && !contentType.includes("text/plain") && !contentType.includes("octet-stream")) {
      throw new Error(`Azure DevOps returned HTML (${contentType}) instead of JSON. Please verify PERSONAL_ACCESS_TOKEN and AZURE_DEVOPS_ORG.`);
    }

    return response;
  }

  /**
   * @description Retrieves pull request details, optional linked work item references, and changed file summary.
   * @param project Optional project identifier or name.
   * @param repositoryId Optional repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @param includeWorkItemRefs Whether to fetch linked work items.
   * @param includeChangedFiles Whether to fetch changed files iteration summary.
   * @param top Maximum number of changed files to retrieve per iteration page.
   * @param skip Number of changed files to skip for pagination.
   * @returns Promise resolving to pull request data object, or null if not found.
   */
  public async getPullRequest(
    project: string | undefined,
    repositoryId: string | undefined,
    pullRequestId: number,
    includeWorkItemRefs: boolean,
    includeChangedFiles: boolean,
    top: number = 100,
    skip: number = 0,
  ): Promise<unknown | null> {
    let pullRequestPath: string;
    if (project && repositoryId) {
      pullRequestPath = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/pullRequests/${pullRequestId}?api-version=7.1`;
    } else if (project) {
      pullRequestPath = `${encodeURIComponent(project)}/_apis/git/pullrequests/${pullRequestId}?api-version=7.1`;
    } else {
      pullRequestPath = `_apis/git/pullrequests/${pullRequestId}?api-version=7.1`;
    }

    const response = await this.fetchApi(pullRequestPath);
    if (!response.ok) {
      return null;
    }

    const pullRequest = (await response.json()) as AzureDevOpsPullRequestDetail;

    const actualRepository = repositoryId || pullRequest.repository?.id || pullRequest.repository?.name;
    const actualProject = project || pullRequest.repository?.project?.name || pullRequest.repository?.project?.id;

    if (includeWorkItemRefs && actualRepository && actualProject) {
      const workItemResponse = await this.fetchApi(
        `${encodeURIComponent(actualProject)}/_apis/git/repositories/${encodeURIComponent(actualRepository)}/pullRequests/${pullRequestId}/workitems?api-version=7.1`,
      );
      if (workItemResponse.ok) {
        const workItemData = (await workItemResponse.json()) as AzureDevOpsWorkItemReferenceList;
        pullRequest.workItemRefs = workItemData.value || [];
      }
    }

    if (includeChangedFiles && actualRepository && actualProject) {
      const iterationResponse = await this.fetchApi(
        `${encodeURIComponent(actualProject)}/_apis/git/repositories/${encodeURIComponent(actualRepository)}/pullRequests/${pullRequestId}/iterations?api-version=7.1`,
      );
      if (iterationResponse.ok) {
        const iterationData = (await iterationResponse.json()) as AzureDevOpsIterationList;
        const iterations = iterationData.value || [];
        if (iterations.length > 0) {
          const latestIteration = iterations[iterations.length - 1];
          const changesResponse = await this.fetchApi(
            `${encodeURIComponent(actualProject)}/_apis/git/repositories/${encodeURIComponent(actualRepository)}/pullRequests/${pullRequestId}/iterations/${latestIteration.id}/changes?api-version=7.1&$top=${top}&$skip=${skip}`,
          );
          if (changesResponse.ok) {
            const changesData = (await changesResponse.json()) as AzureDevOpsIterationChanges;
            pullRequest.changedFilesSummary = {
              changeEntries: changesData.changeEntries || [],
              fileCount: changesData.count || (changesData.changeEntries || []).length,
              firstComparingIteration: Math.max(0, latestIteration.id - 1),
              secondComparingIteration: latestIteration.id,
              nextSkip: changesData.nextSkip,
              nextTop: changesData.nextTop,
            };
          }
        }
      }
    }

    return pullRequest;
  }

  /**
   * @description Resolves the Azure DevOps REST API path for fetching a single pull request given optional project/repository scopes.
   * @param project Optional project identifier or name.
   * @param repositoryId Optional repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @returns Relative Azure DevOps Git API path.
   */
  private buildPullRequestDetailPath(project: string | undefined, repositoryId: string | undefined, pullRequestId: number): string {
    if (project && repositoryId) {
      return `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/pullRequests/${pullRequestId}?api-version=${AZURE_DEVOPS_PULL_REQUEST_API_VERSIONS.STABLE_GIT_API_VERSION}`;
    }
    if (project) {
      return `${encodeURIComponent(project)}/_apis/git/pullrequests/${pullRequestId}?api-version=${AZURE_DEVOPS_PULL_REQUEST_API_VERSIONS.STABLE_GIT_API_VERSION}`;
    }
    return `_apis/git/pullrequests/${pullRequestId}?api-version=${AZURE_DEVOPS_PULL_REQUEST_API_VERSIONS.STABLE_GIT_API_VERSION}`;
  }

  /**
   * @description Calls Azure DevOps server-side `filediffs` API using preview version first and falling back to stable `7.1`
   * when needed, returning `null` if the endpoint is unavailable so callers can gracefully degrade to metadata.
   * @param project Resolved project identifier or name.
   * @param repositoryId Resolved repository identifier or name.
   * @param baseVersionCommit Base commit SHA-1 identifier.
   * @param targetVersionCommit Target commit SHA-1 identifier.
   * @param fileDiffParameters File path pairs to diff server-side.
   * @returns Promise resolving to array of `AzureDevOpsFileDiffEntry`, or `null` if `filediffs` is unsupported or fails.
   */
  private async fetchFileDiffsWithFallback(
    project: string,
    repositoryId: string,
    baseVersionCommit: string,
    targetVersionCommit: string,
    fileDiffParameters: readonly AzureDevOpsFileDiffParameter[],
  ): Promise<AzureDevOpsFileDiffEntry[] | null> {
    if (fileDiffParameters.length === 0) {
      return [];
    }

    const requestBody = JSON.stringify({
      baseVersionCommit,
      targetVersionCommit,
      fileDiffParams: fileDiffParameters,
    });

    const apiVersionsToTry = [AZURE_DEVOPS_PULL_REQUEST_API_VERSIONS.FILE_DIFFS_PREVIEW_API_VERSION, AZURE_DEVOPS_PULL_REQUEST_API_VERSIONS.STABLE_GIT_API_VERSION];

    for (const apiVersion of apiVersionsToTry) {
      const endpointPath = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/filediffs?api-version=${apiVersion}`;
      const response = await this.fetchApi(endpointPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: requestBody,
      });

      if (response.ok) {
        const parsedPayload = (await response.json()) as AzureDevOpsFileDiffEntry[] | AzureDevOpsFileDiffsApiResponse;
        if (Array.isArray(parsedPayload)) {
          return parsedPayload;
        }
        return Array.isArray(parsedPayload.value) ? parsedPayload.value : [];
      }

      // Only retry with the fallback api-version on 400/404; other error statuses fall back gracefully to metadata.
      if (response.status !== 400 && response.status !== 404) {
        return null;
      }
    }

    return null;
  }

  /**
   * @description Retrieves pull request iteration file changes along with optional server-computed diff blocks
   * and bounded unified diff line content for 100% remote code review without cloning the repository.
   * @param options Request options specifying pull request, iteration, pagination, and diff inclusion flags.
   * @returns Promise resolving to structured pull request changes payload, or null if pull request or iteration is not found.
   */
  public async getPullRequestChanges(options: PullRequestChangesRequestOptions): Promise<PullRequestChangesPayload | null> {
    const pullRequestDetailPath = this.buildPullRequestDetailPath(options.project, options.repositoryId, options.pullRequestId);
    const pullRequestResponse = await this.fetchApi(pullRequestDetailPath);
    if (!pullRequestResponse.ok) {
      return null;
    }

    const pullRequest = (await pullRequestResponse.json()) as AzureDevOpsPullRequestDetail;
    const resolvedRepository = options.repositoryId || pullRequest.repository?.name || pullRequest.repository?.id;
    const resolvedProject = options.project || pullRequest.repository?.project?.name || pullRequest.repository?.project?.id;
    if (!resolvedRepository || !resolvedProject) {
      return null;
    }

    const iterationsPath = `${encodeURIComponent(resolvedProject)}/_apis/git/repositories/${encodeURIComponent(resolvedRepository)}/pullRequests/${options.pullRequestId}/iterations?api-version=${AZURE_DEVOPS_PULL_REQUEST_API_VERSIONS.STABLE_GIT_API_VERSION}`;
    const iterationsResponse = await this.fetchApi(iterationsPath);
    if (!iterationsResponse.ok) {
      return null;
    }

    const iterationListPayload = (await iterationsResponse.json()) as AzureDevOpsIterationList;
    const iterations = iterationListPayload.value || [];
    if (iterations.length === 0) {
      return null;
    }

    const selectedIteration = options.iterationId !== undefined ? iterations.find((iterationItem) => iterationItem.id === options.iterationId) : iterations[iterations.length - 1];
    if (!selectedIteration) {
      return null;
    }

    const comparisonIteration = options.compareTo !== undefined ? iterations.find((iterationItem) => iterationItem.id === options.compareTo) : undefined;
    const targetCommitId = selectedIteration.sourceRefCommit?.commitId || pullRequest.lastMergeSourceCommit?.commitId;
    const baseCommitId =
      comparisonIteration?.sourceRefCommit?.commitId || selectedIteration.commonRefCommit?.commitId || selectedIteration.targetRefCommit?.commitId || pullRequest.lastMergeTargetCommit?.commitId;

    const requestedTop = options.top ?? PULL_REQUEST_DIFF_LIMITS.DEFAULT_TOP;
    const requestedSkip = options.skip ?? 0;
    let changesPath = `${encodeURIComponent(resolvedProject)}/_apis/git/repositories/${encodeURIComponent(resolvedRepository)}/pullRequests/${options.pullRequestId}/iterations/${selectedIteration.id}/changes?api-version=${AZURE_DEVOPS_PULL_REQUEST_API_VERSIONS.STABLE_GIT_API_VERSION}&$top=${requestedTop}&$skip=${requestedSkip}`;
    if (options.compareTo !== undefined) {
      changesPath += `&$compareTo=${options.compareTo}`;
    }

    const changesResponse = await this.fetchApi(changesPath);
    if (!changesResponse.ok) {
      return null;
    }

    const changesPayload = (await changesResponse.json()) as AzureDevOpsIterationChanges;
    const rawChangeEntries = changesPayload.changeEntries || [];
    const fileEntries = rawChangeEntries.filter((entry) => !entry.item?.isFolder && Boolean(entry.item?.path || entry.sourceServerItem));
    const totalChangeCount = changesPayload.count ?? fileEntries.length;

    if (!options.includeDiffs) {
      const metadataOnlyChanges: FormattedPullRequestFileChange[] = fileEntries.map((entry) => ({
        path: entry.item?.path || entry.sourceServerItem || "",
        ...(entry.sourceServerItem && entry.sourceServerItem !== entry.item?.path ? { originalPath: entry.sourceServerItem } : {}),
        changeType: entry.changeType || AzureDevOpsFileChangeType.Edit,
        ...(entry.item?.objectId ? { objectId: entry.item.objectId } : {}),
        ...(entry.item?.originalObjectId ? { originalObjectId: entry.item.originalObjectId } : {}),
      }));

      return {
        pullRequestId: options.pullRequestId,
        project: resolvedProject,
        repositoryId: resolvedRepository,
        iterationId: selectedIteration.id,
        ...(options.compareTo !== undefined ? { compareTo: options.compareTo } : {}),
        ...(baseCommitId ? { baseCommitId } : {}),
        ...(targetCommitId ? { targetCommitId } : {}),
        totalChangeCount,
        diffFilesProcessed: 0,
        diffTruncated: false,
        remainingFilesCount: 0,
        ...(changesPayload.nextSkip !== undefined ? { nextSkip: changesPayload.nextSkip } : {}),
        ...(changesPayload.nextTop !== undefined ? { nextTop: changesPayload.nextTop } : {}),
        changes: metadataOnlyChanges,
      };
    }

    const warnings: string[] = [];
    const diffEligibleEntries = fileEntries.slice(0, PULL_REQUEST_DIFF_LIMITS.MAX_DIFF_FILES_PER_REQUEST);
    const omittedEntries = fileEntries.slice(PULL_REQUEST_DIFF_LIMITS.MAX_DIFF_FILES_PER_REQUEST);
    const diffTruncated = omittedEntries.length > 0;
    if (diffTruncated) {
      warnings.push(PULL_REQUEST_DIFF_MESSAGES.FILES_PER_REQUEST_CAPPED);
    }

    // Request server-side lineDiffBlocks only for edit/rename entries when both base and target commit IDs are available.
    const editOrRenameEntries = diffEligibleEntries.filter((entry) => {
      const normalizedType = (entry.changeType || "").trim().toLowerCase();
      return normalizedType === AzureDevOpsFileChangeType.Edit || normalizedType === AzureDevOpsFileChangeType.Rename;
    });

    const diffBlocksByPath = new Map<string, AzureDevOpsFileDiffEntry>();
    if (baseCommitId && targetCommitId && editOrRenameEntries.length > 0) {
      const fileDiffParameters: AzureDevOpsFileDiffParameter[] = editOrRenameEntries.map((entry) => {
        const currentPath = entry.item?.path || entry.sourceServerItem || "";
        return {
          path: currentPath,
          originalPath: entry.sourceServerItem || currentPath,
        };
      });

      const serverDiffEntries = await this.fetchFileDiffsWithFallback(resolvedProject, resolvedRepository, baseCommitId, targetCommitId, fileDiffParameters);
      if (serverDiffEntries === null) {
        warnings.push(PULL_REQUEST_DIFF_MESSAGES.FILE_DIFFS_UNAVAILABLE_FALLBACK);
      } else {
        for (const diffEntry of serverDiffEntries) {
          if (diffEntry.path) {
            diffBlocksByPath.set(diffEntry.path, diffEntry);
          }
        }
      }
    }

    const formattedDiffChanges = await Promise.all(
      diffEligibleEntries.map(async (entry): Promise<FormattedPullRequestFileChange> => {
        const currentPath = entry.item?.path || entry.sourceServerItem || "";
        const originalPath = entry.sourceServerItem || currentPath;
        const changeType = entry.changeType || AzureDevOpsFileChangeType.Edit;
        const normalizedType = changeType.trim().toLowerCase();
        const fileDiffEntry = diffBlocksByPath.get(currentPath);
        const lineDiffBlocks = fileDiffEntry?.lineDiffBlocks;

        let originalContent: string | null = null;
        let modifiedContent: string | null = null;

        if (options.includeLineContent) {
          if (normalizedType === AzureDevOpsFileChangeType.Add && targetCommitId) {
            modifiedContent = await this.getFileContent(resolvedProject, resolvedRepository, currentPath, targetCommitId, "Commit");
          } else if (normalizedType === AzureDevOpsFileChangeType.Delete && baseCommitId) {
            originalContent = await this.getFileContent(resolvedProject, resolvedRepository, originalPath, baseCommitId, "Commit");
          } else if (
            (normalizedType === AzureDevOpsFileChangeType.Edit || normalizedType === AzureDevOpsFileChangeType.Rename) &&
            baseCommitId &&
            targetCommitId &&
            lineDiffBlocks &&
            lineDiffBlocks.length > 0
          ) {
            [originalContent, modifiedContent] = await Promise.all([
              this.getFileContent(resolvedProject, resolvedRepository, originalPath, baseCommitId, "Commit"),
              this.getFileContent(resolvedProject, resolvedRepository, currentPath, targetCommitId, "Commit"),
            ]);
          }
        }

        const formattedChange = formatFileDiffFromBlocks({
          filePath: currentPath,
          originalPath: entry.sourceServerItem,
          changeType,
          originalContent,
          modifiedContent,
          lineDiffBlocks,
        });

        return {
          ...formattedChange,
          ...(entry.item?.objectId ? { objectId: entry.item.objectId } : {}),
          ...(entry.item?.originalObjectId ? { originalObjectId: entry.item.originalObjectId } : {}),
        };
      }),
    );

    const omittedMetadataChanges: FormattedPullRequestFileChange[] = omittedEntries.map((entry) => ({
      path: entry.item?.path || entry.sourceServerItem || "",
      ...(entry.sourceServerItem && entry.sourceServerItem !== entry.item?.path ? { originalPath: entry.sourceServerItem } : {}),
      changeType: entry.changeType || AzureDevOpsFileChangeType.Edit,
      ...(entry.item?.objectId ? { objectId: entry.item.objectId } : {}),
      ...(entry.item?.originalObjectId ? { originalObjectId: entry.item.originalObjectId } : {}),
      truncated: true,
      truncationReason: PULL_REQUEST_DIFF_MESSAGES.FILES_PER_REQUEST_CAPPED,
    }));

    return {
      pullRequestId: options.pullRequestId,
      project: resolvedProject,
      repositoryId: resolvedRepository,
      iterationId: selectedIteration.id,
      ...(options.compareTo !== undefined ? { compareTo: options.compareTo } : {}),
      ...(baseCommitId ? { baseCommitId } : {}),
      ...(targetCommitId ? { targetCommitId } : {}),
      totalChangeCount,
      diffFilesProcessed: diffEligibleEntries.length,
      diffTruncated,
      remainingFilesCount: omittedEntries.length,
      ...(changesPayload.nextSkip !== undefined ? { nextSkip: changesPayload.nextSkip } : {}),
      ...(changesPayload.nextTop !== undefined ? { nextTop: changesPayload.nextTop } : {}),
      changes: [...formattedDiffChanges, ...omittedMetadataChanges],
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  /**
   * @description Lists pull requests filtered by status, repository, and project.
   * @param project Optional project identifier or name.
   * @param repositoryId Optional repository identifier or name.
   * @param status Pull request status filter ('active', 'completed', 'abandoned', 'all').
   * @param top Maximum number of pull requests to return.
   * @param skip Number of pull requests to skip for pagination.
   * @returns Promise resolving to list of pull requests, or null if query fails.
   */
  public async listPullRequests(project: string | undefined, repositoryId: string | undefined, status: string = "active", top: number = 100, skip: number = 0): Promise<unknown | null> {
    let url: string;
    if (project && repositoryId) {
      url = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/pullrequests?searchCriteria.status=${status}&$top=${top}&$skip=${skip}&api-version=7.1`;
    } else if (project) {
      url = `${encodeURIComponent(project)}/_apis/git/pullrequests?searchCriteria.status=${status}&$top=${top}&$skip=${skip}&api-version=7.1`;
    } else {
      url = `_apis/git/pullrequests?searchCriteria.status=${status}&$top=${top}&$skip=${skip}&api-version=7.1`;
    }

    const response = await this.fetchApi(url);
    if (!response.ok) {
      return null;
    }
    return response.json();
  }

  /**
   * @description Retrieves review discussion threads for a specific pull request.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @returns Promise resolving to list of discussion threads, or null if not found.
   */
  public async getPullRequestThreads(project: string, repositoryId: string, pullRequestId: number): Promise<unknown | null> {
    const url = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/pullRequests/${pullRequestId}/threads?api-version=7.1`;
    const response = await this.fetchApi(url);
    if (!response.ok) {
      return null;
    }
    return response.json();
  }

  /**
   * @description Reads raw text content of a file from a repository at a specific branch, tag, or commit.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param path Relative path to the file within the repository.
   * @param version Optional branch name, tag, or commit SHA.
   * @param versionType Version descriptor type ('Branch', 'Tag', 'Commit').
   * @returns Promise resolving to file text content, or null if not found.
   */
  public async getFileContent(project: string, repositoryId: string, path: string, version?: string, versionType: string = "Branch"): Promise<string | null> {
    let url = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/items?path=${encodeURIComponent(path)}&includeContent=true&api-version=7.1`;
    if (version) {
      url += `&versionDescriptor.version=${encodeURIComponent(version)}&versionDescriptor.versionType=${encodeURIComponent(versionType)}`;
    }

    const response = await this.fetchApi(url);
    if (!response.ok) {
      return null;
    }
    return response.text();
  }

  /**
   * @description Lists directory contents or tree items from a repository at a specific path.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param path Directory path within the repository.
   * @param version Optional branch name, tag, or commit SHA.
   * @param versionType Version descriptor type ('Branch', 'Tag', 'Commit').
   * @param recursive Whether to list directory items recursively.
   * @returns Promise resolving to directory entries listing, or null if not found.
   */
  public async listDirectory(project: string, repositoryId: string, path: string = "/", version?: string, versionType: string = "Branch", recursive: boolean = false): Promise<unknown | null> {
    let url = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/items?scopePath=${encodeURIComponent(path)}&recursionLevel=${recursive ? "full" : "oneLevel"}&api-version=7.1`;
    if (version) {
      url += `&versionDescriptor.version=${encodeURIComponent(version)}&versionDescriptor.versionType=${encodeURIComponent(versionType)}`;
    }

    const response = await this.fetchApi(url);
    if (!response.ok) {
      return null;
    }
    return response.json();
  }

  /**
   * @description Retrieves a single work item by its identifier with expandable fields and relations.
   * @param workItemId Numerical work item identifier.
   * @param project Optional project identifier or name.
   * @param expand Expansion level ('None', 'Relations', 'Fields', 'Links', 'All').
   * @returns Promise resolving to work item object, or null if not found.
   */
  public async getWorkItem(workItemId: number, project?: string, expand: string = "All"): Promise<unknown | null> {
    const projectPathPrefix = project ? `${encodeURIComponent(project)}/` : "";
    const response = await this.fetchApi(`${projectPathPrefix}_apis/wit/workitems/${workItemId}?$expand=${expand}&api-version=7.1`);
    if (!response.ok) {
      return null;
    }
    return response.json();
  }

  /**
   * @description Retrieves multiple work items in a single batch request by their identifiers.
   * @param workItemIds Array of numerical work item identifiers.
   * @param project Optional project identifier or name.
   * @param expand Expansion level ('None', 'Relations', 'Fields', 'Links', 'All').
   * @returns Promise resolving to batch work items response, or null if not found.
   */
  public async getWorkItemsBatch(workItemIds: number[], project?: string, expand: string = "All"): Promise<unknown | null> {
    const projectPathPrefix = project ? `${encodeURIComponent(project)}/` : "";
    const response = await this.fetchApi(`${projectPathPrefix}_apis/wit/workitems?ids=${workItemIds.join(",")}&$expand=${expand}&api-version=7.1`);
    if (!response.ok) {
      return null;
    }
    return response.json();
  }

  /**
   * @description Executes a Work Item Query Language (WIQL) query.
   * @param query The WIQL query string to execute.
   * @param project Optional project identifier or name.
   * @param top Maximum number of query results to return.
   * @returns Promise resolving to query execution results, or null if query fails.
   */
  public async executeWiql(query: string, project?: string, top: number = 100): Promise<unknown | null> {
    const projectPathPrefix = project ? `${encodeURIComponent(project)}/` : "";
    const response = await this.fetchApi(`${projectPathPrefix}_apis/wit/wiql?$top=${top}&api-version=7.1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    if (!response.ok) {
      return null;
    }
    return response.json();
  }

  /**
   * @description Lists projects within the Azure DevOps organization.
   * @param stateFilter Project state filter ('all', 'wellFormed', 'createPending', 'deleted').
   * @param top Maximum number of projects to return.
   * @param skip Number of projects to skip for pagination.
   * @returns Promise resolving to list of projects, or null if query fails.
   */
  public async listProjects(stateFilter: string = "wellFormed", top: number = 100, skip: number = 0): Promise<unknown | null> {
    const response = await this.fetchApi(`_apis/projects?stateFilter=${stateFilter}&$top=${top}&$skip=${skip}&api-version=7.1`);
    if (!response.ok) {
      return null;
    }
    return response.json();
  }

  /**
   * @description Lists teams configured within a specific project.
   * @param project Project identifier or name.
   * @param top Maximum number of teams to return.
   * @param skip Number of teams to skip for pagination.
   * @returns Promise resolving to list of project teams, or null if query fails.
   */
  public async listProjectTeams(project: string, top: number = 100, skip: number = 0): Promise<unknown | null> {
    const response = await this.fetchApi(`_apis/projects/${encodeURIComponent(project)}/teams?$top=${top}&$skip=${skip}&api-version=7.1`);
    if (!response.ok) {
      return null;
    }
    return response.json();
  }

  /**
   * @description Lists build execution history for an Azure DevOps project.
   * @param project Project identifier or name.
   * @param definitionId Optional build pipeline definition identifier.
   * @param statusFilter Optional build status filter.
   * @param top Maximum number of builds to return.
   * @returns Promise resolving to list of builds, or null if query fails.
   */
  public async listBuilds(project: string, definitionId?: number, statusFilter?: string, top: number = 50): Promise<unknown | null> {
    let url = `${encodeURIComponent(project)}/_apis/build/builds?$top=${top}&api-version=7.1`;
    if (definitionId) {
      url += `&definitions=${definitionId}`;
    }
    if (statusFilter) {
      url += `&statusFilter=${encodeURIComponent(statusFilter)}`;
    }

    const response = await this.fetchApi(url);
    if (!response.ok) {
      return null;
    }
    return response.json();
  }

  /**
   * @description Retrieves the raw log output of a specific build step or task.
   * @param project Project identifier or name.
   * @param buildId Numerical build execution identifier.
   * @param logId Numerical log identifier within the build run.
   * @returns Promise resolving to raw log text, or null if not found.
   */
  public async getBuildLog(project: string, buildId: number, logId: number): Promise<string | null> {
    const url = `${encodeURIComponent(project)}/_apis/build/builds/${buildId}/logs/${logId}?api-version=7.1`;
    const response = await this.fetchApi(url);
    if (!response.ok) {
      return null;
    }
    return response.text();
  }

  /**
   * @description Creates a new review discussion thread on a pull request with optional line context.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @param commentContent Markdown text content of the thread root comment.
   * @param filePath Optional relative file path for an inline code comment.
   * @param lineNumber Optional line number for an inline code comment.
   * @param status Initial thread status ('active', 'fixed', 'resolved', 'wontfix', 'closed', 'bydesign', 'pending', or numeric code).
   * @returns Promise resolving to created thread JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  public async createPullRequestThread(
    project: string,
    repositoryId: string,
    pullRequestId: number,
    commentContent: string,
    filePath?: string,
    lineNumber?: number,
    status: string | number = 1,
  ): Promise<unknown> {
    const url = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/pullRequests/${pullRequestId}/threads?api-version=7.1`;

    const comments = [{ parentCommentId: 0, content: commentContent, commentType: 1 }];
    const statusMap: Record<string, number> = {
      unknown: 0,
      active: 1,
      fixed: 2,
      resolved: 2,
      wontfix: 3,
      closed: 4,
      bydesign: 5,
      pending: 6,
    };
    const resolvedStatusCode = typeof status === "string" ? (statusMap[status.toLowerCase()] ?? 1) : status;
    const requestPayload: Record<string, unknown> = { comments, status: resolvedStatusCode };

    if (filePath && lineNumber) {
      requestPayload.threadContext = {
        filePath,
        rightFileStart: { line: lineNumber, offset: 1 },
        rightFileEnd: { line: lineNumber, offset: 1 },
      };
    }

    const response = await this.fetchApi(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestPayload),
    });
    if (!response.ok) {
      const errorResponseText = await response.text();
      throw new Error(`Failed to create pull request thread on PR #${pullRequestId} (${response.status}): ${errorResponseText}`);
    }
    return response.json();
  }

  /**
   * @description Appends a reply comment to an existing review discussion thread on a pull request.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @param threadId Numerical discussion thread identifier.
   * @param commentContent Markdown text content of the reply comment.
   * @param parentCommentId Numerical identifier of the parent comment within the thread (defaults to 1).
   * @returns Promise resolving to created reply comment JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  public async replyPullRequestThread(project: string, repositoryId: string, pullRequestId: number, threadId: number, commentContent: string, parentCommentId: number = 1): Promise<unknown> {
    const url = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/pullRequests/${pullRequestId}/threads/${threadId}/comments?api-version=7.1`;
    const response = await this.fetchApi(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: commentContent,
        parentCommentId: parentCommentId || 1,
        commentType: 1,
      }),
    });
    if (!response.ok) {
      const errorResponseText = await response.text();
      throw new Error(`Failed to reply to pull request thread #${threadId} on PR #${pullRequestId} (${response.status}): ${errorResponseText}`);
    }
    return response.json();
  }

  /**
   * @description Updates the comment text of an existing comment within a pull request thread.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @param threadId Numerical discussion thread identifier.
   * @param commentId Numerical comment identifier within the thread.
   * @param commentContent Updated Markdown text content.
   * @returns Promise resolving to updated comment JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  public async updatePullRequestComment(project: string, repositoryId: string, pullRequestId: number, threadId: number, commentId: number, commentContent: string): Promise<unknown> {
    const url = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/pullRequests/${pullRequestId}/threads/${threadId}/comments/${commentId}?api-version=7.1`;
    const response = await this.fetchApi(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: commentContent,
      }),
    });
    if (!response.ok) {
      const errorResponseText = await response.text();
      throw new Error(`Failed to update pull request comment #${commentId} in thread #${threadId} on PR #${pullRequestId} (${response.status}): ${errorResponseText}`);
    }
    return response.json();
  }

  /**
   * @description Updates the status of an existing pull request review discussion thread.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @param threadId Numerical discussion thread identifier.
   * @param status Target status string or numeric code ('active', 'fixed', 'resolved', 'wontfix', 'closed', etc.).
   * @returns Promise resolving to updated thread JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  public async updatePullRequestThreadStatus(project: string, repositoryId: string, pullRequestId: number, threadId: number, status: string | number): Promise<unknown> {
    const statusMap: Record<string, number> = {
      unknown: 0,
      active: 1,
      fixed: 2,
      resolved: 2,
      wontfix: 3,
      closed: 4,
      bydesign: 5,
      pending: 6,
    };
    const resolvedStatusCode = typeof status === "string" ? (statusMap[status.toLowerCase()] ?? status) : status;
    const url = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/pullRequests/${pullRequestId}/threads/${threadId}?api-version=7.1`;
    const response = await this.fetchApi(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: resolvedStatusCode,
      }),
    });
    if (!response.ok) {
      const errorResponseText = await response.text();
      throw new Error(`Failed to update pull request thread #${threadId} status on PR #${pullRequestId} (${response.status}): ${errorResponseText}`);
    }
    return response.json();
  }

  /**
   * @description Creates a new work item using JSON Patch operations with optional parent hierarchy linking.
   * @param project Project identifier or name.
   * @param workItemType Type of work item to create (e.g., 'Task', 'Bug', 'User Story').
   * @param fields Dictionary of field values to set on the work item.
   * @param parentWorkItemId Optional parent work item identifier for hierarchy linking.
   * @returns Promise resolving to created work item JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  public async createWorkItem(project: string, workItemType: string, fields: Record<string, unknown>, parentWorkItemId?: number): Promise<unknown> {
    const patchOperations = buildJsonPatch(fields);
    if (parentWorkItemId) {
      patchOperations.push({
        op: "add",
        path: "/relations/-",
        value: {
          rel: "System.LinkTypes.Hierarchy-Reverse",
          url: `https://dev.azure.com/${encodeURIComponent(this.organization)}/_apis/wit/workitems/${parentWorkItemId}`,
          attributes: { comment: "Parent work item" },
        },
      });
    }

    const url = `${encodeURIComponent(project)}/_apis/wit/workitems/$${encodeURIComponent(workItemType)}?api-version=7.1`;
    const response = await this.fetchApi(url, {
      method: "POST",
      headers: { "Content-Type": "application/json-patch+json" },
      body: JSON.stringify(patchOperations),
    });
    if (!response.ok) {
      const errorResponseText = await response.text();
      throw new Error(`Failed to create work item (${response.status}): ${errorResponseText}`);
    }
    return response.json();
  }

  /**
   * @description Updates fields on an existing work item using JSON Patch operations.
   * @param workItemId Numerical work item identifier.
   * @param fields Dictionary of field values to update.
   * @param project Optional project identifier or name.
   * @returns Promise resolving to updated work item JSON payload.
   * @throws Error if no fields are provided or Azure DevOps returns an HTTP error response.
   */
  public async updateWorkItem(workItemId: number, fields: Record<string, unknown>, project?: string): Promise<unknown> {
    const patchOperations = buildJsonPatch(fields);
    if (patchOperations.length === 0) {
      throw new Error("No fields provided to update work item.");
    }

    let url = `_apis/wit/workitems/${workItemId}?api-version=7.1`;
    if (project) {
      url = `${encodeURIComponent(project)}/${url}`;
    }

    const response = await this.fetchApi(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json-patch+json" },
      body: JSON.stringify(patchOperations),
    });
    if (!response.ok) {
      const errorResponseText = await response.text();
      throw new Error(`Failed to update work item #${workItemId} (${response.status}): ${errorResponseText}`);
    }
    return response.json();
  }

  /**
   * @description Posts a discussion comment to an Azure DevOps work item.
   * @param project Project identifier or name.
   * @param workItemId Numerical work item identifier.
   * @param commentText Text content of the comment to post.
   * @returns Promise resolving to created comment JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  public async addWorkItemComment(project: string, workItemId: number, commentText: string): Promise<unknown> {
    const url = `${encodeURIComponent(project)}/_apis/wit/workitems/${workItemId}/comments?api-version=7.1-preview.3`;
    const response = await this.fetchApi(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: commentText }),
    });
    if (!response.ok) {
      const errorResponseText = await response.text();
      throw new Error(`Failed to add comment to work item #${workItemId} (${response.status}): ${errorResponseText}`);
    }
    return response.json();
  }

  /**
   * @description Creates a new Git pull request with optional linked work items.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param sourceRefName Source branch reference (e.g., 'feature/my-branch' or 'refs/heads/feature/my-branch').
   * @param targetRefName Target branch reference (e.g., 'master' or 'main').
   * @param title Title of the pull request.
   * @param description Detailed Markdown description for the pull request.
   * @param isDraft Whether to create the pull request as a draft.
   * @param workItemIds Optional array of work item identifiers to link to the pull request.
   * @returns Promise resolving to created pull request JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  public async createPullRequest(
    project: string,
    repositoryId: string,
    sourceRefName: string,
    targetRefName: string,
    title: string,
    description: string,
    isDraft: boolean = false,
    workItemIds: number[] = [],
  ): Promise<unknown> {
    const url = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/pullrequests?api-version=7.1`;
    const requestPayload: Record<string, unknown> = {
      sourceRefName: sourceRefName.startsWith("refs/heads/") ? sourceRefName : `refs/heads/${sourceRefName}`,
      targetRefName: targetRefName.startsWith("refs/heads/") ? targetRefName : `refs/heads/${targetRefName}`,
      title,
      description: description || "",
      isDraft: Boolean(isDraft),
    };

    if (workItemIds && workItemIds.length > 0) {
      requestPayload.workItemRefs = workItemIds.map((workItemId) => ({ id: String(workItemId) }));
    }

    const response = await this.fetchApi(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestPayload),
    });
    if (!response.ok) {
      const errorResponseText = await response.text();
      throw new Error(`Failed to create pull request (${response.status}): ${errorResponseText}`);
    }
    return response.json();
  }

  /**
   * @description Updates status, title, or description of an existing pull request.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @param status Updated status ('active', 'abandoned', 'completed').
   * @param title Updated pull request title.
   * @param description Updated pull request description.
   * @returns Promise resolving to updated pull request JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  public async updatePullRequest(project: string, repositoryId: string, pullRequestId: number, status?: string, title?: string, description?: string): Promise<unknown> {
    const url = `${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/pullrequests/${pullRequestId}?api-version=7.1`;
    const requestPayload: Record<string, unknown> = {};
    if (status) {
      requestPayload.status = status;
    }
    if (title) {
      requestPayload.title = title;
    }
    if (description !== undefined) {
      requestPayload.description = description;
    }

    const response = await this.fetchApi(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestPayload),
    });
    if (!response.ok) {
      const errorResponseText = await response.text();
      throw new Error(`Failed to update pull request #${pullRequestId} (${response.status}): ${errorResponseText}`);
    }
    return response.json();
  }
}
