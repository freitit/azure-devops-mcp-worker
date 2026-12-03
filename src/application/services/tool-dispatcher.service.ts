import { SKILL_FALLBACK_TOOL_ERROR_MESSAGES, SkillFallbackToolName } from "../../domain/constants/mcp-tool.constants";
import { SKILL_ENTRY_FILE_NAME } from "../../domain/constants/skill.constants";
import type { IAzureDevOpsClient } from "../../domain/contracts/azure-devops-client.contract";
import type { McpToolResult } from "../../domain/models/mcp-tool.model";
import { buildSkillResourceUri, normalizeSkillFilePath, normalizeSkillSlug, parseSkillResourceUri } from "../../domain/services/skill-frontmatter.service";
import { createErrorResult, createTextResult, createTrustedTextResult } from "../../domain/services/spotlight.service";
import type { HitlOrchestratorService } from "./hitl-orchestrator.service";
import type { SkillManagementService } from "./skill-management.service";

/**
 * @description Application service responsible for dispatching tool calls to read operations, fallback skill operations, or staging write operations.
 */
export class ToolDispatcherService {
  /**
   * @description Initializes a new ToolDispatcherService instance.
   * @param azureDevOpsClient Azure DevOps client port for executing read operations and fetching entity context.
   * @param hitlOrchestrator Service orchestrating Human-in-the-Loop staging and approvals for write tools.
   * @param skillManagementService Optional service serving dynamic D1-backed workflow skills for fallback skill tools.
   */
  public constructor(
    private readonly azureDevOpsClient: IAzureDevOpsClient,
    private readonly hitlOrchestrator: HitlOrchestratorService,
    private readonly skillManagementService?: SkillManagementService,
  ) {}

  /**
   * @description Central dispatcher executing tool calls: routes read operations directly to Azure DevOps,
   * stages mutating write operations for user approval under the caller's ownership, and queries action status.
   * @param toolName Name of the tool to execute.
   * @param toolArguments Parameters supplied by the LLM agent for this tool.
   * @param callerUserId Authenticated caller user identifier (defaults to `'authorized-operator'`).
   * @returns Promise resolving to an MCP tool result.
   */
  public async executeTool(toolName: string, toolArguments: Record<string, unknown>, callerUserId = "authorized-operator"): Promise<McpToolResult> {
    switch (toolName) {
      case "repo_pull_request": {
        const action = toolArguments.action as string | undefined;
        const pullRequestId = toolArguments.pullRequestId as number | undefined;
        const repositoryId = toolArguments.repositoryId as string | undefined;
        const project = toolArguments.project as string | undefined;
        const includeWorkItemRefs = Boolean(toolArguments.includeWorkItemRefs);
        const includeChangedFiles = Boolean(toolArguments.includeChangedFiles);
        const top = typeof toolArguments.top === "number" ? toolArguments.top : 100;
        const skip = typeof toolArguments.skip === "number" ? toolArguments.skip : 0;
        const status = (toolArguments.status as string) || "active";

        if (action === "get") {
          if (!pullRequestId) {
            return createErrorResult("pullRequestId is required for get action");
          }
          const pullRequest = await this.azureDevOpsClient.getPullRequest(project, repositoryId, pullRequestId, includeWorkItemRefs, includeChangedFiles, top, skip);
          if (!pullRequest) {
            return createErrorResult(`Pull Request #${pullRequestId} not found.`);
          }
          return createTextResult(JSON.stringify(pullRequest, null, 2), "pull request");
        }

        if (action === "list") {
          const pullRequests = await this.azureDevOpsClient.listPullRequests(project, repositoryId, status, top, skip);
          return createTextResult(JSON.stringify(pullRequests || [], null, 2), "pull requests");
        }

        if (action === "get_changes") {
          if (!pullRequestId) {
            return createErrorResult("pullRequestId is required for get_changes action");
          }

          const iterationId = typeof toolArguments.iterationId === "number" ? toolArguments.iterationId : undefined;
          const compareTo = typeof toolArguments.compareTo === "number" ? toolArguments.compareTo : undefined;
          const includeDiffs = toolArguments.includeDiffs === undefined ? true : Boolean(toolArguments.includeDiffs);
          const includeLineContent = toolArguments.includeLineContent === undefined ? true : Boolean(toolArguments.includeLineContent);

          const pullRequestChanges = await this.azureDevOpsClient.getPullRequestChanges({
            project,
            repositoryId,
            pullRequestId,
            iterationId,
            compareTo,
            includeDiffs,
            includeLineContent,
            top,
            skip,
          });

          if (!pullRequestChanges) {
            return createErrorResult(`Pull Request #${pullRequestId} or its iteration changes were not found.`);
          }

          return createTextResult(JSON.stringify(pullRequestChanges, null, 2), "pull request changes");
        }

        return createErrorResult(`Unsupported action: ${action}`);
      }

      case "repo_file": {
        const action = toolArguments.action as string | undefined;
        const repositoryId = typeof toolArguments.repositoryId === "string" ? toolArguments.repositoryId.trim() : "";
        const project = typeof toolArguments.project === "string" ? toolArguments.project.trim() : "";
        const path = (toolArguments.path as string) || "/";
        const version = toolArguments.version as string | undefined;
        const versionType = (toolArguments.versionType as string) || "Branch";
        const recursive = Boolean(toolArguments.recursive);

        if (!project) {
          return createErrorResult("project parameter is required for repo_file operations");
        }
        if (!repositoryId) {
          return createErrorResult("repositoryId parameter is required for repo_file operations");
        }

        if (action === "get_content") {
          const fileContent = await this.azureDevOpsClient.getFileContent(project, repositoryId, path, version, versionType);
          if (fileContent === null) {
            return createErrorResult(`File not found at path '${path}'`);
          }
          return createTextResult(fileContent, "repository file");
        }

        if (action === "list_directory") {
          const directoryEntries = await this.azureDevOpsClient.listDirectory(project, repositoryId, path, version, versionType, recursive);
          return createTextResult(JSON.stringify(directoryEntries || [], null, 2), "directory");
        }

        return createErrorResult(`Unsupported action: ${action}`);
      }

      case "repo_pull_request_thread": {
        const project = typeof toolArguments.project === "string" ? toolArguments.project.trim() : "";
        const repositoryId = typeof toolArguments.repositoryId === "string" ? toolArguments.repositoryId.trim() : "";
        const pullRequestId = toolArguments.pullRequestId as number;

        if (!project || !repositoryId) {
          return createErrorResult("project and repositoryId are required for repo_pull_request_thread.");
        }

        const threads = await this.azureDevOpsClient.getPullRequestThreads(project, repositoryId, pullRequestId);
        return createTextResult(JSON.stringify(threads || [], null, 2), "pull request threads");
      }

      case "repo_pull_request_thread_write": {
        const action = (toolArguments.action as string) || "create";
        const pullRequestId = toolArguments.pullRequestId as number | undefined;
        const threadId = toolArguments.threadId as number | undefined;
        const commentId = toolArguments.commentId as number | undefined;
        const commentContent = toolArguments.commentContent as string | undefined;
        const filePath = toolArguments.filePath as string | undefined;
        const lineNumber = toolArguments.lineNumber as number | undefined;
        const status = toolArguments.status as string | undefined;
        const parentCommentId = toolArguments.parentCommentId as number | undefined;

        let project = typeof toolArguments.project === "string" ? toolArguments.project.trim() || undefined : undefined;
        let repositoryId = typeof toolArguments.repositoryId === "string" ? toolArguments.repositoryId.trim() || undefined : undefined;

        if (!pullRequestId) {
          return createErrorResult("pullRequestId is required.");
        }

        // Auto-resolve project and repositoryId if omitted
        if (!project || !repositoryId) {
          try {
            const pullRequest = (await this.azureDevOpsClient.getPullRequest(undefined, undefined, pullRequestId, false, false)) as {
              repository?: { id?: string; name?: string; project?: { id?: string; name?: string } };
            } | null;

            if (pullRequest) {
              project = project || pullRequest.repository?.project?.name || pullRequest.repository?.project?.id;
              repositoryId = repositoryId || pullRequest.repository?.name || pullRequest.repository?.id;
              toolArguments.project = project;
              toolArguments.repositoryId = repositoryId;
            }
          } catch (resolutionError: unknown) {
            console.warn("Could not auto-resolve project/repository from PR ID:", resolutionError);
          }
        }

        if (!project || !repositoryId) {
          return createErrorResult("Could not determine repository and project for PR #" + pullRequestId + ". Please specify 'project' and 'repositoryId'.");
        }

        if (action === "create") {
          if (!commentContent) {
            return createErrorResult("commentContent is required for 'create' action.");
          }
          const summary =
            `Đăng bình luận review mới lên PR #${pullRequestId} (Repo: ${repositoryId}, Project: ${project})\n` +
            `File: ${filePath || "Toàn bộ PR"}${lineNumber ? ` (Dòng ${lineNumber})` : ""}\n` +
            (status ? `Trạng thái: ${status}\n` : "") +
            `Nội dung:\n${commentContent}`;
          return await this.hitlOrchestrator.stageWriteAction("repo_pull_request_thread_write", "create", `PR #${pullRequestId}`, summary, toolArguments, callerUserId);
        }

        if (action === "reply") {
          if (!threadId) {
            return createErrorResult("threadId is required for 'reply' action.");
          }
          if (!commentContent) {
            return createErrorResult("commentContent is required for 'reply' action.");
          }
          const summary =
            `Trả lời vào Thread #${threadId} trên PR #${pullRequestId} (Repo: ${repositoryId}, Project: ${project})\n` +
            (parentCommentId ? `Parent Comment: #${parentCommentId}\n` : "") +
            `Nội dung:\n${commentContent}`;
          return await this.hitlOrchestrator.stageWriteAction("repo_pull_request_thread_write", "reply", `PR #${pullRequestId} Thread #${threadId}`, summary, toolArguments, callerUserId);
        }

        if (action === "update") {
          if (!threadId || !commentId) {
            return createErrorResult("threadId and commentId are required for 'update' action.");
          }
          if (!commentContent) {
            return createErrorResult("commentContent is required for 'update' action.");
          }
          const summary = `Cập nhật Comment #${commentId} trong Thread #${threadId} trên PR #${pullRequestId} (Repo: ${repositoryId}, Project: ${project})\n` + `Nội dung mới:\n${commentContent}`;
          return await this.hitlOrchestrator.stageWriteAction("repo_pull_request_thread_write", "update", `PR #${pullRequestId} Comment #${commentId}`, summary, toolArguments, callerUserId);
        }

        if (action === "update_status") {
          if (!threadId) {
            return createErrorResult("threadId is required for 'update_status' action.");
          }
          if (!status) {
            return createErrorResult("status is required for 'update_status' action (e.g. active, fixed, wontfix, closed, bydesign, pending).");
          }
          const summary = `Cập nhật trạng thái Thread #${threadId} trên PR #${pullRequestId} (Repo: ${repositoryId}, Project: ${project})\n` + `Trạng thái mới: ${status}`;
          return await this.hitlOrchestrator.stageWriteAction("repo_pull_request_thread_write", "update_status", `PR #${pullRequestId} Thread #${threadId}`, summary, toolArguments, callerUserId);
        }

        return createErrorResult(`Unsupported action: '${action}'. Supported actions are: 'create', 'reply', 'update', 'update_status'.`);
      }

      case "repo_pull_request_write": {
        const action = toolArguments.action as string | undefined;
        const project = typeof toolArguments.project === "string" ? toolArguments.project.trim() : "";
        const repositoryId = typeof toolArguments.repositoryId === "string" ? toolArguments.repositoryId.trim() : "";
        const pullRequestId = toolArguments.pullRequestId as number | undefined;
        const sourceRefName = typeof toolArguments.sourceRefName === "string" ? toolArguments.sourceRefName.trim() : "";
        const targetRefName = typeof toolArguments.targetRefName === "string" ? toolArguments.targetRefName.trim() : "";
        const title = typeof toolArguments.title === "string" ? toolArguments.title.trim() : "";
        const description = toolArguments.description as string | undefined;
        const status = toolArguments.status as string | undefined;

        if (!project) {
          return createErrorResult("project is required for repo_pull_request_write.");
        }
        if (!repositoryId) {
          return createErrorResult("repositoryId is required for repo_pull_request_write.");
        }

        if (action === "create") {
          if (!sourceRefName || !targetRefName || !title) {
            return createErrorResult("sourceRefName, targetRefName, and title are required for creating PR.");
          }
          const summary =
            `Tạo Pull Request mới trong Repo '${repositoryId}' (Project: ${project})\n` +
            `Nhánh: ${sourceRefName} ➔ ${targetRefName}\n` +
            `Tiêu đề: ${title}\n` +
            (description ? `Mô tả: ${description}\n` : "");
          return await this.hitlOrchestrator.stageWriteAction("repo_pull_request_write", "create", `Repo ${repositoryId}`, summary, toolArguments, callerUserId);
        }

        if (action === "update") {
          if (!pullRequestId) {
            return createErrorResult("pullRequestId is required for updating PR.");
          }
          if (!status && !title && description === undefined) {
            return createErrorResult("At least one updatable field (status, title, or description) is required to update pull request.");
          }
          const summary =
            `Cập nhật Pull Request #${pullRequestId} trong Repo '${repositoryId}' (Project: ${project})\n` +
            (status ? `Trạng thái mới: ${status}\n` : "") +
            (title ? `Tiêu đề mới: ${title}\n` : "") +
            (description !== undefined ? `Mô tả mới: ${description}\n` : "");
          return await this.hitlOrchestrator.stageWriteAction("repo_pull_request_write", "update", `PR #${pullRequestId}`, summary, toolArguments, callerUserId);
        }

        return createErrorResult(`Unsupported action: ${action}`);
      }

      case "wit_work_item": {
        const action = toolArguments.action as string | undefined;
        const id = toolArguments.id as number | undefined;
        const ids = toolArguments.ids as string | undefined;
        const project = toolArguments.project as string | undefined;
        const expand = (toolArguments.expand as string) || "All";

        if (action === "get") {
          if (!id) {
            return createErrorResult("id parameter is required for get action");
          }
          const workItem = await this.azureDevOpsClient.getWorkItem(id, project, expand);
          if (!workItem) {
            return createErrorResult(`Work Item #${id} not found.`);
          }
          return createTextResult(JSON.stringify(workItem, null, 2), "work item");
        }

        if (action === "get_batch") {
          const workItemIds = (ids || "")
            .split(",")
            .map((idString: string) => parseInt(idString.trim(), 10))
            .filter((numericId: number) => !isNaN(numericId) && numericId > 0);

          if (workItemIds.length === 0) {
            return createErrorResult("No valid integer IDs provided");
          }
          const workItems = await this.azureDevOpsClient.getWorkItemsBatch(workItemIds, project, expand);
          return createTextResult(JSON.stringify(workItems || [], null, 2), "work items");
        }

        return createErrorResult(`Unsupported action: ${action}`);
      }

      case "wit_work_item_write": {
        const action = toolArguments.action as string | undefined;
        const project = typeof toolArguments.project === "string" ? toolArguments.project.trim() : "";
        const workItemType = (toolArguments.workItemType as string) || "Task";
        const id = toolArguments.id as number | undefined;
        const title = toolArguments.title as string | undefined;
        const description = toolArguments.description as string | undefined;
        const state = toolArguments.state as string | undefined;
        const assignedTo = toolArguments.assignedTo as string | undefined;
        const remainingWork = toolArguments.remainingWork as number | undefined;
        const parentId = toolArguments.parentId as number | undefined;
        const customFields = typeof toolArguments.fields === "object" && toolArguments.fields !== null && !Array.isArray(toolArguments.fields) ? (toolArguments.fields as Record<string, unknown>) : {};

        if (!project) {
          return createErrorResult("project is required for wit_work_item_write.");
        }

        if (action === "create") {
          if (!title?.trim()) {
            return createErrorResult("title is required to create work item.");
          }
          const summary =
            `Tạo Work Item mới [${workItemType || "Task"}] trong Project '${project}'\n` +
            `Tiêu đề: ${title}\n` +
            (assignedTo ? `Người nhận: ${assignedTo}\n` : "") +
            (remainingWork ? `Thời gian ước tính: ${remainingWork} giờ\n` : "") +
            (parentId ? `Liên kết với Parent Work Item: #${parentId}\n` : "") +
            (description ? `Mô tả: ${description}\n` : "");
          return await this.hitlOrchestrator.stageWriteAction("wit_work_item_write", "create", `Project ${project}`, summary, toolArguments, callerUserId);
        }

        if (action === "update") {
          if (!id) {
            return createErrorResult("id is required to update work item.");
          }
          const hasCustomFields = Object.values(customFields).some((fieldValue) => fieldValue !== undefined && fieldValue !== null);
          const hasUpdatableFields = state !== undefined || title !== undefined || description !== undefined || assignedTo !== undefined || remainingWork !== undefined || hasCustomFields;
          if (!hasUpdatableFields) {
            return createErrorResult("At least one updatable field (state, title, description, assignedTo, remainingWork, or fields) is required to update work item.");
          }
          const summary =
            `Cập nhật Work Item #${id} (Project: ${project})\n` +
            (state ? `Trạng thái mới: ${state}\n` : "") +
            (title ? `Tiêu đề mới: ${title}\n` : "") +
            (assignedTo ? `Người nhận mới: ${assignedTo}\n` : "") +
            (remainingWork !== undefined ? `Thời gian còn lại: ${remainingWork} giờ\n` : "") +
            (description ? `Mô tả mới: ${description}\n` : "") +
            (hasCustomFields ? `Trường bổ sung: ${Object.keys(customFields).join(", ")}\n` : "");
          return await this.hitlOrchestrator.stageWriteAction("wit_work_item_write", "update", `Work Item #${id}`, summary, toolArguments, callerUserId);
        }

        return createErrorResult(`Unsupported action: ${action}`);
      }

      case "wit_work_item_comment_write": {
        const project = typeof toolArguments.project === "string" ? toolArguments.project.trim() : "";
        const id = toolArguments.id as number | undefined;
        const text = typeof toolArguments.text === "string" ? toolArguments.text.trim() : "";

        if (!project) {
          return createErrorResult("project is required to add comment.");
        }
        if (!id || !text) {
          return createErrorResult("id and text are required to add comment.");
        }
        const summary = `Thêm bình luận thảo luận vào Work Item #${id} (Project: ${project})\n` + `Nội dung:\n${text}`;
        return await this.hitlOrchestrator.stageWriteAction("wit_work_item_comment_write", "create_comment", `Work Item #${id}`, summary, toolArguments, callerUserId);
      }

      case "action_get_status": {
        const tracingToken = toolArguments.tracingToken as string;
        return await this.hitlOrchestrator.getActionStatus(tracingToken, callerUserId);
      }

      case "wit_query": {
        const query = toolArguments.query as string;
        const project = toolArguments.project as string | undefined;
        const top = typeof toolArguments.top === "number" ? toolArguments.top : 100;

        const results = await this.azureDevOpsClient.executeWiql(query, project, top);
        return createTextResult(JSON.stringify(results || [], null, 2), "query results");
      }

      case "core_list_projects": {
        const stateFilter = (toolArguments.stateFilter as string) || "wellFormed";
        const top = typeof toolArguments.top === "number" ? toolArguments.top : 100;
        const skip = typeof toolArguments.skip === "number" ? toolArguments.skip : 0;

        const projects = await this.azureDevOpsClient.listProjects(stateFilter, top, skip);
        return createTextResult(JSON.stringify(projects || [], null, 2), "projects");
      }

      case "core_list_project_teams": {
        const project = typeof toolArguments.project === "string" ? toolArguments.project.trim() : "";
        const top = typeof toolArguments.top === "number" ? toolArguments.top : 100;
        const skip = typeof toolArguments.skip === "number" ? toolArguments.skip : 0;

        if (!project) {
          return createErrorResult("project is required for core_list_project_teams.");
        }

        const teams = await this.azureDevOpsClient.listProjectTeams(project, top, skip);
        return createTextResult(JSON.stringify(teams || [], null, 2), "teams");
      }

      case "pipelines_build": {
        const project = typeof toolArguments.project === "string" ? toolArguments.project.trim() : "";
        const definitionId = toolArguments.definitionId as number | undefined;
        const statusFilter = toolArguments.statusFilter as string | undefined;
        const top = typeof toolArguments.top === "number" ? toolArguments.top : 50;

        if (!project) {
          return createErrorResult("project is required for pipelines_build.");
        }

        const builds = await this.azureDevOpsClient.listBuilds(project, definitionId, statusFilter, top);
        return createTextResult(JSON.stringify(builds || [], null, 2), "builds");
      }

      case "pipelines_build_log": {
        const project = typeof toolArguments.project === "string" ? toolArguments.project.trim() : "";
        const buildId = toolArguments.buildId as number;
        const logId = toolArguments.logId as number;

        if (!project) {
          return createErrorResult("project is required for pipelines_build_log.");
        }

        const log = await this.azureDevOpsClient.getBuildLog(project, buildId, logId);
        if (!log) {
          return createErrorResult(`Build log #${logId} not found`);
        }
        return createTextResult(log, "build log");
      }

      case SkillFallbackToolName.SkillList:
        return this.executeSkillList();

      case SkillFallbackToolName.SkillRead:
        return this.executeSkillRead(toolArguments);

      default:
        return createErrorResult(`Tool '${toolName}' not implemented`);
    }
  }

  /**
   * @description Lists all enabled dynamic D1-backed skills with lightweight progressive-disclosure metadata
   * (excluding raw Markdown file contents) as a trusted server-authored tool result.
   * @returns Promise resolving to an MCP tool result containing the JSON skill catalog, or an error if skills are unconfigured.
   */
  private async executeSkillList(): Promise<McpToolResult> {
    if (!this.skillManagementService) {
      return createErrorResult(SKILL_FALLBACK_TOOL_ERROR_MESSAGES.SERVICE_UNAVAILABLE);
    }

    const enabledSkills = await this.skillManagementService.listEnabledSkills();
    const sortedSkills = [...enabledSkills].sort((leftSkill, rightSkill) => leftSkill.slug.localeCompare(rightSkill.slug, "en"));

    const catalogEntries = sortedSkills.map((skillSummary) => ({
      slug: skillSummary.slug,
      name: skillSummary.name,
      description: skillSummary.description,
      entryFile: SKILL_ENTRY_FILE_NAME,
      files: [...skillSummary.files]
        .sort((leftFile, rightFile) => leftFile.relativePath.localeCompare(rightFile.relativePath, "en"))
        .map((fileMetadata) => ({
          path: fileMetadata.relativePath,
          uri: buildSkillResourceUri(skillSummary.slug, fileMetadata.relativePath),
          mimeType: fileMetadata.mimeType,
          sizeBytes: fileMetadata.sizeBytes,
        })),
    }));

    return createTrustedTextResult(JSON.stringify({ skills: catalogEntries }, null, 2));
  }

  /**
   * @description Reads the `SKILL.md` entrypoint or a supporting reference file for an enabled skill
   * using either `slug` (with optional `path`) or a canonical `skill://` `uri`, enforcing traversal guards
   * and returning trusted server-authored content without Spotlighting delimiters.
   * @param toolArguments Tool arguments containing `slug`, optional `path`, or `uri`.
   * @returns Promise resolving to the raw file content or an actionable error result (`isError: true`).
   */
  private async executeSkillRead(toolArguments: Record<string, unknown>): Promise<McpToolResult> {
    if (!this.skillManagementService) {
      return createErrorResult(SKILL_FALLBACK_TOOL_ERROR_MESSAGES.SERVICE_UNAVAILABLE);
    }

    const rawSlug = typeof toolArguments.slug === "string" ? toolArguments.slug.trim() : "";
    const rawPath = typeof toolArguments.path === "string" ? toolArguments.path.trim() : "";
    const rawUri = typeof toolArguments.uri === "string" ? toolArguments.uri.trim() : "";

    if (!rawSlug && !rawUri) {
      return createErrorResult(SKILL_FALLBACK_TOOL_ERROR_MESSAGES.SLUG_OR_URI_REQUIRED);
    }

    let targetUri: string;
    if (rawUri) {
      const parsedUri = parseSkillResourceUri(rawUri);
      if (!parsedUri) {
        return createErrorResult(SKILL_FALLBACK_TOOL_ERROR_MESSAGES.INVALID_SKILL_URI);
      }

      if (rawSlug) {
        let normalizedSlug: string;
        try {
          normalizedSlug = normalizeSkillSlug(rawSlug);
        } catch (validationError: unknown) {
          return createErrorResult(validationError instanceof Error ? validationError.message : String(validationError));
        }

        if (normalizedSlug !== parsedUri.slug) {
          return createErrorResult(SKILL_FALLBACK_TOOL_ERROR_MESSAGES.CONFLICTING_SKILL_IDENTIFIERS);
        }
      }

      if (rawPath) {
        let normalizedPath: string;
        try {
          normalizedPath = normalizeSkillFilePath(rawPath);
        } catch (validationError: unknown) {
          return createErrorResult(validationError instanceof Error ? validationError.message : String(validationError));
        }

        if (normalizedPath !== parsedUri.relativePath) {
          return createErrorResult(SKILL_FALLBACK_TOOL_ERROR_MESSAGES.CONFLICTING_SKILL_IDENTIFIERS);
        }
      }

      targetUri = buildSkillResourceUri(parsedUri.slug, parsedUri.relativePath);
    } else {
      try {
        const normalizedSlug = normalizeSkillSlug(rawSlug);
        const normalizedPath = normalizeSkillFilePath(rawPath || SKILL_ENTRY_FILE_NAME);
        targetUri = buildSkillResourceUri(normalizedSlug, normalizedPath);
      } catch (validationError: unknown) {
        return createErrorResult(validationError instanceof Error ? validationError.message : String(validationError));
      }
    }

    const resource = await this.skillManagementService.readEnabledResource(targetUri);
    if (!resource) {
      return createErrorResult(`Skill resource '${targetUri}' was not found or is disabled. Call ${SkillFallbackToolName.SkillList} to inspect available enabled skills.`);
    }

    return createTrustedTextResult(resource.text);
  }
}
