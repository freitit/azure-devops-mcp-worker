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
  <div role="alert" class="alert alert-warning alert-soft text-xs sm:text-sm leading-relaxed items-start">
    <AlertTriangle class="size-4 shrink-0 mt-0.5" aria-hidden="true" />
    <span>
      Warning: Redirect target is a local loopback address (<code class="px-1.5 py-0.5 rounded bg-warning/20 font-mono text-xs">{{ redirectHost }}</code
      >). Ensure you initiated this login from a trusted local application.
    </span>
  </div>
</template>
