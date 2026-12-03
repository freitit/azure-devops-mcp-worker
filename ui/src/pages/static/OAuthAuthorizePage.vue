<script setup lang="ts">
import { Check, X } from "lucide-vue-next";
import CenteredPageShell from "../../components/CenteredPageShell.vue";

/**
 * @description Props for the pre-rendered OAuth 2.1 interactive authorization consent page.
 */
interface OAuthAuthorizePageProps {
  /**
   * @description Request origin token replaced at request time.
   */
  requestOrigin: string;

  /**
   * @description Escaped OAuth client display name token.
   */
  clientName: string;

  /**
   * @description Escaped OAuth client identifier token.
   */
  clientId: string;

  /**
   * @description Escaped redirect target host token.
   */
  redirectHost: string;

  /**
   * @description Escaped CSRF-bound consent handle token.
   */
  consentHandle: string;

  /**
   * @description Slot token replaced with verified or unverified domain fragment HTML.
   */
  clientDomainSection: string;

  /**
   * @description Slot token replaced with loopback warning fragment HTML or empty string.
   */
  loopbackWarningSection: string;

  /**
   * @description Slot token replaced with rendered scope checkbox fragment HTML items.
   */
  scopeItemsSection: string;

  /**
   * @description Slot token replaced with optional access secret input fragment HTML or empty string.
   */
  accessSecretSection: string;
}

defineProps<OAuthAuthorizePageProps>();
</script>

<template>
  <CenteredPageShell max-width-class="max-w-lg" header-label="oauth / authorize" footer-text="Azure DevOps MCP • OAuth 2.1 + PKCE Authorization">
    <div class="flex items-center gap-3.5">
      <img :src="`${requestOrigin}/logo.png`" alt="Azure DevOps MCP Logo" class="size-9 rounded-md border border-base-300 object-cover shrink-0" />
      <div class="min-w-0">
        <h1 class="text-lg font-semibold tracking-tight text-base-content m-0">Authorize MCP Access</h1>
        <p class="text-xs sm:text-sm text-base-content/70 m-0 mt-0.5">
          <strong class="font-semibold text-base-content">{{ clientName }}</strong> is requesting access to Azure DevOps MCP
        </p>
      </div>
    </div>

    <div class="rounded-md bg-base-100 border border-base-300 divide-y divide-base-300 text-xs">
      <div class="px-3.5 py-2.5" v-html="clientDomainSection"></div>
      <div class="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-2">
        <span class="font-medium text-base-content/65 shrink-0">Client ID:</span>
        <code class="font-mono text-xs text-base-content/90 break-all">{{ clientId }}</code>
      </div>
      <div class="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-2">
        <span class="font-medium text-base-content/65 shrink-0">Redirect Host:</span>
        <code class="font-mono text-xs text-base-content/90 break-all">{{ redirectHost }}</code>
      </div>
    </div>

    <div v-html="loopbackWarningSection"></div>

    <form method="POST" action="/oauth/authorize" class="space-y-5">
      <input type="hidden" name="consentHandle" :value="consentHandle" />

      <div class="space-y-2">
        <div class="text-xs font-semibold text-base-content/85">Requested Permissions</div>
        <div class="rounded-md border border-base-300 bg-base-100 divide-y divide-base-300 overflow-hidden" v-html="scopeItemsSection"></div>
      </div>

      <div v-html="accessSecretSection"></div>

      <div class="flex gap-2.5 pt-1">
        <button type="submit" name="decision" value="deny" class="btn btn-outline btn-sm border-base-300 flex-1 gap-1.5 cursor-pointer" formnovalidate>
          <X class="size-3.5" aria-hidden="true" />
          <span>Deny</span>
        </button>
        <button type="submit" name="decision" value="approve" class="btn btn-primary btn-sm flex-1 gap-1.5 cursor-pointer">
          <Check class="size-3.5" aria-hidden="true" />
          <span>Approve</span>
        </button>
      </div>
    </form>
  </CenteredPageShell>
</template>
