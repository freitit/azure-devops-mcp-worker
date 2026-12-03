import { execFileSync } from "node:child_process";
import console from "node:console";
import fs from "node:fs";
import process from "node:process";

/**
 * @description Null git SHA emitted by GitHub Actions on initial branch push.
 */
const NULL_GIT_SHA = "0000000000000000000000000000000000000000";

/**
 * @description Exact file paths or prefixes that affect only the Auth Worker (`azure-devops-mcp-auth`).
 */
const AUTH_ONLY_PATTERNS = [
  /^wrangler\.auth\.jsonc$/,
  /^src\/workers\/auth-server\.ts$/,
  /^src\/presentation\/controllers\/oauth-authorize\.controller\.ts$/,
  /^src\/presentation\/ui\/generated\/oauth-/,
];

/**
 * @description Exact file paths or prefixes that affect only the MCP Worker (`azure-devops-mcp-worker`).
 */
const MCP_ONLY_PATTERNS = [
  /^wrangler\.jsonc$/,
  /^migrations\//,
  /^src\/workers\/mcp-server\.ts$/,
  /^src\/application\//,
  /^src\/domain\/contracts\//,
  /^src\/domain\/models\/action-record\.model\.ts$/,
  /^src\/domain\/models\/mcp-tool\.model\.ts$/,
  /^src\/domain\/schemas\//,
  /^src\/domain\/services\/spotlight\.service\.ts$/,
  /^src\/infrastructure\/adapters\//,
  /^src\/presentation\/adapters\//,
  /^src\/presentation\/constants\/skill-admin\.constants\.ts$/,
  /^src\/presentation\/controllers\/mcp-protocol\.controller\.ts$/,
  /^src\/presentation\/controllers\/skill-admin\.controller\.ts$/,
  /^src\/presentation\/controllers\/telegram-webhook\.controller\.ts$/,
  /^src\/presentation\/router\.ts$/,
  /^src\/presentation\/ui\/generated\/(skills-admin|access-denied|landing)-/,
];

/**
 * @description Shared files that affect both Workers (`auth` and `mcp`).
 */
const SHARED_DEPLOY_PATTERNS = [
  /^package\.json$/,
  /^package-lock\.json$/,
  /^tsconfig\.json$/,
  /^ui\//,
  /^\.github\/workflows\/deploy\.yml$/,
  /^\.github\/scripts\//,
  /^src\/index\.ts$/,
  /^src\/domain\/index\.ts$/,
  /^src\/domain\/models\/environment\.model\.ts$/,
  /^src\/domain\/models\/index\.ts$/,
  /^src\/domain\/services\/html\.util\.ts$/,
  /^src\/domain\/services\/index\.ts$/,
  /^src\/infrastructure\/index\.ts$/,
  /^src\/infrastructure\/security\/constant-time\.util\.ts$/,
  /^src\/infrastructure\/security\/index\.ts$/,
  /^src\/presentation\/index\.ts$/,
  /^src\/presentation\/assets\/logo\.constant\.ts$/,
  /^src\/presentation\/constants\/font-assets\.constants\.ts$/,
  /^src\/presentation\/constants\/ui-template\.constants\.ts$/,
  /^src\/presentation\/controllers\/health\.controller\.ts$/,
  /^src\/presentation\/controllers\/index\.ts$/,
  /^src\/presentation\/ui\/generated\/font-assets\.generated\.ts$/,
  /^src\/presentation\/ui\/template-renderer\.util\.ts$/,
];

/**
 * @description Files that never require deploying either Cloudflare Worker.
 */
const NON_DEPLOYABLE_PATTERNS = [
  /^docs\//,
  /^tests\//,
  /^assets\//,
  /^\.husky\//,
  /^README(\.[^.]+)?\.md$/,
  /^AGENTS\.md$/,
  /^LICENSE$/,
  /^\.env\.example$/,
  /^\.prettierrc\.json$/,
  /^\.prettierignore$/,
  /^eslint\.config\.mjs$/,
  /^\.editorconfig$/,
  /^vitest\.config\.ts$/,
  /^\.gitignore$/,
  /^\.gitattributes$/,
];

/**
 * @description Classifies a list of changed file paths into Worker deployment flags.
 * Unrecognized paths fail safe by marking both Workers for deployment.
 * @param changedFilePaths Array of repository-relative POSIX file paths.
 * @returns Object indicating whether `auth` and `mcp` Workers require deployment.
 */
export function classifyChangedFiles(changedFilePaths) {
  let deployAuth = false;
  let deployMcp = false;

  for (const rawFilePath of changedFilePaths) {
    const filePath = rawFilePath.trim();
    if (!filePath) {
      continue;
    }

    if (AUTH_ONLY_PATTERNS.some((pattern) => pattern.test(filePath))) {
      deployAuth = true;
      continue;
    }

    if (MCP_ONLY_PATTERNS.some((pattern) => pattern.test(filePath))) {
      deployMcp = true;
      continue;
    }

    if (SHARED_DEPLOY_PATTERNS.some((pattern) => pattern.test(filePath))) {
      deployAuth = true;
      deployMcp = true;
      continue;
    }

    if (NON_DEPLOYABLE_PATTERNS.some((pattern) => pattern.test(filePath))) {
      continue;
    }

    // Fail safe: unknown files trigger both deployments so no runtime dependency is missed.
    deployAuth = true;
    deployMcp = true;
  }

  return { deployAuth, deployMcp };
}

/**
 * @description Computes changed files between `beforeSha` and `afterSha` using `git diff`.
 * @param beforeSha Base commit SHA from GitHub event payload.
 * @param afterSha Head commit SHA from GitHub event payload.
 * @returns Array of changed repository-relative paths, or null if full deploy is required.
 */
function getGitChangedFiles(beforeSha, afterSha) {
  if (!beforeSha || beforeSha === NULL_GIT_SHA || !afterSha) {
    return null;
  }

  try {
    const diffOutput = execFileSync("git", ["diff", "--name-only", beforeSha, afterSha], {
      encoding: "utf8",
    });
    return diffOutput.split(/\r?\n/).filter((line) => line.trim() !== "");
  } catch {
    return null;
  }
}

/**
 * @description Writes `deploy_auth` and `deploy_mcp` outputs to `GITHUB_OUTPUT` when running in CI.
 * @returns Nothing.
 */
function main() {
  const eventName = process.env.GITHUB_EVENT_NAME || "push";
  const dispatchTarget = process.env.DISPATCH_TARGET || "auto";

  let result;

  if (eventName === "workflow_dispatch" && dispatchTarget !== "auto") {
    result = {
      deployAuth: dispatchTarget === "both" || dispatchTarget === "auth",
      deployMcp: dispatchTarget === "both" || dispatchTarget === "mcp",
    };
  } else {
    const changedFiles = getGitChangedFiles(process.env.GITHUB_EVENT_BEFORE, process.env.GITHUB_SHA);
    result = changedFiles === null ? { deployAuth: true, deployMcp: true } : classifyChangedFiles(changedFiles);
  }

  console.log(`Selective deploy detection -> deploy_auth=${result.deployAuth}, deploy_mcp=${result.deployMcp}`);

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `deploy_auth=${result.deployAuth}\ndeploy_mcp=${result.deployMcp}\n`, "utf8");
  }
}

const isDirectExecution = process.argv[1]?.endsWith("detect-changes.mjs");
if (isDirectExecution) {
  main();
}
