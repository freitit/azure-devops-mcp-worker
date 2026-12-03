import type { PullRequestChangesPayload, PullRequestChangesRequestOptions } from "../models/pull-request-diff.model";

/**
 * @description Outbound port contract defining interactions with the Azure DevOps REST API.
 */
export interface IAzureDevOpsClient {
  /**
   * @description Retrieves details for a specific pull request, with optional linked work items and changed files.
   * @param project Optional project identifier or name.
   * @param repositoryId Optional repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @param includeWorkItemRefs Whether to fetch linked work items.
   * @param includeChangedFiles Whether to fetch changed file iteration summary.
   * @param top Maximum number of changed files to retrieve per iteration page.
   * @param skip Number of changed files to skip for pagination.
   * @returns Promise resolving to pull request data object, or null if not found.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  getPullRequest(
    project: string | undefined,
    repositoryId: string | undefined,
    pullRequestId: number,
    includeWorkItemRefs: boolean,
    includeChangedFiles: boolean,
    top?: number,
    skip?: number,
  ): Promise<unknown | null>;

  /**
   * @description Retrieves pull request iteration file changes along with optional server-computed diff blocks
   * and bounded unified diff line content.
   * @param options Request options specifying pull request, iteration, pagination, and diff inclusion flags.
   * @returns Promise resolving to structured pull request changes payload, or null if pull request/iteration is not found.
   * @throws Error if Azure DevOps returns an authentication or unexpected HTTP error response.
   */
  getPullRequestChanges(options: PullRequestChangesRequestOptions): Promise<PullRequestChangesPayload | null>;

  /**
   * @description Lists pull requests filtered by status, repository, and project.
   * @param project Optional project identifier or name.
   * @param repositoryId Optional repository identifier or name.
   * @param status Pull request status filter ('active', 'completed', 'abandoned', 'all').
   * @param top Maximum number of pull requests to return.
   * @param skip Number of pull requests to skip for pagination.
   * @returns Promise resolving to list of pull requests, or null if query fails.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  listPullRequests(project: string | undefined, repositoryId: string | undefined, status?: string, top?: number, skip?: number): Promise<unknown | null>;

  /**
   * @description Retrieves review discussion threads for a specific pull request.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @returns Promise resolving to list of discussion threads, or null if not found.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  getPullRequestThreads(project: string, repositoryId: string, pullRequestId: number): Promise<unknown | null>;

  /**
   * @description Reads raw text content of a file from a repository at a specific branch, tag, or commit.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param path Relative path to the file within the repository.
   * @param version Optional branch name, tag, or commit SHA.
   * @param versionType Version descriptor type ('Branch', 'Tag', 'Commit').
   * @returns Promise resolving to file text content, or null if not found.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  getFileContent(project: string, repositoryId: string, path: string, version?: string, versionType?: string): Promise<string | null>;

  /**
   * @description Lists directory contents or tree items from a repository at a specific path.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param path Directory path within the repository.
   * @param version Optional branch name, tag, or commit SHA.
   * @param versionType Version descriptor type ('Branch', 'Tag', 'Commit').
   * @param recursive Whether to list directory items recursively.
   * @returns Promise resolving to directory entries listing, or null if not found.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  listDirectory(project: string, repositoryId: string, path?: string, version?: string, versionType?: string, recursive?: boolean): Promise<unknown | null>;

  /**
   * @description Retrieves a single work item by its identifier with expandable fields and relations.
   * @param workItemId Numerical work item identifier.
   * @param project Optional project identifier or name.
   * @param expand Expansion level ('None', 'Relations', 'Fields', 'Links', 'All').
   * @returns Promise resolving to work item object, or null if not found.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  getWorkItem(workItemId: number, project?: string, expand?: string): Promise<unknown | null>;

  /**
   * @description Retrieves multiple work items in a single batch request by their identifiers.
   * @param workItemIds Array of numerical work item identifiers.
   * @param project Optional project identifier or name.
   * @param expand Expansion level ('None', 'Relations', 'Fields', 'Links', 'All').
   * @returns Promise resolving to batch work items response, or null if not found.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  getWorkItemsBatch(workItemIds: number[], project?: string, expand?: string): Promise<unknown | null>;

  /**
   * @description Executes a Work Item Query Language (WIQL) query.
   * @param query The WIQL query string to execute.
   * @param project Optional project identifier or name.
   * @param top Maximum number of query results to return.
   * @returns Promise resolving to query execution results, or null if query fails.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  executeWiql(query: string, project?: string, top?: number): Promise<unknown | null>;

  /**
   * @description Lists projects within the Azure DevOps organization.
   * @param stateFilter Project state filter ('all', 'wellFormed', 'createPending', 'deleted').
   * @param top Maximum number of projects to return.
   * @param skip Number of projects to skip for pagination.
   * @returns Promise resolving to list of projects, or null if query fails.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  listProjects(stateFilter?: string, top?: number, skip?: number): Promise<unknown | null>;

  /**
   * @description Lists teams configured within a specific project.
   * @param project Project identifier or name.
   * @param top Maximum number of teams to return.
   * @param skip Number of teams to skip for pagination.
   * @returns Promise resolving to list of project teams, or null if query fails.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  listProjectTeams(project: string, top?: number, skip?: number): Promise<unknown | null>;

  /**
   * @description Lists build execution history for an Azure DevOps project.
   * @param project Project identifier or name.
   * @param definitionId Optional build pipeline definition identifier.
   * @param statusFilter Optional build status filter.
   * @param top Maximum number of builds to return.
   * @returns Promise resolving to list of builds, or null if query fails.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  listBuilds(project: string, definitionId?: number, statusFilter?: string, top?: number): Promise<unknown | null>;

  /**
   * @description Retrieves the raw log output of a specific build step or task.
   * @param project Project identifier or name.
   * @param buildId Numerical build execution identifier.
   * @param logId Numerical log identifier within the build run.
   * @returns Promise resolving to raw log text, or null if not found.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  getBuildLog(project: string, buildId: number, logId: number): Promise<string | null>;

  /**
   * @description Creates a new review discussion thread on a pull request with optional line context.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @param commentContent Markdown text content of the thread root comment.
   * @param filePath Optional relative file path for an inline code comment.
   * @param lineNumber Optional line number for an inline code comment.
   * @param status Initial thread status (e.g., 'active', 'fixed', 1, 2).
   * @returns Promise resolving to created thread JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  createPullRequestThread(project: string, repositoryId: string, pullRequestId: number, commentContent: string, filePath?: string, lineNumber?: number, status?: string | number): Promise<unknown>;

  /**
   * @description Appends a reply comment to an existing review discussion thread on a pull request.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @param threadId Numerical discussion thread identifier.
   * @param commentContent Markdown text content of the reply comment.
   * @param parentCommentId Numerical identifier of the parent comment within the thread.
   * @returns Promise resolving to created reply comment JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  replyPullRequestThread(project: string, repositoryId: string, pullRequestId: number, threadId: number, commentContent: string, parentCommentId?: number): Promise<unknown>;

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
  updatePullRequestComment(project: string, repositoryId: string, pullRequestId: number, threadId: number, commentId: number, commentContent: string): Promise<unknown>;

  /**
   * @description Updates the status of an existing pull request review discussion thread.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param pullRequestId Numerical pull request identifier.
   * @param threadId Numerical discussion thread identifier.
   * @param status Target status string or numeric code ('active', 'fixed', 'wontfix', 'closed', etc.).
   * @returns Promise resolving to updated thread JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  updatePullRequestThreadStatus(project: string, repositoryId: string, pullRequestId: number, threadId: number, status: string | number): Promise<unknown>;

  /**
   * @description Creates a new work item using JSON Patch operations with optional parent hierarchy linking.
   * @param project Project identifier or name.
   * @param workItemType Type of work item to create (e.g., 'Task', 'Bug', 'User Story').
   * @param fields Dictionary of field values to set on the work item.
   * @param parentWorkItemId Optional parent work item identifier for hierarchy linking.
   * @returns Promise resolving to created work item JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  createWorkItem(project: string, workItemType: string, fields: Record<string, unknown>, parentWorkItemId?: number): Promise<unknown>;

  /**
   * @description Updates fields on an existing work item using JSON Patch operations.
   * @param workItemId Numerical work item identifier.
   * @param fields Dictionary of field values to update.
   * @param project Optional project identifier or name.
   * @returns Promise resolving to updated work item JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  updateWorkItem(workItemId: number, fields: Record<string, unknown>, project?: string): Promise<unknown>;

  /**
   * @description Posts a discussion comment to an Azure DevOps work item.
   * @param project Project identifier or name.
   * @param workItemId Numerical work item identifier.
   * @param commentText Text content of the comment to post.
   * @returns Promise resolving to created comment JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  addWorkItemComment(project: string, workItemId: number, commentText: string): Promise<unknown>;

  /**
   * @description Creates a new Git pull request with optional linked work items.
   * @param project Project identifier or name.
   * @param repositoryId Repository identifier or name.
   * @param sourceRefName Source branch reference (e.g., 'feature/my-branch' or 'refs/heads/feature/my-branch').
   * @param targetRefName Target branch reference (e.g., 'master' or 'main').
   * @param title Title of the pull request.
   * @param description Detailed Markdown description for the pull request.
   * @param isDraft Whether to create the pull request as a draft.
   * @param workItemIds Optional array of work item identifiers to associate with the pull request.
   * @returns Promise resolving to created pull request JSON payload.
   * @throws Error if Azure DevOps returns an HTTP error response.
   */
  createPullRequest(
    project: string,
    repositoryId: string,
    sourceRefName: string,
    targetRefName: string,
    title: string,
    description: string,
    isDraft?: boolean,
    workItemIds?: number[],
  ): Promise<unknown>;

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
  updatePullRequest(project: string, repositoryId: string, pullRequestId: number, status?: string, title?: string, description?: string): Promise<unknown>;
}
