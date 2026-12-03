<script setup lang="ts">
import { Cpu, Send, ShieldCheck, Sparkles, Activity, Lock } from "lucide-vue-next";
import CenteredPageShell from "../../components/CenteredPageShell.vue";

/**
 * @description Props for the pre-rendered public landing page.
 */
interface LandingPageProps {
  /**
   * @description Request origin token replaced at request time for logo URLs.
   */
  requestOrigin: string;
}

defineProps<LandingPageProps>();
</script>

<template>
  <CenteredPageShell max-width-class="max-w-xl" footer-text="Azure DevOps Remote MCP Server • Stateless Edge Architecture">
    <div class="flex flex-col items-center text-center gap-3">
      <div class="relative">
        <img :src="`${requestOrigin}/logo.png`" alt="Azure DevOps MCP Logo" class="size-24 rounded-2xl shadow-lg border border-base-300 object-cover" />
      </div>
      <div class="space-y-1.5">
        <div class="inline-flex items-center gap-2 badge badge-success badge-soft font-semibold px-3 py-3 text-xs">
          <span class="size-2 rounded-full bg-success animate-pulse" aria-hidden="true"></span>
          <span>Online &amp; Ready</span>
        </div>
        <h1 class="text-2xl sm:text-3xl font-bold tracking-tight text-secondary">Azure DevOps MCP</h1>
        <p class="text-sm text-base-content/75 max-w-md mx-auto leading-relaxed">Remote Model Context Protocol (MCP) Server running on Cloudflare Workers.</p>
      </div>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-left">
      <div class="rounded-xl bg-base-100/80 border border-base-300 p-3.5 flex items-start gap-3">
        <div class="p-2 rounded-lg bg-primary/15 text-secondary shrink-0">
          <Cpu class="size-4" aria-hidden="true" />
        </div>
        <div>
          <h2 class="text-xs font-semibold uppercase tracking-wide text-base-content">Dual-Protocol MCP</h2>
          <p class="text-xs text-base-content/70 mt-0.5">Supports <code>2026-07-28</code> &amp; <code>2025-11-25</code> stateless lanes.</p>
        </div>
      </div>

      <div class="rounded-xl bg-base-100/80 border border-base-300 p-3.5 flex items-start gap-3">
        <div class="p-2 rounded-lg bg-success/15 text-success shrink-0">
          <ShieldCheck class="size-4" aria-hidden="true" />
        </div>
        <div>
          <h2 class="text-xs font-semibold uppercase tracking-wide text-base-content">OAuth 2.1 + PKCE</h2>
          <p class="text-xs text-base-content/70 mt-0.5">Client ID Metadata Documents (CIMD) &amp; scoped tokens.</p>
        </div>
      </div>

      <div class="rounded-xl bg-base-100/80 border border-base-300 p-3.5 flex items-start gap-3">
        <div class="p-2 rounded-lg bg-warning/15 text-warning shrink-0">
          <Send class="size-4" aria-hidden="true" />
        </div>
        <div>
          <h2 class="text-xs font-semibold uppercase tracking-wide text-base-content">Telegram HITL</h2>
          <p class="text-xs text-base-content/70 mt-0.5">Human-in-the-Loop approval gate for write operations.</p>
        </div>
      </div>

      <div class="rounded-xl bg-base-100/80 border border-base-300 p-3.5 flex items-start gap-3">
        <div class="p-2 rounded-lg bg-info/15 text-info shrink-0">
          <Sparkles class="size-4" aria-hidden="true" />
        </div>
        <div>
          <h2 class="text-xs font-semibold uppercase tracking-wide text-base-content">Dynamic D1 Skills</h2>
          <p class="text-xs text-base-content/70 mt-0.5">SEP-2640 skills, <code>skill://</code> resources &amp; prompts.</p>
        </div>
      </div>
    </div>

    <div class="flex flex-col sm:flex-row gap-2.5 pt-1">
      <a href="/healthz" class="btn btn-outline btn-sm flex-1 gap-2 cursor-pointer">
        <Activity class="size-4" aria-hidden="true" />
        <span>Health Probe</span>
      </a>
      <a href="/admin/skills" class="btn btn-primary btn-sm flex-1 gap-2 cursor-pointer">
        <Lock class="size-4" aria-hidden="true" />
        <span>Skills Admin Console</span>
      </a>
    </div>
  </CenteredPageShell>
</template>
