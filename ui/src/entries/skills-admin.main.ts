import { createApp } from "vue";
import "../styles/theme.css";
import SkillsAdminPage from "../pages/admin/SkillsAdminPage.vue";
import type { SkillsAdminBootstrapConfig } from "../types/skills-admin.types";

/**
 * @description Element ID of the inline JSON script carrying Skills Admin bootstrap settings.
 */
const BOOTSTRAP_SCRIPT_ELEMENT_ID = "skills-admin-bootstrap";

/**
 * @description Reads and validates the inline JSON bootstrap configuration emitted by `SkillAdminController`.
 * @returns Parsed `SkillsAdminBootstrapConfig` with safe defaults when mounted locally.
 */
function readBootstrapConfig(): SkillsAdminBootstrapConfig {
  const scriptElement = document.getElementById(BOOTSTRAP_SCRIPT_ELEMENT_ID);
  const rawJson = scriptElement?.textContent?.trim() || "{}";
  try {
    const parsedConfig = JSON.parse(rawJson) as Partial<SkillsAdminBootstrapConfig>;
    return {
      apiBase: parsedConfig.apiBase ?? "/api/admin/skills",
      csrfHeaderName: parsedConfig.csrfHeaderName ?? "x-requested-with",
      csrfHeaderValue: parsedConfig.csrfHeaderValue ?? "fetch",
      authenticatedEmail: parsedConfig.authenticatedEmail ?? "",
      isLocalDevBypass: Boolean(parsedConfig.isLocalDevBypass),
      authModeBadge: parsedConfig.authModeBadge ?? "Google via Cloudflare Access",
      logoutPath: parsedConfig.logoutPath ?? "/cdn-cgi/access/logout",
      requestOrigin: parsedConfig.requestOrigin ?? window.location.origin,
    };
  } catch {
    return {
      apiBase: "/api/admin/skills",
      csrfHeaderName: "x-requested-with",
      csrfHeaderValue: "fetch",
      authenticatedEmail: "",
      isLocalDevBypass: false,
      authModeBadge: "Google via Cloudflare Access",
      logoutPath: "/cdn-cgi/access/logout",
      requestOrigin: window.location.origin,
    };
  }
}

const bootstrapConfig = readBootstrapConfig();
createApp(SkillsAdminPage, { bootstrapConfig }).mount("#app");
