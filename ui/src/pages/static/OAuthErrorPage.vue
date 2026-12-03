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
  <CenteredPageShell max-width-class="max-w-md" footer-text="Azure DevOps MCP • OAuth 2.1 Authorization Server">
    <div class="flex flex-col items-center text-center gap-3">
      <img :src="`${requestOrigin}/logo.png`" alt="Azure DevOps MCP Logo" class="size-14 rounded-xl border border-base-300 shadow-md object-cover" />
      <div class="size-12 rounded-full bg-error/15 text-error flex items-center justify-center border border-error/30">
        <AlertOctagon class="size-6" aria-hidden="true" />
      </div>
      <h1 class="text-xl font-bold text-error">Authorization Request Error</h1>
    </div>

    <div role="alert" class="alert alert-error alert-soft text-sm leading-relaxed text-left">
      <span>{{ errorMessage }}</span>
    </div>

    <p class="text-xs text-base-content/70 text-center leading-relaxed m-0">Please close this window and restart the authorization request from your MCP client.</p>

    <div class="flex justify-center">
      <a href="/" class="btn btn-outline btn-sm gap-2 cursor-pointer">
        <ArrowLeft class="size-4" aria-hidden="true" />
        <span>Back to Home</span>
      </a>
    </div>
  </CenteredPageShell>
</template>
