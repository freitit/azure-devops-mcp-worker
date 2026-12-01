/**
 * @description RFC 6902 JSON Patch operation structure conforming to Azure DevOps Work Item Patch API.
 */
export interface JsonPatchOperation {
  /**
   * @description The operation to perform (typically 'add', 'replace', or 'remove').
   */
  op: "add" | "remove" | "replace" | "move" | "copy" | "test";

  /**
   * @description The target field path formatted according to Azure DevOps conventions (e.g., '/fields/System.Title').
   */
  path: string;

  /**
   * @description The new value to assign to the specified field path.
   */
  value?: unknown;

  /**
   * @description Source path required for 'move' or 'copy' operations.
   */
  from?: string;
}

/**
 * @description Helper mapping friendly field names to Azure DevOps System and Microsoft.VSTS JSON Patch paths.
 *
 * MECHANISM 4: RFC 6902 JSON Patch Construction for Azure DevOps Work Item API
 * The Azure DevOps REST API for creating and updating work items (`POST /wit/workitems/$Task`, `PATCH /wit/workitems/{id}`)
 * strictly requires request bodies to be formatted as RFC 6902 JSON Patch documents with `Content-Type: application/json-patch+json`.
 *
 * Rather than requiring caller agents to memorize internal schema paths like `System.Title` or `Microsoft.VSTS.Scheduling.RemainingWork`,
 * this builder maps developer-friendly property keys (`title`, `description`, `state`, `remainingWork`, etc.) into their respective
 * fully qualified Azure DevOps XML reference paths and ensures the `/fields/` prefix is correctly prepended.
 *
 * @param fields Dictionary of friendly field names and their target values.
 * @returns Array of RFC 6902 JSON Patch operations.
 */
export function buildJsonPatch(fields: Record<string, unknown>): JsonPatchOperation[] {
  const patchOperations: JsonPatchOperation[] = [];

  const fieldPathMapping: Record<string, string> = {
    title: "System.Title",
    description: "System.Description",
    state: "System.State",
    assignedTo: "System.AssignedTo",
    areaPath: "System.AreaPath",
    iterationPath: "System.IterationPath",
    priority: "Microsoft.VSTS.Common.Priority",
    remainingWork: "Microsoft.VSTS.Scheduling.RemainingWork",
    activity: "Microsoft.VSTS.Common.Activity",
  };

  for (const [fieldName, fieldValue] of Object.entries(fields)) {
    if (fieldValue === undefined || fieldValue === null) {
      continue;
    }

    let fieldPath = fieldName;
    if (fieldPathMapping[fieldName]) {
      fieldPath = fieldPathMapping[fieldName];
    }

    if (!fieldPath.startsWith("/")) {
      fieldPath = "/fields/" + fieldPath;
    }

    patchOperations.push({
      op: "add",
      path: fieldPath,
      value: fieldValue,
    });
  }

  return patchOperations;
}
