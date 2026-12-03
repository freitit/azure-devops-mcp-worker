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
  <div class="flex flex-wrap items-center gap-2">
    <strong class="text-base-content/90">Verified Client Domain:</strong>
    <span class="badge badge-success badge-soft gap-1.5 font-semibold px-2.5 py-2.5 verified-domain">
      <ShieldCheck class="size-3.5" aria-hidden="true" />
      <span>{{ clientDomain }}</span>
    </span>
  </div>
</template>
