import { execFileSync } from "node:child_process";
import console from "node:console";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

/**
 * @description Target worker deployment profiles mapping Wrangler configs, plaintext vars,
 * sensitive secrets, and optional D1 migrations.
 */
const WORKER_DEPLOY_TARGETS = {
  auth: {
    configurationFile: "wrangler.auth.jsonc",
    resourceIdPlaceholder: "<YOUR_OAUTH_KV_NAMESPACE_ID>",
    resourceIdEnvironmentVariable: "CLOUDFLARE_OAUTH_KV_ID",
    plaintextVariables: ["OAUTH_ISSUER", "MCP_RESOURCE_URL"],
    secretVariables: ["OAUTH_ACCESS_SECRET"],
    d1DatabaseBinding: null,
  },
  mcp: {
    configurationFile: "wrangler.jsonc",
    resourceIdPlaceholder: "<YOUR_D1_DATABASE_ID>",
    resourceIdEnvironmentVariable: "CLOUDFLARE_D1_DATABASE_ID",
    plaintextVariables: [
      "OAUTH_ISSUER",
      "MCP_RESOURCE_URL",
      "AZURE_DEVOPS_ORG",
      "MCP_ENABLED_TOOLSETS",
      "TELEGRAM_CHAT_ID",
      "MCP_ALLOWED_HOSTNAMES",
      "MCP_ALLOWED_ORIGIN_HOSTNAMES",
      "MCP_CORS_ORIGIN",
    ],
    secretVariables: ["PERSONAL_ACCESS_TOKEN", "TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET"],
    d1DatabaseBinding: "DB",
  },
};

/**
 * @description Executes a Wrangler CLI command with explicit arguments without shell interpolation.
 * @param commandArguments Argument array forwarded to `npx wrangler`.
 * @returns Nothing.
 * @throws Error if the Wrangler subprocess exits with a non-zero status.
 */
function runWrangler(commandArguments) {
  const executable = process.platform === "win32" ? "npx.cmd" : "npx";
  execFileSync(executable, ["wrangler", ...commandArguments], {
    stdio: "inherit",
    env: process.env,
  });
}

/**
 * @description Strips JSONC line (`//`), block (`/* *\/`) comments, and trailing commas outside quoted JSON string literals
 * so URLs containing `//` inside string values are preserved intact before `JSON.parse`.
 * @param rawContent Raw JSONC file text.
 * @returns Valid strict JSON text ready for `JSON.parse`.
 */
export function stripJsoncCommentsAndTrailingCommas(rawContent) {
  let withoutComments = "";
  let index = 0;
  let inString = false;
  let isEscaped = false;

  while (index < rawContent.length) {
    const currentChar = rawContent[index];
    const nextChar = rawContent[index + 1];

    if (inString) {
      withoutComments += currentChar;
      if (isEscaped) {
        isEscaped = false;
      } else if (currentChar === "\\") {
        isEscaped = true;
      } else if (currentChar === '"') {
        inString = false;
      }
      index += 1;
      continue;
    }

    if (currentChar === '"') {
      inString = true;
      withoutComments += currentChar;
      index += 1;
      continue;
    }

    if (currentChar === "/" && nextChar === "/") {
      index += 2;
      while (index < rawContent.length && rawContent[index] !== "\n") {
        index += 1;
      }
      continue;
    }

    if (currentChar === "/" && nextChar === "*") {
      index += 2;
      while (index < rawContent.length && !(rawContent[index] === "*" && rawContent[index + 1] === "/")) {
        index += 1;
      }
      index += 2;
      continue;
    }

    withoutComments += currentChar;
    index += 1;
  }

  let normalizedJson = "";
  index = 0;
  inString = false;
  isEscaped = false;

  while (index < withoutComments.length) {
    const currentChar = withoutComments[index];

    if (inString) {
      normalizedJson += currentChar;
      if (isEscaped) {
        isEscaped = false;
      } else if (currentChar === "\\") {
        isEscaped = true;
      } else if (currentChar === '"') {
        inString = false;
      }
      index += 1;
      continue;
    }

    if (currentChar === '"') {
      inString = true;
      normalizedJson += currentChar;
      index += 1;
      continue;
    }

    if (currentChar === ",") {
      let lookaheadIndex = index + 1;
      while (lookaheadIndex < withoutComments.length && /\s/.test(withoutComments[lookaheadIndex])) {
        lookaheadIndex += 1;
      }
      const nextTokenChar = withoutComments[lookaheadIndex];
      if (nextTokenChar === "}" || nextTokenChar === "]") {
        index += 1;
        continue;
      }
    }

    normalizedJson += currentChar;
    index += 1;
  }

  return normalizedJson;
}

/**
 * @description Builds a temporary 0600 JSON secrets file containing only non-empty secrets
 * so secret values never appear on CLI arguments or console output.
 * @param secretVariableNames List of secret environment variable names to collect.
 * @returns Path to the temporary secrets JSON file, or null if no secrets are populated.
 */
function writeTemporarySecretsFile(secretVariableNames) {
  const secretsPayload = {};
  let populatedCount = 0;

  for (const variableName of secretVariableNames) {
    const rawValue = process.env[variableName];
    if (rawValue !== undefined && rawValue.trim() !== "") {
      secretsPayload[variableName] = rawValue;
      populatedCount += 1;
    }
  }

  if (populatedCount === 0) {
    return null;
  }

  const tempDirectory = process.env.RUNNER_TEMP || os.tmpdir();
  const secretsFilePath = path.join(tempDirectory, `wrangler-secrets-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(secretsFilePath, JSON.stringify(secretsPayload), {
    encoding: "utf8",
    mode: 0o600,
  });

  return secretsFilePath;
}

/**
 * @description Produces a sanitized Wrangler configuration object from JSONC content by stripping any `vars`
 * block (preventing `--keep-vars` from overwriting Dashboard-managed variables) and enforcing `keep_vars: true`.
 * @param rawConfigContent Raw JSONC configuration file content.
 * @param resourceIdPlaceholder Placeholder string for the resource identifier.
 * @param resourceIdOverride Optional replacement resource identifier value.
 * @returns Sanitized Wrangler configuration object safe for CI deployment.
 */
export function buildSanitizedWranglerConfiguration(rawConfigContent, resourceIdPlaceholder, resourceIdOverride) {
  let updatedConfigContent = rawConfigContent;
  if (resourceIdOverride && resourceIdOverride.trim() !== "") {
    updatedConfigContent = updatedConfigContent.replace(resourceIdPlaceholder, resourceIdOverride.trim());
  }

  const parsedConfiguration = JSON.parse(stripJsoncCommentsAndTrailingCommas(updatedConfigContent));
  // Strip config-file `vars` so `wrangler deploy --keep-vars` never overwrites Cloudflare Dashboard variables.
  delete parsedConfiguration.vars;
  parsedConfiguration.keep_vars = true;

  return parsedConfiguration;
}

/**
 * @description Always builds a temporary sanitized Wrangler configuration file in the workspace root
 * with `vars` stripped and `keep_vars: true` enforced, substituting optional resource IDs
 * (`CLOUDFLARE_OAUTH_KV_ID` / `CLOUDFLARE_D1_DATABASE_ID`) when provided.
 * @param targetName Target Worker key (`auth` or `mcp`).
 * @param targetProfile Target deployment profile configuration.
 * @returns Path to the temporary sanitized Wrangler config and cleanup flag (`isTemporaryConfig: true`).
 */
function resolveConfigurationFile(targetName, targetProfile) {
  const resourceId = process.env[targetProfile.resourceIdEnvironmentVariable];
  const rawConfigContent = fs.readFileSync(targetProfile.configurationFile, "utf8");
  const sanitizedConfiguration = buildSanitizedWranglerConfiguration(rawConfigContent, targetProfile.resourceIdPlaceholder, resourceId);

  const temporaryConfigPath = `.wrangler-ci-${targetName}-${process.pid}.jsonc`;
  fs.writeFileSync(temporaryConfigPath, `${JSON.stringify(sanitizedConfiguration, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });

  return { effectiveConfigPath: temporaryConfigPath, isTemporaryConfig: true };
}

/**
 * @description Deploys the requested Cloudflare Worker target (`auth` or `mcp`), applying
 * D1 migrations when configured and cleaning up any temporary secrets or config files on exit.
 * @returns Nothing.
 */
function deployWorkerTarget() {
  const targetName = process.argv[2];
  const targetProfile = targetName ? WORKER_DEPLOY_TARGETS[targetName] : undefined;

  if (!targetProfile) {
    console.error("::error::Invalid deploy target. Expected 'auth' or 'mcp'.");
    process.exit(1);
  }

  const { effectiveConfigPath, isTemporaryConfig } = resolveConfigurationFile(targetName, targetProfile);
  const temporarySecretsPath = writeTemporarySecretsFile(targetProfile.secretVariables);

  try {
    if (targetProfile.d1DatabaseBinding) {
      console.log(`Applying remote D1 migrations for binding '${targetProfile.d1DatabaseBinding}'...`);
      runWrangler(["d1", "migrations", "apply", targetProfile.d1DatabaseBinding, "--remote", "--config", effectiveConfigPath]);
    }

    const deployArguments = ["deploy", "--config", effectiveConfigPath, "--keep-vars"];

    for (const variableName of targetProfile.plaintextVariables) {
      const rawValue = process.env[variableName];
      if (rawValue !== undefined && rawValue.trim() !== "") {
        deployArguments.push("--var", `${variableName}:${rawValue}`);
      }
    }

    if (temporarySecretsPath) {
      deployArguments.push("--secrets-file", temporarySecretsPath);
    }

    console.log(`Deploying Worker using sanitized '${targetProfile.configurationFile}'...`);
    runWrangler(deployArguments);
    console.log(`Deployment succeeded for target '${targetName}'.`);
  } finally {
    if (temporarySecretsPath) {
      fs.rmSync(temporarySecretsPath, { force: true });
    }
    if (isTemporaryConfig) {
      fs.rmSync(effectiveConfigPath, { force: true });
    }
  }
}

const isDirectExecution = process.argv[1]?.endsWith("deploy-worker.mjs");
if (isDirectExecution) {
  deployWorkerTarget();
}
