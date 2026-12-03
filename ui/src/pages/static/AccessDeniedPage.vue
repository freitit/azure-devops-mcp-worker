<script setup lang="ts">
import { ShieldAlert, ArrowLeft } from "lucide-vue-next";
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
  <CenteredPageShell max-width-class="max-w-lg" footer-text="Protected by Cloudflare Zero Trust Access">
    <div class="flex flex-col items-center text-center gap-3">
      <img :src="`${requestOrigin}/logo.png`" alt="Azure DevOps MCP Logo" class="size-14 rounded-xl border border-base-300 shadow-md object-cover" />
      <div class="size-12 rounded-full bg-error/15 text-error flex items-center justify-center border border-error/30">
        <ShieldAlert class="size-6" aria-hidden="true" />
      </div>
      <div class="space-y-1">
        <span class="badge badge-error badge-soft font-mono text-xs font-semibold">HTTP {{ statusCode }}</span>
        <h1 class="text-xl font-bold text-error">Skills Admin Access Denied ({{ statusCode }})</h1>
      </div>
    </div>

    <div role="alert" class="alert alert-error alert-soft text-sm leading-relaxed">
      <span>{{ reason }}</span>
    </div>

    <div class="rounded-xl bg-base-100/80 border border-base-300 p-4 text-xs sm:text-sm text-base-content/80 leading-relaxed space-y-2">
      <p class="m-0">
        Protect <code class="px-1.5 py-0.5 rounded bg-base-300/70 text-secondary font-mono text-xs">/admin/*</code> and
        <code class="px-1.5 py-0.5 rounded bg-base-300/70 text-secondary font-mono text-xs">/api/admin/*</code> behind a Cloudflare Zero Trust Access Application with Google Identity Provider.
      </p>
    </div>

    <div class="flex justify-center">
      <a href="/" class="btn btn-outline btn-sm gap-2 cursor-pointer">
        <ArrowLeft class="size-4" aria-hidden="true" />
        <span>Return to Server Home</span>
      </a>
    </div>
  </CenteredPageShell>
</template>
