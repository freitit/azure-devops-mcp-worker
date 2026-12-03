/**
 * @description Presentation controllers barrel export.
 */
export { HealthController } from "./health.controller";
export { OAuthAuthorizeController } from "./oauth-authorize.controller";
export type { SecretVerifier } from "./oauth-authorize.controller";
export { OpenIdDiscoveryController } from "./openid-discovery.controller";
export type { JsonWebKeySetDocument, OpenIdProviderMetadata } from "./openid-discovery.controller";
export { TelegramWebhookController } from "./telegram-webhook.controller";
export { McpProtocolController } from "./mcp-protocol.controller";
export type { McpRequestDispatchContext } from "./mcp-protocol.controller";
export { SkillAdminController } from "./skill-admin.controller";
