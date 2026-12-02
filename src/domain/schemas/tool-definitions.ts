import type { McpToolDefinition } from "../models/mcp-tool.model";

/**
 * @description Catalog of MCP Tool definitions filtered by enabled toolsets and sorted deterministically by tool name.
 * @param enabledToolsets Comma-separated list of enabled toolsets (e.g., 'repos,wit,core,pipelines' or 'all').
 * @returns Deterministically sorted array of active MCP tool definitions conforming to the Model Context Protocol.
 */
export function getToolDefinitions(enabledToolsets: string): McpToolDefinition[] {
  const enabledToolsetNames = enabledToolsets.split(",").map((toolsetName) => toolsetName.trim().toLowerCase());
  const isToolsetEnabled = (toolsetName: string): boolean => enabledToolsetNames.includes("all") || enabledToolsetNames.includes(toolsetName);

  const registeredTools: McpToolDefinition[] = [];

  if (isToolsetEnabled("repos")) {
    registeredTools.push(
      {
        name: "repo_pull_request",
        title: "Get or List Pull Requests",
        description: "Retrieve pull request metadata, list pull requests, or fetch pull request iteration file changes and line-by-line diffs (`get_changes`) for remote code review.",
        requiredScope: "mcp:read",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            action: { type: "string", enum: ["get", "list", "get_changes"], description: "Action to perform: 'get', 'list', or 'get_changes'." },
            pullRequestId: { type: "integer", description: "The ID of the pull request. Required for 'get' and 'get_changes'." },
            repositoryId: { type: "string", description: "The ID or name of the repository." },
            project: { "type": "string", "description": "The project ID or name.", "x-mcp-header": "project" },
            includeWorkItemRefs: { type: "boolean", default: false, description: "Whether to include linked work items (for 'get')." },
            includeChangedFiles: { type: "boolean", default: false, description: "Whether to include changed files summary (for 'get')." },
            iterationId: { type: "integer", description: "Specific pull request iteration ID for 'get_changes' (defaults to latest iteration)." },
            compareTo: { type: "integer", description: "Optional baseline iteration ID to compare against for 'get_changes'." },
            includeDiffs: { type: "boolean", description: "Whether to include server-computed diff blocks for 'get_changes' (defaults to true)." },
            includeLineContent: { type: "boolean", description: "Whether to include bounded unified diff line content for 'get_changes' (defaults to true)." },
            top: { type: "integer", default: 100, description: "Max results." },
            skip: { type: "integer", default: 0, description: "Pagination skip." },
            status: { type: "string", default: "active", description: "Filter by status: 'active', 'completed', 'abandoned', 'all'." },
          },
          required: ["action"],
        },
      },
      {
        name: "repo_file",
        title: "Get Repository File or Directory",
        description: "Retrieve file content or list directory contents from an Azure DevOps repository.",
        requiredScope: "mcp:read",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            action: { type: "string", enum: ["get_content", "list_directory"], description: "Action: 'get_content' or 'list_directory'." },
            repositoryId: { type: "string", description: "The ID or name of the repository." },
            path: { type: "string", default: "/", description: "File or directory path." },
            project: { "type": "string", "description": "Project ID or name.", "x-mcp-header": "project" },
            version: { type: "string", description: "Branch name, tag name, or commit SHA." },
            versionType: { type: "string", default: "Branch", enum: ["Branch", "Tag", "Commit"] },
            recursive: { type: "boolean", default: false, description: "List recursively (for list_directory)." },
          },
          required: ["action", "repositoryId", "project"],
        },
      },
      {
        name: "repo_pull_request_thread",
        title: "List Pull Request Threads",
        description: "Retrieve review discussion threads for a specific pull request.",
        requiredScope: "mcp:read",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            action: { type: "string", enum: ["list"], default: "list" },
            project: { "type": "string", "description": "Project ID or name.", "x-mcp-header": "project" },
            repositoryId: { type: "string", description: "Repository ID or name." },
            pullRequestId: { type: "integer", description: "Pull request ID." },
          },
          required: ["project", "repositoryId", "pullRequestId"],
        },
      },
      {
        name: "repo_pull_request_thread_write",
        title: "Write Pull Request Thread",
        description:
          "Create, reply, update, or change status of review comment threads on a pull request. Requires Human-in-the-Loop approval via Telegram; staged actions expire after a 15-minute TTL.",
        requiredScope: "mcp:write",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            action: {
              type: "string",
              enum: ["create", "reply", "update", "update_status"],
              default: "create",
              description: "Action to perform: 'create' (new thread), 'reply' (reply to thread), 'update' (edit comment), or 'update_status' (change thread status).",
            },
            project: { type: "string", description: "Optional project ID or name (will be auto-resolved from PR if omitted)." },
            repositoryId: { type: "string", description: "Optional repository ID or name (will be auto-resolved from PR if omitted)." },
            pullRequestId: { type: "integer", description: "Pull request ID." },
            threadId: { type: "integer", description: "Thread ID (required for 'reply', 'update', and 'update_status')." },
            commentId: { type: "integer", description: "Comment ID within the thread (required for 'update')." },
            commentContent: { type: "string", description: "Markdown comment content (required for 'create', 'reply', and 'update')." },
            filePath: { type: "string", description: "Optional file path for inline comment (for 'create')." },
            lineNumber: { type: "integer", description: "Optional line number (for 'create')." },
            status: {
              type: "string",
              enum: ["active", "fixed", "wontfix", "closed", "bydesign", "pending"],
              description: "Thread status (for 'update_status' or initial status for 'create').",
            },
            parentCommentId: { type: "integer", description: "Parent comment ID to reply to (optional for 'reply', default: 1)." },
          },
          required: ["pullRequestId"],
        },
      },
      {
        name: "repo_pull_request_write",
        title: "Write Pull Request",
        description: "Create or update a Git Pull Request in Azure DevOps. Requires Human-in-the-Loop approval via Telegram; staged actions expire after a 15-minute TTL.",
        requiredScope: "mcp:write",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            action: { type: "string", enum: ["create", "update"], description: "Action to perform ('create' or 'update')." },
            project: { type: "string", description: "Project name." },
            repositoryId: { type: "string", description: "Git repository ID or name." },
            pullRequestId: { type: "integer", description: "Pull request ID (required for 'update')." },
            sourceRefName: { type: "string", description: "Source branch (e.g. 'feature/my-branch' or 'refs/heads/feature/my-branch')." },
            targetRefName: { type: "string", description: "Target branch (e.g. 'master' or 'main')." },
            title: { type: "string", description: "Title of the Pull Request." },
            description: { type: "string", description: "Description / summary of changes in Markdown." },
            status: { type: "string", enum: ["active", "abandoned", "completed"], description: "Status to update ('active', 'abandoned', 'completed')." },
            isDraft: { type: "boolean", default: false, description: "Whether to create PR as draft." },
            workItemIds: {
              type: "array",
              items: { type: "integer" },
              description: "List of Work Item IDs to link to this Pull Request.",
            },
          },
          required: ["action", "project", "repositoryId"],
        },
      },
    );
  }

  if (isToolsetEnabled("wit")) {
    registeredTools.push(
      {
        name: "wit_work_item",
        title: "Get Work Items",
        description: "Retrieve work item data (User Story, Task, Bug, Feature).",
        requiredScope: "mcp:read",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            action: { type: "string", enum: ["get", "get_batch"], description: "Action: 'get' or 'get_batch'." },
            id: { type: "integer", description: "Work item ID. Required for 'get'." },
            ids: { type: "string", description: "Comma-separated work item IDs (e.g. '100018,100019'). Required for 'get_batch'." },
            project: { "type": "string", "description": "Optional project name.", "x-mcp-header": "project" },
            expand: { type: "string", default: "All", enum: ["None", "Relations", "Fields", "Links", "All"] },
          },
          required: ["action"],
        },
      },
      {
        name: "wit_query",
        title: "Execute WIQL Work Item Query",
        description: "Execute a WIQL (Work Item Query Language) query to search work items.",
        requiredScope: "mcp:read",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            query: { type: "string", description: "The WIQL query string." },
            project: { "type": "string", "description": "Optional project name.", "x-mcp-header": "project" },
            top: { type: "integer", default: 100 },
          },
          required: ["query"],
        },
      },
      {
        name: "wit_work_item_write",
        title: "Write Work Item",
        description: "Create or update work items (Task, Bug, User Story, Feature, Epic). Requires Human-in-the-Loop approval via Telegram; staged actions expire after a 15-minute TTL.",
        requiredScope: "mcp:write",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            action: { type: "string", enum: ["create", "update"], description: "Action to perform ('create' or 'update')." },
            project: { type: "string", description: "Azure DevOps project name." },
            workItemType: { type: "string", description: "Work item type for create (e.g. 'Task', 'Bug', 'User Story'). Defaults to 'Task'." },
            id: { type: "integer", description: "Work item ID (required for 'update')." },
            title: { type: "string", description: "Title of the work item." },
            description: { type: "string", description: "Description or repro steps (HTML/Markdown)." },
            state: { type: "string", description: "State for update (e.g. 'New', 'Active', 'Resolved', 'Closed')." },
            assignedTo: { type: "string", description: "Assignee email or display name." },
            areaPath: { type: "string", description: "Area path." },
            iterationPath: { type: "string", description: "Iteration path (Sprint)." },
            priority: { type: "integer", description: "Priority (1, 2, 3, 4)." },
            remainingWork: { type: "number", description: "Remaining work hours." },
            activity: { type: "string", description: "Activity (Development, Testing, Design, etc.)." },
            parentId: { type: "integer", description: "Parent work item ID to link to." },
            fields: { type: "object", additionalProperties: true, description: "Optional additional fields." },
          },
          required: ["action", "project"],
        },
      },
      {
        name: "wit_work_item_comment_write",
        title: "Add Work Item Comment",
        description: "Add a discussion comment to an Azure DevOps work item. Requires Human-in-the-Loop approval via Telegram; staged actions expire after a 15-minute TTL.",
        requiredScope: "mcp:write",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            project: { type: "string", description: "Project name." },
            id: { type: "integer", description: "Work item ID." },
            text: { type: "string", description: "Comment text to add to the discussion." },
          },
          required: ["project", "id", "text"],
        },
      },
    );
  }

  if (isToolsetEnabled("core")) {
    registeredTools.push(
      {
        name: "core_list_projects",
        title: "List Azure DevOps Projects",
        description: "Retrieve a list of projects in your Azure DevOps organization.",
        requiredScope: "mcp:read",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            stateFilter: { type: "string", default: "wellFormed", enum: ["all", "wellFormed", "createPending", "deleted"] },
            top: { type: "integer", default: 100 },
            skip: { type: "integer", default: 0 },
          },
        },
      },
      {
        name: "core_list_project_teams",
        title: "List Project Teams",
        description: "Retrieve a list of teams for a specific Azure DevOps project.",
        requiredScope: "mcp:read",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            project: { "type": "string", "description": "Project name or ID.", "x-mcp-header": "project" },
            top: { type: "integer", default: 100 },
            skip: { type: "integer", default: 0 },
          },
          required: ["project"],
        },
      },
    );
  }

  if (isToolsetEnabled("pipelines")) {
    registeredTools.push(
      {
        name: "pipelines_build",
        title: "List Pipeline Builds",
        description: "Retrieve build execution history and status for an Azure DevOps project.",
        requiredScope: "mcp:read",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            project: { "type": "string", "description": "Project name or ID.", "x-mcp-header": "project" },
            definitionId: { type: "integer" },
            statusFilter: { type: "string" },
            top: { type: "integer", default: 50 },
          },
          required: ["project"],
        },
      },
      {
        name: "pipelines_build_log",
        title: "Get Pipeline Build Log",
        description: "Retrieve raw log output for an Azure DevOps build.",
        requiredScope: "mcp:read",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            project: { "type": "string", "description": "Project name or ID.", "x-mcp-header": "project" },
            buildId: { type: "integer" },
            logId: { type: "integer" },
          },
          required: ["project", "buildId", "logId"],
        },
      },
    );
  }

  // Human-in-the-Loop Action Status Check tool (Always available)
  registeredTools.push({
    name: "action_get_status",
    title: "Get Action Approval Status",
    description:
      "Check the Human-in-the-Loop approval status and result of a pending write action using its tracingToken. Enforces caller ownership and expires pending actions after a 15-minute TTL.",
    requiredScope: "mcp:read",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        tracingToken: { type: "string", description: "The tracingToken returned by a write tool." },
      },
      required: ["tracingToken"],
    },
  });

  // Sort deterministically so tools/list ordering is invariant across toolset combinations and runtimes.
  return registeredTools.sort((firstTool, secondTool) => firstTool.name.localeCompare(secondTool.name, "en"));
}
