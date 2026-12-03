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
  <label class="scope-item hover-row flex items-start gap-3 px-3.5 py-3 cursor-pointer">
    <input type="checkbox" name="scope" :value="scopeValue" :checked="isChecked" class="checkbox checkbox-primary checkbox-xs mt-0.5 shrink-0" />
    <span class="text-xs sm:text-[13px] text-base-content leading-snug">
      <code class="px-1.5 py-0.5 rounded bg-base-200 border border-base-300 text-base-content font-mono text-[11px] font-medium">{{ scopeValue }}</code>
      <span class="text-base-content/75"> — {{ scopeDescription }}</span>
    </span>
  </label>
</template>
