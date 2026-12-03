<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";
import { AlertCircle, CheckCircle2, Download, RotateCcw, Save, Sparkles } from "lucide-vue-next";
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
  <section class="card bg-base-200 border border-base-300 shadow-lg">
    <div class="card-body p-5 sm:p-6 gap-5">
      <div class="flex flex-wrap items-center justify-between gap-3 border-b border-base-300 pb-4">
        <div class="flex flex-wrap items-center gap-2.5">
          <div class="p-2 rounded-lg bg-primary/15 text-secondary">
            <Sparkles class="size-4" aria-hidden="true" />
          </div>
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <h2 id="editorHeading" class="text-base sm:text-lg font-bold text-base-content m-0">
                {{ activeSlug ? `Edit Skill: ${activeSlug}` : "Create New Skill" }}
              </h2>
              <span :class="['badge badge-xs font-semibold', activeSlug ? 'badge-info badge-soft' : 'badge-primary badge-soft']">
                {{ activeSlug ? "Editing" : "New Draft" }}
              </span>
              <span v-if="isDirty" class="badge badge-xs badge-warning badge-soft">Unsaved changes</span>
            </div>
            <p class="text-xs text-base-content/65 m-0 mt-0.5">Changes published to D1 take effect immediately on <code class="font-mono">/mcp</code>.</p>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button type="button" class="btn btn-ghost btn-xs gap-1 cursor-pointer" @click="emit('reset')">
            <RotateCcw class="size-3.5" aria-hidden="true" />
            <span>Reset</span>
          </button>
          <button id="exportJsonBtn" type="button" class="btn btn-outline btn-xs gap-1 cursor-pointer" @click="emit('exportJson')">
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

      <div
        v-if="inlineBanner"
        id="statusBanner"
        role="alert"
        :class="[
          'alert text-xs sm:text-sm py-2.5 px-3.5',
          inlineBanner.severity === 'error' ? 'alert-error alert-soft' : inlineBanner.severity === 'success' ? 'alert-success alert-soft' : 'alert-info alert-soft',
        ]">
        <AlertCircle v-if="inlineBanner.severity === 'error'" class="size-4 shrink-0" aria-hidden="true" />
        <CheckCircle2 v-else class="size-4 shrink-0" aria-hidden="true" />
        <span class="flex-1">{{ inlineBanner.message }}</span>
        <button type="button" class="btn btn-ghost btn-xs cursor-pointer" aria-label="Dismiss message" @click="emit('dismissBanner')">Dismiss</button>
      </div>

      <form id="skillEditorForm" class="space-y-5" @submit.prevent="emit('save')">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="space-y-1.5">
            <label for="slugInput" class="block text-xs font-semibold text-base-content/85">
              Skill Slug <span class="text-base-content/55 font-normal">(must match SKILL.md frontmatter name)</span>
            </label>
            <input
              id="slugInput"
              type="text"
              class="input input-sm input-bordered w-full font-mono bg-base-100 focus:input-primary"
              placeholder="azure-devops-pr-reviewer"
              required
              :value="modelValue.slug"
              @input="updateDraft({ slug: ($event.target as HTMLInputElement).value })" />
          </div>

          <div class="space-y-1.5">
            <label for="promptNameInput" class="block text-xs font-semibold text-base-content/85">
              Optional MCP Prompt Name <span class="text-base-content/55 font-normal">(slash command)</span>
            </label>
            <input
              id="promptNameInput"
              type="text"
              class="input input-sm input-bordered w-full font-mono bg-base-100 focus:input-primary"
              placeholder="review_pull_request"
              :value="modelValue.promptName"
              @input="updateDraft({ promptName: ($event.target as HTMLInputElement).value })" />
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="space-y-1.5">
            <label for="promptTitleInput" class="block text-xs font-semibold text-base-content/85">Optional Prompt Title</label>
            <input
              id="promptTitleInput"
              type="text"
              class="input input-sm input-bordered w-full bg-base-100 focus:input-primary"
              placeholder="Review Azure DevOps Pull Request"
              :value="modelValue.promptTitle"
              @input="updateDraft({ promptTitle: ($event.target as HTMLInputElement).value })" />
          </div>

          <div class="space-y-1.5">
            <label for="promptDescriptionInput" class="block text-xs font-semibold text-base-content/85">Optional Prompt Description</label>
            <input
              id="promptDescriptionInput"
              type="text"
              class="input input-sm input-bordered w-full bg-base-100 focus:input-primary"
              placeholder="Perform 100% remote peer PR review via MCP tools."
              :value="modelValue.promptDescription"
              @input="updateDraft({ promptDescription: ($event.target as HTMLInputElement).value })" />
          </div>
        </div>

        <div class="rounded-xl bg-base-100/60 border border-base-300 p-4 space-y-4">
          <PromptArgumentsEditor :model-value="modelValue.promptArguments" @update:model-value="updateDraft({ promptArguments: $event })" />

          <div class="divider my-0"></div>

          <label class="flex items-center justify-between gap-3 cursor-pointer">
            <span class="text-xs sm:text-sm text-base-content/85">
              Enabled on <code class="font-mono text-xs text-secondary">/mcp</code>
              <span class="block text-xs text-base-content/60">
                Exposes this skill via SEP-2640 <code class="font-mono">skills/list</code>, <code class="font-mono">resources/list</code>, and <code class="font-mono">prompts/list</code>
              </span>
            </span>
            <input id="enabledInput" type="checkbox" class="toggle toggle-success" :checked="modelValue.enabled" @change="updateDraft({ enabled: ($event.target as HTMLInputElement).checked })" />
          </label>
        </div>

        <SkillFilesEditor :model-value="modelValue.files" @update:model-value="updateDraft({ files: $event })" />

        <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-base-100/80 border border-base-300 px-4 py-3">
          <span class="text-xs text-base-content/75"> Tip: Press <kbd class="kbd kbd-xs">Ctrl</kbd> + <kbd class="kbd kbd-xs">S</kbd> to publish changes to D1. </span>
          <button id="saveSkillBtn" type="submit" class="btn btn-primary btn-sm gap-2 cursor-pointer" :disabled="isSaving">
            <span v-if="isSaving" class="loading loading-spinner loading-xs" aria-hidden="true"></span>
            <Save v-else class="size-4" aria-hidden="true" />
            <span>{{ isSaving ? "Saving to D1..." : "Save Skill to D1" }}</span>
          </button>
        </div>
      </form>
    </div>
  </section>
</template>
