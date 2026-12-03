<script setup lang="ts">
import ThemeToggleButton from "./ThemeToggleButton.vue";

/**
 * @description Props configuring the centered single-card page layout shared across public, OAuth, and error pages.
 */
interface CenteredPageShellProps {
  /**
   * @description Maximum width utility class applied to the main card container.
   */
  maxWidthClass?: string;

  /**
   * @description Optional footer caption rendered beneath the card.
   */
  footerText?: string;
}

withDefaults(defineProps<CenteredPageShellProps>(), {
  maxWidthClass: "max-w-lg",
  footerText: "Azure DevOps MCP Server • Cloudflare Workers",
});
</script>

<template>
  <div class="min-h-screen bg-base-100 text-base-content mcp-surface-grid flex flex-col items-center justify-center p-4 sm:p-6">
    <div :class="['w-full', maxWidthClass]">
      <div class="flex justify-end mb-3">
        <ThemeToggleButton :static-mode="true" />
      </div>
      <main class="card bg-base-200/95 border border-base-300 shadow-2xl">
        <div class="card-body p-6 sm:p-8 gap-5">
          <slot />
        </div>
      </main>
      <footer class="mt-4 text-center text-xs text-base-content/60">
        {{ footerText }}
      </footer>
    </div>
  </div>
</template>
