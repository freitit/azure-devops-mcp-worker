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
  <CenteredPageShell max-width-class="max-w-lg" footer-text="Azure DevOps MCP • OAuth 2.1 + PKCE Authorization">
    <div class="flex flex-col items-center text-center gap-2.5">
      <img :src="`${requestOrigin}/logo.png`" alt="Azure DevOps MCP Logo" class="size-16 rounded-2xl border border-base-300 shadow-lg object-cover" />
      <div class="space-y-1">
        <h1 class="text-xl font-bold text-secondary">Authorize MCP Access</h1>
        <p class="text-sm text-base-content/75 m-0">
          <strong class="text-base-content">{{ clientName }}</strong> is requesting access to Azure DevOps MCP
        </p>
      </div>
    </div>

    <div class="rounded-xl bg-base-100/80 border border-base-300 p-4 text-xs sm:text-sm space-y-2 break-all">
      <div v-html="clientDomainSection"></div>
      <div>
        <strong class="text-base-content/90">Client ID:</strong>
        <code class="ml-1 px-1.5 py-0.5 rounded bg-base-300/70 text-secondary font-mono text-xs">{{ clientId }}</code>
      </div>
      <div>
        <strong class="text-base-content/90">Redirect Host:</strong>
        <code class="ml-1 px-1.5 py-0.5 rounded bg-base-300/70 text-secondary font-mono text-xs">{{ redirectHost }}</code>
      </div>
    </div>

    <div v-html="loopbackWarningSection"></div>

    <form method="POST" action="/oauth/authorize" class="space-y-5">
      <input type="hidden" name="consentHandle" :value="consentHandle" />

      <div class="space-y-2.5">
        <div class="text-xs font-semibold uppercase tracking-wide text-base-content/80">Requested Permissions</div>
        <div class="space-y-2" v-html="scopeItemsSection"></div>
      </div>

      <div v-html="accessSecretSection"></div>

      <div class="flex gap-3 pt-1">
        <button type="submit" name="decision" value="deny" class="btn btn-outline flex-1 gap-1.5 cursor-pointer" formnovalidate>
          <X class="size-4" aria-hidden="true" />
          <span>Deny</span>
        </button>
        <button type="submit" name="decision" value="approve" class="btn btn-primary flex-1 gap-1.5 cursor-pointer">
          <Check class="size-4" aria-hidden="true" />
          <span>Approve</span>
        </button>
      </div>
    </form>
  </CenteredPageShell>
</template>
