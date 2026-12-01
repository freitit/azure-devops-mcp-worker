import console from "node:console";
import process from "node:process";

/**
 * @description Validates required and optional deployment environment variables in a single pass
 * scoped to the active Worker targets (`DEPLOY_AUTH`, `DEPLOY_MCP`), without ever printing any
 * variable values to stdout or stderr.
 */

/**
 * @description Shared Cloudflare deployment secrets required whenever at least one Worker deploys.
 */
const SHARED_REQUIRED_VARIABLES = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];

/**
 * @description Additional deployment secrets required only when deploying the Auth Worker (`azure-devops-mcp-auth`).
 */
const AUTH_REQUIRED_VARIABLES = ["CLOUDFLARE_OAUTH_KV_ID"];

/**
 * @description Additional deployment secrets required only when deploying the MCP Worker (`azure-devops-mcp-worker`).
 */
const MCP_REQUIRED_VARIABLES = ["CLOUDFLARE_D1_DATABASE_ID"];

/**
 * @description Optional GitHub secret overrides for the Auth Worker (`azure-devops-mcp-auth`).
 * When unset on GitHub, existing values configured in the Cloudflare Worker Dashboard are preserved via `--keep-vars`.
 */
const AUTH_OPTIONAL_VARIABLES = ["OAUTH_ISSUER", "MCP_RESOURCE_URL", "OAUTH_ACCESS_SECRET"];

/**
 * @description Optional GitHub secret overrides for the MCP Worker (`azure-devops-mcp-worker`).
 * When unset on GitHub, existing values configured in the Cloudflare Worker Dashboard are preserved via `--keep-vars`.
 */
const MCP_OPTIONAL_VARIABLES = [
  "OAUTH_ISSUER",
  "MCP_RESOURCE_URL",
  "AZURE_DEVOPS_ORG",
  "PERSONAL_ACCESS_TOKEN",
  "MCP_ENABLED_TOOLSETS",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "TELEGRAM_WEBHOOK_SECRET",
  "MCP_ALLOWED_HOSTNAMES",
  "MCP_ALLOWED_ORIGIN_HOSTNAMES",
  "MCP_CORS_ORIGIN",
];

/**
 * @description Checks whether an environment variable is unset, null, or whitespace-only.
 * @param variableValue Raw environment variable value from `process.env`.
 * @returns True when the value is missing or empty; false otherwise.
 */
function isNullOrEmpty(variableValue) {
  return variableValue === undefined || variableValue === null || variableValue.trim() === "";
}

/**
 * @description Parses a boolean target flag defaulting to true when omitted.
 * @param flagValue Environment flag string (`"true"` or `"false"`).
 * @returns Boolean flag value.
 */
function parseTargetFlag(flagValue) {
  if (flagValue === undefined || flagValue === "") {
    return true;
  }
  return flagValue.toLowerCase() === "true";
}

/**
 * @description Audits all required and optional environment variables for the active targets
 * in one pass, emitting GitHub Actions warnings for empty optional variables and failing once
 * with every missing required variable name if any required variable is absent.
 * @returns Nothing; exits with code 1 when one or more required variables are missing.
 */
function validateDeploymentEnvironment() {
  const deployAuth = parseTargetFlag(process.env.DEPLOY_AUTH);
  const deployMcp = parseTargetFlag(process.env.DEPLOY_MCP);

  if (!deployAuth && !deployMcp) {
    console.log("No Worker deployment required for this change; skipping deployment secret validation.");
    return;
  }

  const requiredVariables = [...SHARED_REQUIRED_VARIABLES, ...(deployAuth ? AUTH_REQUIRED_VARIABLES : []), ...(deployMcp ? MCP_REQUIRED_VARIABLES : [])];
  const optionalVariables = Array.from(new Set([...(deployAuth ? AUTH_OPTIONAL_VARIABLES : []), ...(deployMcp ? MCP_OPTIONAL_VARIABLES : [])]));

  const missingRequiredVariables = [];
  const missingOptionalVariables = [];

  for (const variableName of requiredVariables) {
    if (isNullOrEmpty(process.env[variableName])) {
      missingRequiredVariables.push(variableName);
    }
  }

  for (const variableName of optionalVariables) {
    if (isNullOrEmpty(process.env[variableName])) {
      missingOptionalVariables.push(variableName);
      console.log(`::notice::Optional GitHub secret '${variableName}' is unset; preserving Cloudflare Dashboard configuration (--keep-vars).`);
    }
  }

  if (missingRequiredVariables.length > 0) {
    console.error(`::error::Missing or empty required GitHub Secrets: ${missingRequiredVariables.join(", ")}`);
    process.exit(1);
  }

  console.log(`Environment validation passed (targets: auth=${deployAuth}, mcp=${deployMcp}; ${requiredVariables.length} required present, ${missingOptionalVariables.length} optional unset).`);
}

validateDeploymentEnvironment();
