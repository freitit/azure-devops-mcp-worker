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
 * @description Creates a temporary Wrangler configuration file in the workspace root when
 * an optional resource ID secret (`CLOUDFLARE_OAUTH_KV_ID` / `CLOUDFLARE_D1_DATABASE_ID`)
 * overrides a public placeholder in `wrangler*.jsonc`.
 * @param targetName Target Worker key (`auth` or `mcp`).
 * @param targetProfile Target deployment profile configuration.
 * @returns Path to the effective Wrangler config and a flag indicating whether it is temporary.
 */
function resolveConfigurationFile(targetName, targetProfile) {
  const resourceId = process.env[targetProfile.resourceIdEnvironmentVariable];
  if (!resourceId || resourceId.trim() === "") {
    return { effectiveConfigPath: targetProfile.configurationFile, isTemporaryConfig: false };
  }

  const rawConfigContent = fs.readFileSync(targetProfile.configurationFile, "utf8");
  const updatedConfigContent = rawConfigContent.replace(targetProfile.resourceIdPlaceholder, resourceId.trim());
  const temporaryConfigPath = `.wrangler-ci-${targetName}-${process.pid}.jsonc`;
  fs.writeFileSync(temporaryConfigPath, updatedConfigContent, { encoding: "utf8", mode: 0o600 });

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

    console.log(`Deploying Worker using '${targetProfile.configurationFile}'...`);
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

deployWorkerTarget();
