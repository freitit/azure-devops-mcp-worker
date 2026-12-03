<script setup lang="ts">
import { LogOut, ShieldCheck } from "lucide-vue-next";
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
  <header class="sticky top-0 z-30 bg-base-200 border-b border-base-300">
    <div class="max-w-[1440px] mx-auto px-4 sm:px-6 min-h-13 py-2 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
      <div class="flex items-center gap-3 min-w-0">
        <img :src="`${requestOrigin}/logo.png`" alt="Azure DevOps MCP Logo" class="size-7 rounded-md border border-base-300 shrink-0 object-cover" />
        <div class="min-w-0 flex items-center gap-2 flex-wrap">
          <span class="hidden sm:inline text-xs font-medium text-base-content/55">Azure DevOps MCP</span>
          <span class="hidden sm:inline text-xs text-base-content/35" aria-hidden="true">/</span>
          <h1 class="text-sm sm:text-[15px] font-semibold tracking-tight text-base-content m-0">Skills Admin Console</h1>
          <span class="inline-flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-base-content/75 bg-base-100 border border-base-300 px-2 py-0.5 rounded-md">
            <span :class="['size-1.5 rounded-full', enabledSkillsCount > 0 ? 'bg-success' : 'bg-base-content/35']" aria-hidden="true"></span>
            <span>{{ enabledSkillsCount }}/{{ totalSkillsCount }} live</span>
          </span>
        </div>
      </div>

      <div class="flex items-center gap-2.5 flex-wrap lg:justify-end">
        <span class="inline-flex items-center gap-1.5 text-xs text-base-content/70">
          <ShieldCheck class="size-3.5 text-success shrink-0" aria-hidden="true" />
          <span>{{ authModeBadge }}</span>
        </span>

        <span class="hidden sm:block h-3.5 w-px bg-base-300" aria-hidden="true"></span>

        <span class="text-xs font-mono text-base-content/80 max-w-56 truncate" :title="authenticatedEmail">{{ authenticatedEmail }}</span>

        <span class="hidden sm:block h-3.5 w-px bg-base-300" aria-hidden="true"></span>

        <ThemeToggleButton :static-mode="false" @toggle="emit('toggleTheme')" />

        <a :href="logoutPath" class="btn btn-ghost btn-xs h-8 min-h-0 px-2.5 border border-base-300 text-base-content/80 gap-1.5 cursor-pointer">
          <LogOut class="size-3.5" aria-hidden="true" />
          <span>Sign out</span>
        </a>
      </div>
    </div>
  </header>
</template>
