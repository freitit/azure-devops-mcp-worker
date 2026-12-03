<script setup lang="ts">
import { LogOut, ShieldCheck, User } from "lucide-vue-next";
import ThemeToggleButton from "../ThemeToggleButton.vue";

/**
 * @description Props for the sticky top navigation bar in the Skills Admin Console.
 */
interface AdminNavbarProps {
  /**
   * @description Request origin URL used to load the brand logo.
   */
  requestOrigin: string;

  /**
   * @description Human-readable authentication mode label.
   */
  authModeBadge: string;

  /**
   * @description Verified administrator email address.
   */
  authenticatedEmail: string;

  /**
   * @description Cloudflare Access logout endpoint path.
   */
  logoutPath: string;

  /**
   * @description Total number of stored dynamic skills in D1.
   */
  totalSkillsCount: number;

  /**
   * @description Number of currently enabled skills exposed on `/mcp`.
   */
  enabledSkillsCount: number;
}

defineProps<AdminNavbarProps>();

const emit = defineEmits<{
  /**
   * @description Emitted when the administrator toggles Dark / Light theme.
   */
  toggleTheme: [];
}>();
</script>

<template>
  <header class="sticky top-0 z-30 bg-base-200/95 backdrop-blur border-b border-base-300 px-4 sm:px-6 py-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
    <div class="flex items-center gap-3 min-w-0">
      <img :src="`${requestOrigin}/logo.png`" alt="Azure DevOps MCP Logo" class="size-9 rounded-lg border border-base-300 shrink-0 object-cover" />
      <div class="min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <h1 class="text-base sm:text-lg font-bold text-secondary m-0">Skills Admin Console</h1>
          <span class="badge badge-sm badge-neutral font-mono"> {{ enabledSkillsCount }}/{{ totalSkillsCount }} live </span>
        </div>
        <p class="text-xs text-base-content/65 truncate m-0">Dynamic SEP-2640 Skills, <code class="font-mono">skill://</code> Resources &amp; MCP Prompts (Cloudflare D1)</p>
      </div>
    </div>

    <div class="flex items-center gap-2 flex-wrap lg:justify-end">
      <span class="badge badge-success badge-soft gap-1 text-xs font-medium py-2.5">
        <ShieldCheck class="size-3.5" aria-hidden="true" />
        <span>{{ authModeBadge }}</span>
      </span>

      <span class="badge badge-outline border-base-300 bg-base-100 gap-1.5 text-xs font-medium py-2.5 max-w-56 truncate">
        <User class="size-3.5 text-base-content/70 shrink-0" aria-hidden="true" />
        <span class="truncate">{{ authenticatedEmail }}</span>
      </span>

      <ThemeToggleButton :static-mode="false" @toggle="emit('toggleTheme')" />

      <a :href="logoutPath" class="btn btn-outline btn-sm gap-1.5 cursor-pointer">
        <LogOut class="size-3.5" aria-hidden="true" />
        <span>Sign out</span>
      </a>
    </div>
  </header>
</template>
