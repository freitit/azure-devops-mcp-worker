<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";
import { AlertCircle, CheckCircle2, Download, RotateCcw, Save } from "lucide-vue-next";
import type { NotificationSeverity, SkillEditorDraft } from "../../types/skills-admin.types";
import PromptArgumentsEditor from "./PromptArgumentsEditor.vue";
import SkillFilesEditor from "./SkillFilesEditor.vue";

/**
 * @description Props for the main skill create/edit workspace panel.
 */
interface SkillEditorProps {
  /**
   * @description Active skill draft bound via `v-model`.
   */
  modelValue: SkillEditorDraft;

  /**
   * @description Existing skill slug being edited, or null when creating a new skill.
   */
  activeSlug: string | null;

  /**
   * @description Whether the draft has unsaved local edits.
   */
  isDirty: boolean;

  /**
   * @description True while a `PUT /api/admin/skills/:slug` request is in flight.
   */
  isSaving: boolean;

  /**
   * @description Optional inline status banner message rendered above the form.
   */
  inlineBanner: { severity: NotificationSeverity; message: string } | null;
}

const props = defineProps<SkillEditorProps>();

const emit = defineEmits<{
  /**
   * @description Emits updated draft object.
   */
  "update:modelValue": [value: SkillEditorDraft];

  /**
   * @description Submits the current draft to Cloudflare D1.
   */
  "save": [];

  /**
   * @description Resets the editor back to a clean new-skill template.
   */
  "reset": [];

  /**
   * @description Downloads the current draft as an importable `.bundle.json` file.
   */
  "exportJson": [];

  /**
   * @description Clears the inline status banner.
   */
  "dismissBanner": [];
}>();

/**
 * @description Updates a subset of fields on the active editor draft immutably.
 * @param patch Partial draft properties to update.
 */
function updateDraft(patch: Partial<SkillEditorDraft>): void {
  emit("update:modelValue", { ...props.modelValue, ...patch });
}

/**
 * @description Handles `Ctrl+S` / `Cmd+S` keyboard shortcuts inside the editor to trigger saving to D1.
 * @param keyboardEvent Window keydown event.
 */
function handleKeyboardSaveShortcut(keyboardEvent: KeyboardEvent): void {
  if ((keyboardEvent.ctrlKey || keyboardEvent.metaKey) && keyboardEvent.key.toLowerCase() === "s") {
    keyboardEvent.preventDefault();
    if (!props.isSaving) {
      emit("save");
    }
  }
}

onMounted(() => {
  window.addEventListener("keydown", handleKeyboardSaveShortcut);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleKeyboardSaveShortcut);
});
</script>

<template>
  <section class="bg-base-100 flex-1 min-w-0 flex flex-col">
    <div class="px-5 sm:px-7 py-4 border-b border-base-300 bg-base-200/35 flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0">
        <div class="flex items-center gap-2.5 flex-wrap">
          <h2 id="editorHeading" :class="['text-base sm:text-lg font-semibold tracking-tight text-base-content m-0', activeSlug ? 'font-mono' : '']">
            {{ activeSlug ? activeSlug : "New Skill" }}
          </h2>
          <span class="text-[11px] font-mono text-base-content/60 px-2 py-0.5 rounded bg-base-200 border border-base-300">
            {{ activeSlug ? "Editing" : "New Draft" }}
          </span>
          <span v-if="isDirty" class="inline-flex items-center gap-1.5 text-xs text-warning font-medium">
            <span class="size-1.5 rounded-full bg-warning" aria-hidden="true"></span>
            <span>Unsaved changes</span>
          </span>
        </div>
        <p class="text-xs text-base-content/55 m-0 mt-0.5">Changes published to D1 take effect immediately on <code class="font-mono text-base-content/80">/mcp</code>.</p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="btn btn-ghost btn-xs gap-1 cursor-pointer text-base-content/75" @click="emit('reset')">
          <RotateCcw class="size-3.5" aria-hidden="true" />
          <span>Reset</span>
        </button>
        <button id="exportJsonBtn" type="button" class="btn btn-outline btn-xs border-base-300 gap-1 cursor-pointer" @click="emit('exportJson')">
          <Download class="size-3.5" aria-hidden="true" />
          <span>Export JSON</span>
        </button>
        <button type="button" class="btn btn-primary btn-xs gap-1 cursor-pointer" :disabled="isSaving" @click="emit('save')">
          <span v-if="isSaving" class="loading loading-spinner loading-xs" aria-hidden="true"></span>
          <Save v-else class="size-3.5" aria-hidden="true" />
          <span>{{ isSaving ? "Saving..." : "Save" }}</span>
        </button>
      </div>
    </div>

    <div class="px-5 sm:px-7 py-5 space-y-6 flex-1">
      <div
        v-if="inlineBanner"
        id="statusBanner"
        role="alert"
        :class="[
          'rounded-md border border-base-300 border-l-2 bg-base-200 px-3.5 py-2.5 flex items-center gap-2.5 text-xs sm:text-sm',
          inlineBanner.severity === 'error' ? 'border-l-error text-base-content' : inlineBanner.severity === 'success' ? 'border-l-success text-base-content' : 'border-l-primary text-base-content',
        ]">
        <AlertCircle v-if="inlineBanner.severity === 'error'" class="size-4 text-error shrink-0" aria-hidden="true" />
        <CheckCircle2 v-else :class="['size-4 shrink-0', inlineBanner.severity === 'success' ? 'text-success' : 'text-primary']" aria-hidden="true" />
        <span class="flex-1">{{ inlineBanner.message }}</span>
        <button type="button" class="btn btn-ghost btn-xs cursor-pointer text-base-content/65" aria-label="Dismiss message" @click="emit('dismissBanner')">Dismiss</button>
      </div>

      <form id="skillEditorForm" class="space-y-6" @submit.prevent="emit('save')">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="space-y-1.5">
            <label for="slugInput" class="block text-xs font-medium text-base-content/85">
              Skill Slug <span class="text-base-content/50 font-normal">(must match SKILL.md frontmatter name)</span>
            </label>
            <input
              id="slugInput"
              type="text"
              class="input input-sm input-bordered w-full font-mono bg-base-200 border-base-300 focus:border-primary"
              placeholder="azure-devops-pr-reviewer"
              required
              :value="modelValue.slug"
              @input="updateDraft({ slug: ($event.target as HTMLInputElement).value })" />
          </div>

          <div class="space-y-1.5">
            <label for="promptNameInput" class="block text-xs font-medium text-base-content/85"> Optional MCP Prompt Name <span class="text-base-content/50 font-normal">(slash command)</span> </label>
            <input
              id="promptNameInput"
              type="text"
              class="input input-sm input-bordered w-full font-mono bg-base-200 border-base-300 focus:border-primary"
              placeholder="review_pull_request"
              :value="modelValue.promptName"
              @input="updateDraft({ promptName: ($event.target as HTMLInputElement).value })" />
          </div>

          <div class="space-y-1.5">
            <label for="promptTitleInput" class="block text-xs font-medium text-base-content/85">Optional Prompt Title</label>
            <input
              id="promptTitleInput"
              type="text"
              class="input input-sm input-bordered w-full bg-base-200 border-base-300 focus:border-primary"
              placeholder="Review Azure DevOps Pull Request"
              :value="modelValue.promptTitle"
              @input="updateDraft({ promptTitle: ($event.target as HTMLInputElement).value })" />
          </div>

          <div class="space-y-1.5">
            <label for="promptDescriptionInput" class="block text-xs font-medium text-base-content/85">Optional Prompt Description</label>
            <input
              id="promptDescriptionInput"
              type="text"
              class="input input-sm input-bordered w-full bg-base-200 border-base-300 focus:border-primary"
              placeholder="Perform 100% remote peer PR review via MCP tools."
              :value="modelValue.promptDescription"
              @input="updateDraft({ promptDescription: ($event.target as HTMLInputElement).value })" />
          </div>
        </div>

        <label class="flex items-center justify-between gap-4 py-3 border-y border-base-300 cursor-pointer">
          <span class="text-xs sm:text-sm text-base-content/90">
            <span class="font-medium">Enabled on</span> <code class="font-mono text-xs text-base-content bg-base-200 border border-base-300 px-1.5 py-0.5 rounded">/mcp</code>
            <span class="block text-xs text-base-content/55 mt-0.5">
              Exposes this skill via SEP-2640 <code class="font-mono">skills/list</code>, <code class="font-mono">resources/list</code>, and <code class="font-mono">prompts/list</code>
            </span>
          </span>
          <input id="enabledInput" type="checkbox" class="toggle toggle-success" :checked="modelValue.enabled" @change="updateDraft({ enabled: ($event.target as HTMLInputElement).checked })" />
        </label>

        <PromptArgumentsEditor :model-value="modelValue.promptArguments" @update:model-value="updateDraft({ promptArguments: $event })" />

        <SkillFilesEditor :model-value="modelValue.files" @update:model-value="updateDraft({ files: $event })" />

        <div class="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-base-300">
          <span class="text-xs text-base-content/55">
            Press <kbd class="px-1.5 py-0.5 rounded bg-base-200 border border-base-300 font-mono text-[11px] text-base-content/80">Ctrl</kbd> +
            <kbd class="px-1.5 py-0.5 rounded bg-base-200 border border-base-300 font-mono text-[11px] text-base-content/80">S</kbd> to publish changes to D1.
          </span>
          <button id="saveSkillBtn" type="submit" class="btn btn-primary btn-sm gap-2 cursor-pointer" :disabled="isSaving">
            <span v-if="isSaving" class="loading loading-spinner loading-xs" aria-hidden="true"></span>
            <Save v-else class="size-3.5" aria-hidden="true" />
            <span>{{ isSaving ? "Saving to D1..." : "Save Skill to D1" }}</span>
          </button>
        </div>
      </form>
    </div>
  </section>
</template>
