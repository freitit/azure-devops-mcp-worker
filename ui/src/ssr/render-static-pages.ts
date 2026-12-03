import { createSSRApp, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { UI_TEMPLATE_TOKENS } from "../../../src/presentation/constants/ui-template.constants";
import AccessSecretField from "../components/oauth/AccessSecretField.vue";
import LoopbackWarningAlert from "../components/oauth/LoopbackWarningAlert.vue";
import ScopeCheckboxItem from "../components/oauth/ScopeCheckboxItem.vue";
import UnverifiedDomainNote from "../components/oauth/UnverifiedDomainNote.vue";
import VerifiedDomainBadge from "../components/oauth/VerifiedDomainBadge.vue";
import AccessDeniedPage from "../pages/static/AccessDeniedPage.vue";
import LandingPage from "../pages/static/LandingPage.vue";
import OAuthAuthorizePage from "../pages/static/OAuthAuthorizePage.vue";
import OAuthErrorPage from "../pages/static/OAuthErrorPage.vue";

/**
 * @description Collection of Vue-rendered static HTML bodies and reusable fragments emitted during the UI build.
 */
export interface RenderedStaticPagesResult {
  /**
   * @description Pre-rendered HTML body for the public `/` landing page.
   */
  landingHtml: string;

  /**
   * @description Pre-rendered HTML body for the `/admin/*` access denied page.
   */
  accessDeniedHtml: string;

  /**
   * @description Pre-rendered HTML body for the `/oauth/authorize` consent page.
   */
  oauthAuthorizeHtml: string;

  /**
   * @description Pre-rendered HTML body for the `/oauth/authorize` error page.
   */
  oauthErrorHtml: string;

  /**
   * @description Pre-rendered HTML fragment for a verified CIMD client domain badge.
   */
  oauthVerifiedDomainFragment: string;

  /**
   * @description Pre-rendered HTML fragment for an unverified client note.
   */
  oauthUnverifiedDomainFragment: string;

  /**
   * @description Pre-rendered HTML fragment for the loopback redirect warning alert.
   */
  oauthLoopbackWarningFragment: string;

  /**
   * @description Pre-rendered HTML fragment for a checked OAuth scope checkbox row.
   */
  oauthScopeCheckedFragment: string;

  /**
   * @description Pre-rendered HTML fragment for an unchecked OAuth scope checkbox row.
   */
  oauthScopeUncheckedFragment: string;

  /**
   * @description Pre-rendered HTML fragment for the optional `OAUTH_ACCESS_SECRET` password input.
   */
  oauthAccessSecretFragment: string;
}

/**
 * @description Renders a single-root Vue component to an HTML string using Vue's SSR renderer
 * and strips SSR hydration markers (`<!--[-->`, `<!--]-->`) if any appear.
 * @param component Vue component definition to render.
 * @param componentProps Optional root props passed to `createSSRApp`.
 * @returns Promise resolving to the clean rendered HTML string.
 */
async function renderVueComponentHtml(component: Component, componentProps: Record<string, unknown> = {}): Promise<string> {
  const ssrApplication = createSSRApp(component, componentProps);
  const rawHtml = await renderToString(ssrApplication);
  return rawHtml.replace(/<!--\[-->|<!--\]-->/g, "").trim();
}

/**
 * @description Pre-renders all static Worker pages and OAuth consent sub-fragments using Vue 3 SSR
 * with sentinel placeholder tokens for zero-runtime request-time substitution.
 * @returns Promise resolving to all pre-rendered HTML strings and fragments.
 */
export async function renderStaticPages(): Promise<RenderedStaticPagesResult> {
  const [
    landingHtml,
    accessDeniedHtml,
    oauthAuthorizeHtml,
    oauthErrorHtml,
    oauthVerifiedDomainFragment,
    oauthUnverifiedDomainFragment,
    oauthLoopbackWarningFragment,
    oauthScopeCheckedFragment,
    oauthScopeUncheckedFragment,
    oauthAccessSecretFragment,
  ] = await Promise.all([
    renderVueComponentHtml(LandingPage, {
      requestOrigin: UI_TEMPLATE_TOKENS.REQUEST_ORIGIN,
    }),
    renderVueComponentHtml(AccessDeniedPage, {
      requestOrigin: UI_TEMPLATE_TOKENS.REQUEST_ORIGIN,
      statusCode: UI_TEMPLATE_TOKENS.STATUS_CODE,
      reason: UI_TEMPLATE_TOKENS.REASON,
    }),
    renderVueComponentHtml(OAuthAuthorizePage, {
      requestOrigin: UI_TEMPLATE_TOKENS.REQUEST_ORIGIN,
      clientName: UI_TEMPLATE_TOKENS.CLIENT_NAME,
      clientId: UI_TEMPLATE_TOKENS.CLIENT_ID,
      redirectHost: UI_TEMPLATE_TOKENS.REDIRECT_HOST,
      consentHandle: UI_TEMPLATE_TOKENS.CONSENT_HANDLE,
      clientDomainSection: UI_TEMPLATE_TOKENS.CLIENT_DOMAIN_SECTION,
      loopbackWarningSection: UI_TEMPLATE_TOKENS.LOOPBACK_WARNING_SECTION,
      scopeItemsSection: UI_TEMPLATE_TOKENS.SCOPE_ITEMS_SECTION,
      accessSecretSection: UI_TEMPLATE_TOKENS.ACCESS_SECRET_SECTION,
    }),
    renderVueComponentHtml(OAuthErrorPage, {
      requestOrigin: UI_TEMPLATE_TOKENS.REQUEST_ORIGIN,
      errorMessage: UI_TEMPLATE_TOKENS.ERROR_MESSAGE,
    }),
    renderVueComponentHtml(VerifiedDomainBadge, {
      clientDomain: UI_TEMPLATE_TOKENS.CLIENT_DOMAIN,
    }),
    renderVueComponentHtml(UnverifiedDomainNote),
    renderVueComponentHtml(LoopbackWarningAlert, {
      redirectHost: UI_TEMPLATE_TOKENS.REDIRECT_HOST,
    }),
    renderVueComponentHtml(ScopeCheckboxItem, {
      scopeValue: UI_TEMPLATE_TOKENS.SCOPE_VALUE,
      scopeDescription: UI_TEMPLATE_TOKENS.SCOPE_DESCRIPTION,
      isChecked: true,
    }),
    renderVueComponentHtml(ScopeCheckboxItem, {
      scopeValue: UI_TEMPLATE_TOKENS.SCOPE_VALUE,
      scopeDescription: UI_TEMPLATE_TOKENS.SCOPE_DESCRIPTION,
      isChecked: false,
    }),
    renderVueComponentHtml(AccessSecretField),
  ]);

  return {
    landingHtml,
    accessDeniedHtml,
    oauthAuthorizeHtml,
    oauthErrorHtml,
    oauthVerifiedDomainFragment,
    oauthUnverifiedDomainFragment,
    oauthLoopbackWarningFragment,
    oauthScopeCheckedFragment,
    oauthScopeUncheckedFragment,
    oauthAccessSecretFragment,
  };
}
