<script setup lang="ts">
import { ArrowLeft, ShieldAlert } from "lucide-vue-next";
import CenteredPageShell from "../../components/CenteredPageShell.vue";

/**
 * @description Props for the pre-rendered Cloudflare Access denial page.
 */
interface AccessDeniedPageProps {
  /**
   * @description Request origin token replaced at request time.
   */
  requestOrigin: string;

  /**
   * @description HTTP status code token (`401`, `403`, or `503`).
   */
  statusCode: string;

  /**
   * @description Human-readable access denial reason token.
   */
  reason: string;
}

defineProps<AccessDeniedPageProps>();
</script>

<template>
  <CenteredPageShell max-width-class="max-w-lg" header-label="admin / access" footer-text="Protected by Cloudflare Zero Trust Access">
    <div class="flex items-start gap-3.5">
      <img :src="`${requestOrigin}/logo.png`" alt="Azure DevOps MCP Logo" class="size-9 rounded-md border border-base-300 object-cover shrink-0 mt-0.5" />
      <div class="min-w-0 space-y-1">
        <div class="inline-flex items-center gap-1.5 font-mono tabular-nums text-xs font-medium text-error">
          <ShieldAlert class="size-3.5 shrink-0" aria-hidden="true" />
          <span>HTTP {{ statusCode }}</span>
        </div>
        <h1 class="text-lg font-semibold tracking-tight text-base-content m-0">Skills Admin Access Denied ({{ statusCode }})</h1>
      </div>
    </div>

    <div role="alert" class="rounded-md border border-error/30 border-l-2 border-l-error bg-error/8 px-3.5 py-3 text-sm text-base-content leading-relaxed">
      <span>{{ reason }}</span>
    </div>

    <div class="rounded-md bg-base-100 border border-base-300 px-3.5 py-3 text-xs text-base-content/75 leading-relaxed">
      <p class="m-0">
        Protect <code class="px-1 py-0.5 rounded bg-base-200 border border-base-300 text-base-content font-mono text-[11px]">/admin/*</code> and
        <code class="px-1 py-0.5 rounded bg-base-200 border border-base-300 text-base-content font-mono text-[11px]">/api/admin/*</code> behind a Cloudflare Zero Trust Access Application with Google
        Identity Provider.
      </p>
    </div>

    <div class="flex justify-start pt-1">
      <a href="/" class="btn btn-outline btn-sm border-base-300 gap-2 cursor-pointer">
        <ArrowLeft class="size-3.5" aria-hidden="true" />
        <span>Return to Server Home</span>
      </a>
    </div>
  </CenteredPageShell>
</template>
