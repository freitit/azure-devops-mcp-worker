<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Code2, ListPlus, Plus, Trash2 } from "lucide-vue-next";
import { PROMPT_ARGUMENT_EDITOR_MODES, type PromptArgumentEditorMode } from "../../constants/ui.constants";
import type { AdminSkillPromptArgument } from "../../types/skills-admin.types";

/**
 * @description Props for the dual-mode (Visual List + Raw JSON) MCP prompt arguments editor.
 */
interface PromptArgumentsEditorProps {
  /**
   * @description Structured array of MCP prompt arguments bound via `v-model`.
   */
  modelValue: AdminSkillPromptArgument[];
}

const props = defineProps<PromptArgumentsEditorProps>();

const emit = defineEmits<{
  /**
   * @description Emits updated prompt arguments array whenever visual rows or valid JSON edits change.
   */
  "update:modelValue": [value: AdminSkillPromptArgument[]];
}>();

const editorMode = ref<PromptArgumentEditorMode>(PROMPT_ARGUMENT_EDITOR_MODES.VISUAL);
const rawJsonText = ref<string>(JSON.stringify(props.modelValue, null, 2));
const jsonParseError = ref<string | null>(null);

const argumentCountLabel = computed<string>(() => {
  const count = props.modelValue.length;
  return `${count} arg${count === 1 ? "" : "s"}`;
});

watch(
  () => props.modelValue,
  (updatedArguments) => {
    if (editorMode.value === PROMPT_ARGUMENT_EDITOR_MODES.VISUAL) {
      rawJsonText.value = JSON.stringify(updatedArguments, null, 2);
      jsonParseError.value = null;
    }
  },
  { deep: true },
);

/**
 * @description Switches between Visual List mode and Raw JSON mode, preserving valid data across views.
 * @param nextMode Target editor mode.
 */
function switchEditorMode(nextMode: PromptArgumentEditorMode): void {
  if (nextMode === PROMPT_ARGUMENT_EDITOR_MODES.JSON) {
    rawJsonText.value = JSON.stringify(props.modelValue, null, 2);
    jsonParseError.value = null;
  } else if (jsonParseError.value !== null) {
    return;
  }
  editorMode.value = nextMode;
}

/**
 * @description Appends a blank prompt argument row to the visual list.
 */
function addArgumentRow(): void {
  const nextArguments: AdminSkillPromptArgument[] = [...props.modelValue, { name: "", description: "", required: false }];
  emit("update:modelValue", nextArguments);
}

/**
 * @description Removes a prompt argument row at the specified index.
 * @param targetIndex Zero-based index of the argument to delete.
 */
function removeArgumentRow(targetIndex: number): void {
  const nextArguments = props.modelValue.filter((_, index) => index !== targetIndex);
  emit("update:modelValue", nextArguments);
}

/**
 * @description Updates a single field of a visual prompt argument row immutably.
 * @param targetIndex Zero-based index of the argument row.
 * @param patch Partial argument fields to merge.
 */
function updateArgumentField(targetIndex: number, patch: Partial<AdminSkillPromptArgument>): void {
  const nextArguments = props.modelValue.map((argumentItem, index) => (index === targetIndex ? { ...argumentItem, ...patch } : argumentItem));
  emit("update:modelValue", nextArguments);
}

/**
 * @description Parses raw JSON textarea edits and validates that every entry is an object with a string `name`.
 * @param inputEvent Native textarea input event.
 */
function handleRawJsonInput(inputEvent: Event): void {
  const nextText = (inputEvent.target as HTMLTextAreaElement).value;
  rawJsonText.value = nextText;

  try {
    const parsedValue = JSON.parse(nextText.trim() || "[]") as unknown;
    if (!Array.isArray(parsedValue)) {
      jsonParseError.value = "Prompt Arguments JSON must be an array.";
      return;
    }

    const normalizedArguments: AdminSkillPromptArgument[] = [];
    for (const rawEntry of parsedValue) {
      if (typeof rawEntry !== "object" || rawEntry === null || Array.isArray(rawEntry)) {
        jsonParseError.value = "Each argument entry must be a JSON object.";
        return;
      }
      const entryRecord = rawEntry as Record<string, unknown>;
      if (typeof entryRecord.name !== "string") {
        jsonParseError.value = "Each argument object must include a string 'name' property.";
        return;
      }
      normalizedArguments.push({
        name: entryRecord.name,
        ...(typeof entryRecord.description === "string" ? { description: entryRecord.description } : {}),
        required: Boolean(entryRecord.required),
      });
    }

    jsonParseError.value = null;
    emit("update:modelValue", normalizedArguments);
  } catch (error: unknown) {
    jsonParseError.value = error instanceof Error ? error.message : "Invalid JSON syntax.";
  }
}
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <span class="text-xs font-semibold text-base-content/90">Prompt Arguments</span>
        <span class="font-mono tabular-nums text-xs text-base-content/55">{{ argumentCountLabel }}</span>
      </div>

      <div role="tablist" class="inline-flex rounded-md border border-base-300 bg-base-200 p-0.5">
        <button
          type="button"
          role="tab"
          :class="[
            'inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs transition-colors cursor-pointer',
            editorMode === PROMPT_ARGUMENT_EDITOR_MODES.VISUAL ? 'bg-base-100 text-base-content font-medium shadow-xs' : 'text-base-content/60 hover:text-base-content',
          ]"
          :disabled="jsonParseError !== null"
          @click="switchEditorMode(PROMPT_ARGUMENT_EDITOR_MODES.VISUAL)">
          <ListPlus class="size-3" aria-hidden="true" />
          <span>Visual</span>
        </button>
        <button
          type="button"
          role="tab"
          :class="[
            'inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs transition-colors cursor-pointer',
            editorMode === PROMPT_ARGUMENT_EDITOR_MODES.JSON ? 'bg-base-100 text-base-content font-medium shadow-xs' : 'text-base-content/60 hover:text-base-content',
          ]"
          @click="switchEditorMode(PROMPT_ARGUMENT_EDITOR_MODES.JSON)">
          <Code2 class="size-3" aria-hidden="true" />
          <span>JSON</span>
        </button>
      </div>
    </div>

    <div v-if="editorMode === PROMPT_ARGUMENT_EDITOR_MODES.VISUAL" class="space-y-2.5">
      <div v-if="modelValue.length > 0" class="rounded-md border border-base-300 bg-base-200/40 divide-y divide-base-300 overflow-hidden">
        <div class="hidden sm:grid sm:grid-cols-12 gap-2 px-3 py-1.5 bg-base-200 text-[11px] font-medium text-base-content/55">
          <span class="sm:col-span-4">Name</span>
          <span class="sm:col-span-5">Description</span>
          <span class="sm:col-span-2">Required</span>
          <span class="sm:col-span-1 text-right"></span>
        </div>

        <div v-for="(argumentItem, argumentIndex) in modelValue" :key="argumentIndex" class="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center px-3 py-2">
          <input
            :id="`promptArgName-${argumentIndex}`"
            :name="`promptArgName-${argumentIndex}`"
            type="text"
            class="input input-xs input-bordered font-mono sm:col-span-4 bg-base-100 border-base-300"
            placeholder="pullRequestId"
            :value="argumentItem.name"
            aria-label="Prompt argument name"
            @input="updateArgumentField(argumentIndex, { name: ($event.target as HTMLInputElement).value })" />
          <input
            :id="`promptArgDescription-${argumentIndex}`"
            :name="`promptArgDescription-${argumentIndex}`"
            type="text"
            class="input input-xs input-bordered sm:col-span-5 bg-base-100 border-base-300"
            placeholder="Optional description"
            :value="argumentItem.description ?? ''"
            aria-label="Prompt argument description"
            @input="updateArgumentField(argumentIndex, { description: ($event.target as HTMLInputElement).value })" />
          <label :for="`promptArgRequired-${argumentIndex}`" class="flex items-center gap-1.5 text-xs text-base-content/80 sm:col-span-2 cursor-pointer">
            <input
              :id="`promptArgRequired-${argumentIndex}`"
              :name="`promptArgRequired-${argumentIndex}`"
              type="checkbox"
              class="checkbox checkbox-primary checkbox-xs"
              :checked="argumentItem.required"
              @change="updateArgumentField(argumentIndex, { required: ($event.target as HTMLInputElement).checked })" />
            <span>Required</span>
          </label>
          <div class="sm:col-span-1 flex justify-end">
            <button
              type="button"
              class="btn btn-ghost btn-xs btn-square size-6 min-h-0 text-base-content/45 hover:text-error cursor-pointer"
              aria-label="Remove argument"
              @click="removeArgumentRow(argumentIndex)">
              <Trash2 class="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <button type="button" class="btn btn-outline btn-xs border-base-300 gap-1 cursor-pointer" @click="addArgumentRow">
        <Plus class="size-3.5" aria-hidden="true" />
        <span>Add Argument</span>
      </button>
    </div>

    <div v-else class="space-y-1.5">
      <textarea
        id="promptArgumentsInput"
        :value="rawJsonText"
        rows="4"
        spellcheck="false"
        class="textarea textarea-bordered w-full font-mono text-xs bg-base-200 border-base-300 focus:border-primary"
        placeholder='[{ "name": "pullRequestId", "description": "PR ID", "required": true }]'
        @input="handleRawJsonInput"></textarea>
      <p v-if="jsonParseError" class="text-xs text-error m-0">{{ jsonParseError }}</p>
    </div>
  </div>
</template>
