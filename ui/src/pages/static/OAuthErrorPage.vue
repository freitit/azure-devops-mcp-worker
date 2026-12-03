<script setup lang="ts">
import { AlertOctagon, ArrowLeft } from "lucide-vue-next";
import CenteredPageShell from "../../components/CenteredPageShell.vue";

/**
 * @description Props for the pre-rendered OAuth authorization error page.
 */
interface OAuthErrorPageProps {
  /**
   * @description Request origin token replaced at request time.
   */
  requestOrigin: string;

  /**
   * @description Escaped authorization error description token.
   */
  errorMessage: string;
}

defineProps<OAuthErrorPageProps>();
</script>

<template>
  <CenteredPageShell max-width-class="max-w-md" header-label="oauth / error" footer-text="Azure DevOps MCP • OAuth 2.1 Authorization Server">
    <div class="flex items-start gap-3.5">
      <img :src="`${requestOrigin}/logo.png`" alt="Azure DevOps MCP Logo" class="size-9 rounded-md border border-base-300 object-cover shrink-0 mt-0.5" />
      <div class="min-w-0 space-y-1">
        <div class="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-error">
          <AlertOctagon class="size-3.5 shrink-0" aria-hidden="true" />
          <span>OAuth 2.1 Error</span>
        </div>
        <h1 class="text-lg font-semibold tracking-tight text-base-content m-0">Authorization Request Error</h1>
      </div>
    </div>

    <div role="alert" class="rounded-md border border-error/30 border-l-2 border-l-error bg-error/8 px-3.5 py-3 text-sm text-base-content leading-relaxed">
      <span>{{ errorMessage }}</span>
    </div>

    <p class="text-xs text-base-content/65 leading-relaxed m-0">Please close this window and restart the authorization request from your MCP client.</p>

    <div class="flex justify-start pt-1">
      <a href="/" class="btn btn-outline btn-sm border-base-300 gap-2 cursor-pointer">
        <ArrowLeft class="size-3.5" aria-hidden="true" />
        <span>Back to Home</span>
      </a>
    </div>
  </CenteredPageShell>
</template>
