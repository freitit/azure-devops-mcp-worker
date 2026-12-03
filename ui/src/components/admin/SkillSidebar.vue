<script setup lang="ts">
import { computed, ref } from "vue";
import { FileCode2, FileUp, FolderPlus, Pencil, Plus, Search, Sparkles, Terminal, Trash2 } from "lucide-vue-next";
import { SKILL_FILTER_TABS, type SkillFilterTab } from "../../constants/ui.constants";
import type { AdminSkillSummary } from "../../types/skills-admin.types";

/**
 * @description Props driving the installed skills sidebar list, filtering, and bundle import actions.
 */
interface SkillSidebarProps {
  /**
   * @description Complete list of skills loaded from D1.
   */
  skills: AdminSkillSummary[];

  /**
   * @description Currently selected skill slug in the editor, or null when creating a new skill.
   */
  activeSlug: string | null;

  /**
   * @description True while initial skill list is fetching.
   */
  isLoading: boolean;

  /**
   * @description Slug currently undergoing an enabled-toggle PATCH request, or null.
   */
  togglingSlug: string | null;
}

const props = defineProps<SkillSidebarProps>();

const emit = defineEmits<{
  /**
   * @description Requests resetting the editor for a brand new skill.
   */
  createNew: [];

  /**
   * @description Requests loading a skill detail into the editor.
   */
  selectSkill: [slug: string];

  /**
   * @description Requests toggling a skill's `enabled` state in D1.
   */
  toggleSkillEnabled: [skill: AdminSkillSummary];

  /**
   * @description Requests opening the delete confirmation modal for a skill.
   */
  requestDeleteSkill: [skill: AdminSkillSummary];

  /**
   * @description Emits a parsed JSON bundle file selected by the administrator.
   */
  importJsonBundle: [file: File];

  /**
   * @description Emits one or more markdown/text files selected by the administrator.
   */
  uploadMarkdownFiles: [files: File[]];
}>();

const searchQuery = ref<string>("");
const activeFilterTab = ref<SkillFilterTab>(SKILL_FILTER_TABS.ALL);
const bundleFileInputReference = ref<HTMLInputElement | null>(null);
const markdownFilesInputReference = ref<HTMLInputElement | null>(null);

const filteredSkills = computed<AdminSkillSummary[]>(() => {
  const normalizedQuery = searchQuery.value.trim().toLowerCase();
  return props.skills.filter((skillItem) => {
    if (activeFilterTab.value === SKILL_FILTER_TABS.ENABLED && !skillItem.enabled) {
      return false;
    }
    if (activeFilterTab.value === SKILL_FILTER_TABS.DISABLED && skillItem.enabled) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    const searchableFields = [skillItem.slug, skillItem.name, skillItem.description, skillItem.promptName ?? ""].join(" ").toLowerCase();
    return searchableFields.includes(normalizedQuery);
  });
});

/**
 * @description Opens the hidden file picker for JSON skill bundle import.
 */
function triggerBundleFilePicker(): void {
  bundleFileInputReference.value?.click();
}

/**
 * @description Opens the hidden multi-file picker for uploading `.md` / `.txt` / `.json` files.
 */
function triggerMarkdownFilesPicker(): void {
  markdownFilesInputReference.value?.click();
}

/**
 * @description Handles JSON bundle file selection and resets the input so the same file can be re-selected later.
 * @param changeEvent Native input change event.
 */
function handleBundleFileSelected(changeEvent: Event): void {
  const inputElement = changeEvent.target as HTMLInputElement;
  const selectedFile = inputElement.files?.[0];
  if (selectedFile) {
    emit("importJsonBundle", selectedFile);
  }
  inputElement.value = "";
}

/**
 * @description Handles markdown/text file selection and resets the input value.
 * @param changeEvent Native input change event.
 */
function handleMarkdownFilesSelected(changeEvent: Event): void {
  const inputElement = changeEvent.target as HTMLInputElement;
  const selectedFiles = Array.from(inputElement.files ?? []);
  if (selectedFiles.length > 0) {
    emit("uploadMarkdownFiles", selectedFiles);
  }
  inputElement.value = "";
}
</script>

<template>
  <aside class="card bg-base-200 border border-base-300 shadow-lg h-fit">
    <div class="card-body p-4 sm:p-5 gap-4">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <h2 class="text-sm font-bold uppercase tracking-wide text-base-content/90 m-0">Installed Skills</h2>
          <span class="badge badge-sm badge-ghost font-mono">{{ skills.length }}</span>
        </div>
        <button id="newSkillBtn" type="button" class="btn btn-primary btn-xs gap-1 cursor-pointer" @click="emit('createNew')">
          <Plus class="size-3.5" aria-hidden="true" />
          <span>New Skill</span>
        </button>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <button id="importBundleBtn" type="button" class="btn btn-outline btn-xs gap-1.5 cursor-pointer" @click="triggerBundleFilePicker">
          <FileUp class="size-3.5" aria-hidden="true" />
          <span>Import JSON</span>
        </button>
        <button id="uploadFilesBtn" type="button" class="btn btn-outline btn-xs gap-1.5 cursor-pointer" @click="triggerMarkdownFilesPicker">
          <FolderPlus class="size-3.5" aria-hidden="true" />
          <span>Upload .md</span>
        </button>
        <input id="bundleFileInput" ref="bundleFileInputReference" type="file" accept=".json" hidden @change="handleBundleFileSelected" />
        <input id="markdownFilesInput" ref="markdownFilesInputReference" type="file" multiple accept=".md,.txt,.json" hidden @change="handleMarkdownFilesSelected" />
      </div>

      <label class="input input-sm input-bordered bg-base-100 flex items-center gap-2 w-full">
        <Search class="size-3.5 text-base-content/50 shrink-0" aria-hidden="true" />
        <input v-model="searchQuery" type="search" class="grow text-xs" placeholder="Filter by slug, name, or prompt..." aria-label="Filter installed skills" />
      </label>

      <div role="tablist" class="tabs tabs-box tabs-xs bg-base-100 p-1">
        <button type="button" role="tab" :class="['tab flex-1 cursor-pointer', activeFilterTab === SKILL_FILTER_TABS.ALL ? 'tab-active' : '']" @click="activeFilterTab = SKILL_FILTER_TABS.ALL">
          All ({{ skills.length }})
        </button>
        <button type="button" role="tab" :class="['tab flex-1 cursor-pointer', activeFilterTab === SKILL_FILTER_TABS.ENABLED ? 'tab-active' : '']" @click="activeFilterTab = SKILL_FILTER_TABS.ENABLED">
          Enabled
        </button>
        <button
          type="button"
          role="tab"
          :class="['tab flex-1 cursor-pointer', activeFilterTab === SKILL_FILTER_TABS.DISABLED ? 'tab-active' : '']"
          @click="activeFilterTab = SKILL_FILTER_TABS.DISABLED">
          Disabled
        </button>
      </div>

      <div v-if="isLoading" class="space-y-3" aria-busy="true">
        <div v-for="placeholderIndex in 3" :key="placeholderIndex" class="skeleton h-24 w-full rounded-xl"></div>
      </div>

      <div v-else-if="filteredSkills.length === 0" class="rounded-xl bg-base-100/70 border border-dashed border-base-300 p-6 text-center space-y-2">
        <Sparkles class="size-7 mx-auto text-secondary/70" aria-hidden="true" />
        <p class="text-xs font-semibold text-base-content/80 m-0">
          {{ skills.length === 0 ? "No dynamic skills stored in D1 yet" : "No skills match your filter" }}
        </p>
        <p class="text-xs text-base-content/60 m-0">
          {{ skills.length === 0 ? "Click 'New Skill' or 'Import JSON' to publish your first skill." : "Try clearing your search query or switching tabs." }}
        </p>
      </div>

      <div v-else id="skillsList" class="space-y-2.5 max-h-[65vh] overflow-y-auto pr-0.5">
        <article
          v-for="skillItem in filteredSkills"
          :key="skillItem.slug"
          :class="[
            'rounded-xl bg-base-100 border p-3.5 transition-all space-y-2.5',
            skillItem.slug === activeSlug ? 'border-secondary ring-1 ring-secondary/40' : 'border-base-300 hover:border-base-content/30',
          ]">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <h3 class="text-sm font-semibold text-base-content truncate m-0">{{ skillItem.name }}</h3>
              <div class="text-[11px] font-mono text-secondary truncate mt-0.5">skill://{{ skillItem.slug }}/SKILL.md</div>
            </div>
            <label class="flex items-center gap-1.5 cursor-pointer shrink-0" :title="skillItem.enabled ? 'Disable skill on /mcp' : 'Enable skill on /mcp'">
              <input
                type="checkbox"
                class="toggle toggle-success toggle-xs"
                :checked="skillItem.enabled"
                :disabled="togglingSlug === skillItem.slug"
                :aria-label="`Toggle ${skillItem.slug} enabled state`"
                @change="emit('toggleSkillEnabled', skillItem)" />
            </label>
          </div>

          <p class="text-xs text-base-content/75 line-clamp-2 m-0 leading-relaxed">{{ skillItem.description }}</p>

          <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span :class="['badge badge-xs font-medium', skillItem.enabled ? 'badge-success badge-soft' : 'badge-ghost']">
              {{ skillItem.enabled ? "Enabled" : "Disabled" }}
            </span>
            <span class="badge badge-xs badge-ghost gap-1 font-mono">
              <FileCode2 class="size-3" aria-hidden="true" />
              {{ skillItem.files.length }} file{{ skillItem.files.length === 1 ? "" : "s" }}
            </span>
            <span v-if="skillItem.promptName" class="badge badge-xs badge-info badge-soft gap-1 font-mono">
              <Terminal class="size-3" aria-hidden="true" />
              /{{ skillItem.promptName }}
            </span>
          </div>

          <div class="flex items-center gap-2 pt-1">
            <button type="button" class="btn btn-xs btn-soft flex-1 gap-1 cursor-pointer" @click="emit('selectSkill', skillItem.slug)">
              <Pencil class="size-3" aria-hidden="true" />
              <span>Edit</span>
            </button>
            <button type="button" class="btn btn-xs btn-error btn-soft gap-1 cursor-pointer" :aria-label="`Delete ${skillItem.slug}`" @click="emit('requestDeleteSkill', skillItem)">
              <Trash2 class="size-3" aria-hidden="true" />
              <span>Delete</span>
            </button>
          </div>
        </article>
      </div>
    </div>
  </aside>
</template>
