<script setup lang="ts">
import { Moon, Sun } from "lucide-vue-next";

/**
 * @description Props controlling whether the theme toggle button attaches static DOM hooks or relies on Vue event listeners.
 */
interface ThemeToggleButtonProps {
  /**
   * @description When true, emits `data-theme-toggle` for static pre-rendered pages; set false inside the Vue SPA.
   */
  staticMode?: boolean;
}

withDefaults(defineProps<ThemeToggleButtonProps>(), {
  staticMode: true,
});

const emit = defineEmits<{
  /**
   * @description Emitted when the user clicks the theme toggle button inside an interactive Vue view.
   */
  toggle: [];
}>();

/**
 * @description Forwards button activation to parent Vue listeners when running in interactive SPA mode.
 */
function handleButtonClick(): void {
  emit("toggle");
}
</script>

<template>
  <button
    type="button"
    :data-theme-toggle="staticMode ? '' : undefined"
    class="btn btn-ghost btn-sm btn-circle border border-base-300 bg-base-200/70 hover:bg-base-300 transition-colors cursor-pointer"
    aria-label="Toggle dark and light theme"
    title="Toggle dark / light theme"
    @click="handleButtonClick">
    <Sun class="theme-icon-sun size-4 text-warning" aria-hidden="true" />
    <Moon class="theme-icon-moon size-4 text-primary" aria-hidden="true" />
  </button>
</template>
