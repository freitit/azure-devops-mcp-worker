<script setup lang="ts">
import ThemeToggleButton from "./ThemeToggleButton.vue";

/**
 * @description Props configuring the centered single-card page layout shared across public, OAuth, and error pages.
 */
interface CenteredPageShellProps {
  /**
   * @description Maximum width utility class applied to the main container.
   */
  maxWidthClass?: string;

  /**
   * @description Quiet technical label displayed in the top-left utility strip above the main frame.
   */
  headerLabel?: string;

  /**
   * @description Optional footer caption rendered beneath the frame.
   */
  footerText?: string;
}

withDefaults(defineProps<CenteredPageShellProps>(), {
  maxWidthClass: "max-w-lg",
  headerLabel: "Azure DevOps MCP",
  footerText: "Azure DevOps MCP Server • Cloudflare Workers",
});
</script>

<template>
  <div class="min-h-screen bg-base-100 text-base-content flex flex-col items-center justify-center px-4 py-8 sm:p-8">
    <div :class="['w-full', maxWidthClass]">
      <div class="flex items-center justify-between mb-3 px-0.5">
        <span class="text-xs font-mono text-base-content/55 tracking-tight">{{ headerLabel }}</span>
        <ThemeToggleButton :static-mode="true" />
      </div>
      <main class="rounded-lg bg-base-200 border border-base-300 workbench-card p-6 sm:p-7 space-y-5">
        <slot />
      </main>
      <footer class="mt-4 text-center text-xs text-base-content/50">
        {{ footerText }}
      </footer>
    </div>
  </div>
</template>
