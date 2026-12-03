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
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="text-sm font-bold text-base-content m-0">
          Skill Files (<code class="font-mono text-xs text-secondary">{{ SKILL_ROOT_MARKDOWN_FILENAME }}</code> required)
        </h3>
        <span v-if="skillMarkdownValidation.hasRootFile && skillMarkdownValidation.frontmatterName && skillMarkdownValidation.hasDescription" class="badge badge-xs badge-success badge-soft gap-1">
          <CheckCircle2 class="size-3" aria-hidden="true" />
          <span>Frontmatter: {{ skillMarkdownValidation.frontmatterName }}</span>
        </span>
        <span v-else class="badge badge-xs badge-warning badge-soft gap-1">
          <FileWarning class="size-3" aria-hidden="true" />
          <span>{{ skillMarkdownValidation.hasRootFile ? "Check SKILL.md YAML frontmatter" : "Missing SKILL.md" }}</span>
        </span>
      </div>

      <button id="addFileBtn" type="button" class="btn btn-outline btn-xs gap-1 cursor-pointer" @click="addReferenceFile">
        <FilePlus2 class="size-3.5" aria-hidden="true" />
        <span>Add File</span>
      </button>
    </div>

    <div class="flex flex-wrap items-center gap-1.5 border-b border-base-300 pb-2">
      <button
        v-for="(fileEntry, fileIndex) in modelValue"
        :key="fileIndex"
        type="button"
        :class="['btn btn-xs font-mono gap-1.5 cursor-pointer', fileIndex === selectedFileIndex ? 'btn-secondary text-secondary-content' : 'btn-ghost bg-base-100 border border-base-300']"
        @click="selectedFileIndex = fileIndex">
        <FileCode2 class="size-3" aria-hidden="true" />
        <span>{{ fileEntry.relativePath || "(untitled)" }}</span>
      </button>
    </div>

    <div v-if="activeFileEntry" class="rounded-xl bg-base-100 border border-base-300 p-3.5 space-y-3">
      <div class="flex flex-wrap items-center gap-2">
        <label class="input input-sm input-bordered bg-base-200/60 flex items-center gap-2 flex-1 min-w-52">
          <span class="text-[11px] font-semibold uppercase tracking-wide text-base-content/60">Path</span>
          <input
            type="text"
            class="grow font-mono text-xs"
            placeholder="references/checklist.md"
            :value="activeFileEntry.relativePath"
            aria-label="Relative skill file path"
            @input="updateActiveFile({ relativePath: ($event.target as HTMLInputElement).value })" />
        </label>

        <div class="flex items-center gap-2 text-xs text-base-content/65 font-mono">
          <span>{{ activeFileLineCount }} lines</span>
          <span>•</span>
          <span>{{ activeFileByteSize }} B</span>
        </div>

        <button type="button" class="btn btn-error btn-soft btn-xs gap-1 cursor-pointer" :disabled="modelValue.length <= 1" @click="removeFileAtIndex(selectedFileIndex)">
          <Trash2 class="size-3" aria-hidden="true" />
          <span>Remove</span>
        </button>
      </div>

      <textarea
        :value="activeFileEntry.content"
        :rows="activeFileEntry.relativePath === SKILL_ROOT_MARKDOWN_FILENAME ? 16 : 11"
        class="textarea textarea-bordered w-full font-mono text-xs leading-relaxed bg-base-200/50 focus:textarea-primary"
        placeholder="Write Markdown or reference instructions..."
        aria-label="Skill file content"
        @input="updateActiveFile({ content: ($event.target as HTMLTextAreaElement).value })"></textarea>
    </div>
  </div>
</template>
