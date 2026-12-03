<script setup lang="ts">
import { Activity, Cpu, Layers, Lock, Send, ShieldCheck } from "lucide-vue-next";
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
  <CenteredPageShell max-width-class="max-w-xl" header-label="azure-devops-mcp-worker" footer-text="Azure DevOps Remote MCP Server • Stateless Edge Architecture">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="flex items-center gap-3.5 min-w-0">
        <img :src="`${requestOrigin}/logo.png`" alt="Azure DevOps MCP Logo" class="size-10 rounded-md border border-base-300 object-cover shrink-0" />
        <div class="min-w-0">
          <h1 class="text-xl font-semibold tracking-tight text-base-content m-0">Azure DevOps MCP</h1>
          <p class="text-xs sm:text-sm text-base-content/70 m-0 mt-0.5">Remote Model Context Protocol Server on Cloudflare Workers</p>
        </div>
      </div>

      <span class="inline-flex items-center gap-1.5 text-xs font-medium text-base-content/85 px-2.5 py-1 rounded-md border border-base-300 bg-base-100 shrink-0">
        <span class="size-1.5 rounded-full bg-success" aria-hidden="true"></span>
        <span>Online &amp; Ready</span>
      </span>
    </div>

    <div class="rounded-md bg-base-100 border border-base-300 divide-y divide-base-300 text-left">
      <div class="px-4 py-3 flex items-start gap-3">
        <Cpu class="size-4 text-base-content/60 shrink-0 mt-0.5" aria-hidden="true" />
        <div class="min-w-0">
          <h2 class="text-xs font-semibold text-base-content m-0">Dual-Protocol MCP</h2>
          <p class="text-xs text-base-content/70 m-0 mt-0.5 leading-relaxed">
            Supports <code class="font-mono text-base-content/90">2026-07-28</code> &amp; <code class="font-mono text-base-content/90">2025-11-25</code> stateless lanes.
          </p>
        </div>
      </div>

      <div class="px-4 py-3 flex items-start gap-3">
        <ShieldCheck class="size-4 text-base-content/60 shrink-0 mt-0.5" aria-hidden="true" />
        <div class="min-w-0">
          <h2 class="text-xs font-semibold text-base-content m-0">OAuth 2.1 + PKCE</h2>
          <p class="text-xs text-base-content/70 m-0 mt-0.5 leading-relaxed">Client ID Metadata Documents (CIMD) &amp; scoped tokens.</p>
        </div>
      </div>

      <div class="px-4 py-3 flex items-start gap-3">
        <Send class="size-4 text-base-content/60 shrink-0 mt-0.5" aria-hidden="true" />
        <div class="min-w-0">
          <h2 class="text-xs font-semibold text-base-content m-0">Telegram HITL</h2>
          <p class="text-xs text-base-content/70 m-0 mt-0.5 leading-relaxed">Human-in-the-Loop approval gate for write operations.</p>
        </div>
      </div>

      <div class="px-4 py-3 flex items-start gap-3">
        <Layers class="size-4 text-base-content/60 shrink-0 mt-0.5" aria-hidden="true" />
        <div class="min-w-0">
          <h2 class="text-xs font-semibold text-base-content m-0">Dynamic D1 Skills</h2>
          <p class="text-xs text-base-content/70 m-0 mt-0.5 leading-relaxed">SEP-2640 skills, <code class="font-mono text-base-content/90">skill://</code> resources &amp; prompts.</p>
        </div>
      </div>
    </div>

    <div class="flex flex-col sm:flex-row gap-2.5 pt-1">
      <a href="/healthz" class="btn btn-outline btn-sm border-base-300 flex-1 gap-2 cursor-pointer">
        <Activity class="size-3.5" aria-hidden="true" />
        <span>Health Probe</span>
      </a>
      <a href="/admin/skills" class="btn btn-primary btn-sm flex-1 gap-2 cursor-pointer">
        <Lock class="size-3.5" aria-hidden="true" />
        <span>Skills Admin Console</span>
      </a>
    </div>
  </CenteredPageShell>
</template>
