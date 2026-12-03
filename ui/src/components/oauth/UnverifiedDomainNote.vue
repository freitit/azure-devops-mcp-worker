<script setup lang="ts">
import { ShieldQuestion } from "lucide-vue-next";
</script>

<template>
  <div class="flex flex-wrap items-center gap-2">
    <strong class="text-base-content/90">Client Verification:</strong>
    <span class="inline-flex items-center gap-1.5 text-base-content/70 unverified-note">
      <ShieldQuestion class="size-3.5" aria-hidden="true" />
      <span>Unverified client name (no CIMD domain)</span>
    </span>
  </div>
</template>
