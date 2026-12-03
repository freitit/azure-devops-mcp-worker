<script setup lang="ts">
import { computed, ref } from "vue";
import { FileCode2, FileUp, FolderPlus, Plus, Search, Trash2 } from "lucide-vue-next";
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
  <aside class="bg-base-200/50 border-b lg:border-b-0 lg:border-r border-base-300 flex flex-col lg:min-h-[calc(100vh-3.25rem)]">
    <div class="p-4 space-y-3 border-b border-base-300">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <h2 class="text-xs font-semibold uppercase tracking-wider text-base-content/60 m-0">Installed Skills</h2>
          <span class="font-mono tabular-nums text-xs text-base-content/55">{{ skills.length }}</span>
        </div>
        <button id="newSkillBtn" type="button" class="btn btn-primary btn-xs gap-1 cursor-pointer" @click="emit('createNew')">
          <Plus class="size-3.5" aria-hidden="true" />
          <span>New Skill</span>
        </button>
      </div>

      <label for="skillsFilterInput" class="input input-xs h-8 input-bordered bg-base-100 flex items-center gap-2 w-full">
        <Search class="size-3.5 text-base-content/45 shrink-0" aria-hidden="true" />
        <input
          id="skillsFilterInput"
          name="skillsFilter"
          v-model="searchQuery"
          type="search"
          class="grow text-xs"
          placeholder="Filter by slug, name, or prompt..."
          aria-label="Filter installed skills" />
      </label>

      <div role="tablist" class="grid grid-cols-3 border-b border-base-300 -mx-4 px-4 -mb-4">
        <button
          type="button"
          role="tab"
          :class="[
            'py-2 text-xs text-center border-b-2 transition-colors cursor-pointer tabular-nums',
            activeFilterTab === SKILL_FILTER_TABS.ALL ? 'border-primary text-base-content font-medium' : 'border-transparent text-base-content/55 hover:text-base-content/85',
          ]"
          @click="activeFilterTab = SKILL_FILTER_TABS.ALL">
          All ({{ skills.length }})
        </button>
        <button
          type="button"
          role="tab"
          :class="[
            'py-2 text-xs text-center border-b-2 transition-colors cursor-pointer',
            activeFilterTab === SKILL_FILTER_TABS.ENABLED ? 'border-primary text-base-content font-medium' : 'border-transparent text-base-content/55 hover:text-base-content/85',
          ]"
          @click="activeFilterTab = SKILL_FILTER_TABS.ENABLED">
          Enabled
        </button>
        <button
          type="button"
          role="tab"
          :class="[
            'py-2 text-xs text-center border-b-2 transition-colors cursor-pointer',
            activeFilterTab === SKILL_FILTER_TABS.DISABLED ? 'border-primary text-base-content font-medium' : 'border-transparent text-base-content/55 hover:text-base-content/85',
          ]"
          @click="activeFilterTab = SKILL_FILTER_TABS.DISABLED">
          Disabled
        </button>
      </div>
    </div>

    <div v-if="isLoading" class="p-4 space-y-2.5 flex-1" aria-busy="true">
      <div v-for="placeholderIndex in 3" :key="placeholderIndex" class="skeleton h-20 w-full rounded-md"></div>
    </div>

    <div v-else-if="filteredSkills.length === 0" class="p-6 text-center space-y-2 flex-1 flex flex-col items-center justify-center">
      <FileCode2 class="size-6 text-base-content/35" aria-hidden="true" />
      <p class="text-xs font-medium text-base-content/80 m-0">
        {{ skills.length === 0 ? "No dynamic skills stored in D1 yet" : "No skills match your filter" }}
      </p>
      <p class="text-xs text-base-content/55 m-0 max-w-60">
        {{ skills.length === 0 ? "Click 'New Skill' or 'Import JSON' to publish your first skill." : "Try clearing your search query or switching tabs." }}
      </p>
    </div>

    <div v-else id="skillsList" class="flex-1 divide-y divide-base-300 lg:overflow-y-auto lg:max-h-[calc(100vh-14.5rem)]">
      <article
        v-for="skillItem in filteredSkills"
        :key="skillItem.slug"
        :class="['relative border-l-2 transition-colors', skillItem.slug === activeSlug ? 'border-l-primary bg-base-200' : 'border-l-transparent hover-row']">
        <div class="px-4 py-3 space-y-1.5">
          <div class="flex items-start justify-between gap-2">
            <button
              type="button"
              class="min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-none group"
              :aria-current="skillItem.slug === activeSlug ? 'true' : undefined"
              @click="emit('selectSkill', skillItem.slug)">
              <div class="flex items-center gap-2 min-w-0">
                <span :class="['size-1.5 rounded-full shrink-0', skillItem.enabled ? 'bg-success' : 'bg-base-content/30']" aria-hidden="true"></span>
                <h3 class="text-[13px] font-semibold text-base-content truncate m-0 group-hover:text-primary transition-colors">{{ skillItem.name }}</h3>
              </div>
              <div class="text-[11px] font-mono text-base-content/55 truncate mt-0.5 pl-3.5">skill://{{ skillItem.slug }}/SKILL.md</div>
            </button>

            <div class="flex items-center gap-1 shrink-0 pt-0.5">
              <label class="flex items-center cursor-pointer" :title="skillItem.enabled ? 'Disable skill on /mcp' : 'Enable skill on /mcp'" @click.stop>
                <input
                  :id="`toggleSkill-${skillItem.slug}`"
                  :name="`toggleSkill-${skillItem.slug}`"
                  type="checkbox"
                  class="toggle toggle-success toggle-xs"
                  :checked="skillItem.enabled"
                  :disabled="togglingSlug === skillItem.slug"
                  :aria-label="`Toggle ${skillItem.slug} enabled state`"
                  @change="emit('toggleSkillEnabled', skillItem)" />
              </label>
              <button
                type="button"
                class="btn btn-ghost btn-xs btn-square size-6 min-h-0 text-base-content/45 hover:text-error cursor-pointer"
                :aria-label="`Delete ${skillItem.slug}`"
                title="Delete skill"
                @click.stop="emit('requestDeleteSkill', skillItem)">
                <Trash2 class="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <button type="button" class="w-full text-left cursor-pointer pl-3.5 block focus-visible:outline-none" @click="emit('selectSkill', skillItem.slug)">
            <p class="text-xs text-base-content/65 line-clamp-2 m-0 leading-snug">{{ skillItem.description }}</p>
            <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1.5 text-[11px] font-mono tabular-nums text-base-content/50">
              <span>{{ skillItem.files.length }} file{{ skillItem.files.length === 1 ? "" : "s" }}</span>
              <span v-if="skillItem.promptName" aria-hidden="true">·</span>
              <span v-if="skillItem.promptName" class="text-base-content/70">/{{ skillItem.promptName }}</span>
            </div>
          </button>
        </div>
      </article>
    </div>

    <div class="p-3 border-t border-base-300 bg-base-200/40 grid grid-cols-2 gap-2">
      <button id="importBundleBtn" type="button" class="btn btn-outline btn-xs border-base-300 gap-1.5 cursor-pointer" @click="triggerBundleFilePicker">
        <FileUp class="size-3.5" aria-hidden="true" />
        <span>Import JSON</span>
      </button>
      <button id="uploadFilesBtn" type="button" class="btn btn-outline btn-xs border-base-300 gap-1.5 cursor-pointer" @click="triggerMarkdownFilesPicker">
        <FolderPlus class="size-3.5" aria-hidden="true" />
        <span>Upload .md</span>
      </button>
      <input id="bundleFileInput" ref="bundleFileInputReference" type="file" accept=".json" hidden @change="handleBundleFileSelected" />
      <input id="markdownFilesInput" ref="markdownFilesInputReference" type="file" multiple accept=".md,.txt,.json" hidden @change="handleMarkdownFilesSelected" />
    </div>
  </aside>
</template>
