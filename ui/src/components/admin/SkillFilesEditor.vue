<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { CheckCircle2, FileCode2, FilePlus2, FileWarning, Trash2 } from "lucide-vue-next";
import { DEFAULT_REFERENCE_FILE_PATH, SKILL_ROOT_MARKDOWN_FILENAME } from "../../constants/ui.constants";
import type { AdminSkillFileInput } from "../../types/skills-admin.types";

/**
 * @description Props for the multi-file tabbed skill bundle editor.
 */
interface SkillFilesEditorProps {
  /**
   * @description Editable array of skill files bound via `v-model`.
   */
  modelValue: AdminSkillFileInput[];
}

const props = defineProps<SkillFilesEditorProps>();

const emit = defineEmits<{
  /**
   * @description Emits updated skill file entries whenever paths, contents, or file tabs change.
   */
  "update:modelValue": [value: AdminSkillFileInput[]];
}>();

const selectedFileIndex = ref<number>(0);

watch(
  () => props.modelValue.length,
  (nextLength) => {
    if (nextLength === 0) {
      selectedFileIndex.value = 0;
      return;
    }
    if (selectedFileIndex.value >= nextLength) {
      selectedFileIndex.value = nextLength - 1;
    }
  },
);

const activeFileEntry = computed<AdminSkillFileInput | undefined>(() => props.modelValue[selectedFileIndex.value]);

const activeFileByteSize = computed<number>(() => {
  if (!activeFileEntry.value) {
    return 0;
  }
  return new TextEncoder().encode(activeFileEntry.value.content).byteLength;
});

const activeFileLineCount = computed<number>(() => {
  if (!activeFileEntry.value || activeFileEntry.value.content.length === 0) {
    return 0;
  }
  return activeFileEntry.value.content.split(/\r?\n/).length;
});

const skillMarkdownValidation = computed<{ hasRootFile: boolean; frontmatterName: string | null; hasDescription: boolean }>(() => {
  const rootFile = props.modelValue.find((fileEntry) => fileEntry.relativePath.trim() === SKILL_ROOT_MARKDOWN_FILENAME);
  if (!rootFile) {
    return { hasRootFile: false, frontmatterName: null, hasDescription: false };
  }

  const frontmatterMatch = rootFile.content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!frontmatterMatch) {
    return { hasRootFile: true, frontmatterName: null, hasDescription: false };
  }

  const yamlBlock = frontmatterMatch[1];
  const nameMatch = yamlBlock.match(/^name:\s*(.+)$/m);
  const descriptionMatch = yamlBlock.match(/^description:\s*(.+)$/m);
  return {
    hasRootFile: true,
    frontmatterName: nameMatch ? nameMatch[1].trim().replace(/^['"]|['"]$/g, "") : null,
    hasDescription: Boolean(descriptionMatch && descriptionMatch[1].trim().length > 0),
  };
});

/**
 * @description Appends a new reference markdown file and selects its tab immediately.
 */
function addReferenceFile(): void {
  const existingPaths = new Set(props.modelValue.map((fileEntry) => fileEntry.relativePath));
  let candidatePath = DEFAULT_REFERENCE_FILE_PATH;
  let suffixCounter = 2;
  while (existingPaths.has(candidatePath)) {
    candidatePath = `references/notes-${suffixCounter}.md`;
    suffixCounter += 1;
  }

  const nextFiles = [...props.modelValue, { relativePath: candidatePath, content: "" }];
  emit("update:modelValue", nextFiles);
  selectedFileIndex.value = nextFiles.length - 1;
}

/**
 * @description Removes a file entry at the given index when more than one file remains.
 * @param targetIndex Index of the file tab to delete.
 */
function removeFileAtIndex(targetIndex: number): void {
  if (props.modelValue.length <= 1) {
    return;
  }
  const nextFiles = props.modelValue.filter((_, index) => index !== targetIndex);
  emit("update:modelValue", nextFiles);
  if (selectedFileIndex.value >= nextFiles.length) {
    selectedFileIndex.value = nextFiles.length - 1;
  }
}

/**
 * @description Updates either `relativePath` or `content` on the currently active file tab.
 * @param patch Partial file fields to merge into the active entry.
 */
function updateActiveFile(patch: Partial<AdminSkillFileInput>): void {
  const nextFiles = props.modelValue.map((fileEntry, index) => (index === selectedFileIndex.value ? { ...fileEntry, ...patch } : fileEntry));
  emit("update:modelValue", nextFiles);
}
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2.5">
        <h3 class="text-xs font-semibold text-base-content/90 m-0">
          Skill Files (<code class="font-mono text-xs text-base-content">{{ SKILL_ROOT_MARKDOWN_FILENAME }}</code> required)
        </h3>
        <span
          v-if="skillMarkdownValidation.hasRootFile && skillMarkdownValidation.frontmatterName && skillMarkdownValidation.hasDescription"
          class="inline-flex items-center gap-1 text-xs font-mono text-success">
          <CheckCircle2 class="size-3.5 shrink-0" aria-hidden="true" />
          <span>Frontmatter: {{ skillMarkdownValidation.frontmatterName }}</span>
        </span>
        <span v-else class="inline-flex items-center gap-1 text-xs text-warning">
          <FileWarning class="size-3.5 shrink-0" aria-hidden="true" />
          <span>{{ skillMarkdownValidation.hasRootFile ? "Check SKILL.md YAML frontmatter" : "Missing SKILL.md" }}</span>
        </span>
      </div>

      <button id="addFileBtn" type="button" class="btn btn-outline btn-xs border-base-300 gap-1 cursor-pointer" @click="addReferenceFile">
        <FilePlus2 class="size-3.5" aria-hidden="true" />
        <span>Add File</span>
      </button>
    </div>

    <div class="rounded-md border border-base-300 bg-base-200 overflow-hidden">
      <div class="flex items-center overflow-x-auto border-b border-base-300 bg-base-100/70" role="tablist" aria-label="Skill bundle files">
        <button
          v-for="(fileEntry, fileIndex) in modelValue"
          :key="fileIndex"
          type="button"
          role="tab"
          :aria-selected="fileIndex === selectedFileIndex"
          :class="[
            'px-3.5 py-2 text-xs font-mono border-r border-base-300 whitespace-nowrap flex items-center gap-1.5 cursor-pointer transition-colors shrink-0',
            fileIndex === selectedFileIndex
              ? 'bg-base-200 text-base-content font-medium shadow-[inset_0_2px_0_0_var(--color-primary)]'
              : 'text-base-content/55 hover:text-base-content hover:bg-base-200/40',
          ]"
          @click="selectedFileIndex = fileIndex">
          <FileCode2 class="size-3 shrink-0" aria-hidden="true" />
          <span>{{ fileEntry.relativePath || "(untitled)" }}</span>
        </button>
      </div>

      <div v-if="activeFileEntry">
        <div class="px-3.5 py-2 border-b border-base-300 bg-base-200 flex flex-wrap items-center gap-2.5">
          <label for="activeFilePathInput" class="input input-xs h-7 input-bordered bg-base-100 border-base-300 flex items-center gap-2 flex-1 min-w-52">
            <span class="text-[11px] font-medium text-base-content/55">Path</span>
            <input
              id="activeFilePathInput"
              name="activeFilePath"
              type="text"
              class="grow font-mono text-xs"
              placeholder="references/checklist.md"
              :value="activeFileEntry.relativePath"
              aria-label="Relative skill file path"
              @input="updateActiveFile({ relativePath: ($event.target as HTMLInputElement).value })" />
          </label>

          <div class="flex items-center gap-2 text-xs text-base-content/55 font-mono tabular-nums">
            <span>{{ activeFileLineCount }} lines</span>
            <span aria-hidden="true">·</span>
            <span>{{ activeFileByteSize }} B</span>
          </div>

          <button type="button" class="btn btn-ghost btn-xs text-error/80 hover:text-error gap-1 cursor-pointer" :disabled="modelValue.length <= 1" @click="removeFileAtIndex(selectedFileIndex)">
            <Trash2 class="size-3" aria-hidden="true" />
            <span>Remove</span>
          </button>
        </div>

        <textarea
          id="activeFileContentInput"
          name="activeFileContent"
          :value="activeFileEntry.content"
          :rows="activeFileEntry.relativePath === SKILL_ROOT_MARKDOWN_FILENAME ? 18 : 12"
          spellcheck="false"
          class="w-full block p-4 font-mono text-[13px] leading-[1.65] bg-base-100/70 text-base-content border-0 focus:outline-none focus:bg-base-100 resize-y"
          placeholder="Write Markdown or reference instructions..."
          aria-label="Skill file content"
          @input="updateActiveFile({ content: ($event.target as HTMLTextAreaElement).value })"></textarea>
      </div>
    </div>
  </div>
</template>
