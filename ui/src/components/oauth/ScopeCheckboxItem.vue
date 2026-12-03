<script setup lang="ts">
/**
 * @description Props for an OAuth scope permission checkbox row.
 */
interface ScopeCheckboxItemProps {
  /**
   * @description Scope identifier token (for example `mcp:read`).
   */
  scopeValue: string;

  /**
   * @description Human-readable scope permission summary token.
   */
  scopeDescription: string;

  /**
   * @description Whether the checkbox should carry the HTML `checked` attribute.
   */
  isChecked: boolean;
}

defineProps<ScopeCheckboxItemProps>();
</script>

<template>
  <label class="scope-item flex items-start gap-3 p-3 rounded-xl bg-base-100/80 border border-base-300 hover:border-primary/60 transition-colors cursor-pointer">
    <input type="checkbox" name="scope" :value="scopeValue" :checked="isChecked" class="checkbox checkbox-primary checkbox-sm mt-0.5 shrink-0" />
    <span class="text-xs sm:text-sm text-base-content leading-snug">
      <code class="px-1.5 py-0.5 rounded bg-base-300/70 text-secondary font-mono text-xs font-semibold">{{ scopeValue }}</code>
      <span class="text-base-content/80"> — {{ scopeDescription }}</span>
    </span>
  </label>
</template>
