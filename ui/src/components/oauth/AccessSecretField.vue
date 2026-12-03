<script setup lang="ts">
import { KeyRound } from "lucide-vue-next";
</script>

<template>
  <div class="space-y-1.5">
    <label for="accessSecret" class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-base-content/80">
      <KeyRound class="size-3.5 text-secondary" aria-hidden="true" />
      <span>Server Access Secret</span>
    </label>
    <input
      id="accessSecret"
      name="accessSecret"
      type="password"
      autocomplete="current-password"
      placeholder="Enter OAUTH_ACCESS_SECRET"
      required
      class="input input-bordered w-full bg-base-100 text-base-content focus:input-primary" />
  </div>
</template>
