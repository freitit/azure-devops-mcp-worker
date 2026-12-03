<script setup lang="ts">
import { AlertTriangle } from "lucide-vue-next";

/**
 * @description Props for the loopback redirect warning alert.
 */
interface LoopbackWarningAlertProps {
  /**
   * @description Escaped redirect target host token.
   */
  redirectHost: string;
}

defineProps<LoopbackWarningAlertProps>();
</script>

<template>
  <div role="alert" class="rounded-md border border-warning/30 border-l-2 border-l-warning bg-warning/8 px-3.5 py-2.5 flex items-start gap-2.5 text-xs leading-relaxed text-base-content/90">
    <AlertTriangle class="size-4 text-warning shrink-0 mt-0.5" aria-hidden="true" />
    <span>
      Warning: Redirect target is a local loopback address (<code class="mx-0.5 px-1.5 py-0.5 rounded bg-base-200 border border-base-300 font-mono text-[11px] text-base-content">{{
        redirectHost
      }}</code
      >). Ensure you initiated this login from a trusted local application.
    </span>
  </div>
</template>
