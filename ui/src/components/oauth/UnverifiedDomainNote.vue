<script setup lang="ts">
import { ShieldQuestion } from "lucide-vue-next";
</script>

<template>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <strong class="font-medium text-base-content/65">Client Verification:</strong>
    <span class="inline-flex items-center gap-1.5 text-xs text-base-content/65 unverified-note">
      <ShieldQuestion class="size-3.5 shrink-0" aria-hidden="true" />
      <span>Unverified client name (no CIMD domain)</span>
    </span>
  </div>
</template>
