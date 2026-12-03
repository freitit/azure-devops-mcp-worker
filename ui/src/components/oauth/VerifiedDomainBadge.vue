<script setup lang="ts">
import { ShieldCheck } from "lucide-vue-next";

/**
 * @description Props for the verified CIMD client domain row.
 */
interface VerifiedDomainBadgeProps {
  /**
   * @description Verified CIMD domain placeholder token.
   */
  clientDomain: string;
}

defineProps<VerifiedDomainBadgeProps>();
</script>

<template>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <strong class="font-medium text-base-content/65">Verified Client Domain:</strong>
    <span class="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-success verified-domain">
      <ShieldCheck class="size-3.5 shrink-0" aria-hidden="true" />
      <span>{{ clientDomain }}</span>
    </span>
  </div>
</template>
