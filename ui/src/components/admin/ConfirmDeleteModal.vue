<script setup lang="ts">
import { AlertTriangle, Trash2 } from "lucide-vue-next";
import type { AdminSkillSummary } from "../../types/skills-admin.types";

/**
 * @description Props controlling the delete confirmation modal dialog.
 */
interface ConfirmDeleteModalProps {
  /**
   * @description Target skill pending deletion, or null when the dialog is closed.
   */
  targetSkill: AdminSkillSummary | null;

  /**
   * @description True while `DELETE /api/admin/skills/:slug` is executing.
   */
  isDeleting: boolean;
}

defineProps<ConfirmDeleteModalProps>();

const emit = defineEmits<{
  /**
   * @description Confirms permanent deletion of the target skill.
   */
  confirm: [];

  /**
   * @description Cancels deletion and closes the modal.
   */
  cancel: [];
}>();
</script>

<template>
  <dialog :class="['modal', targetSkill ? 'modal-open' : '']" :open="Boolean(targetSkill)" aria-labelledby="confirm-delete-title">
    <div class="modal-box bg-base-200 border border-base-300 max-w-md space-y-4">
      <div class="flex items-center gap-3">
        <div class="size-10 rounded-full bg-error/15 text-error flex items-center justify-center shrink-0">
          <AlertTriangle class="size-5" aria-hidden="true" />
        </div>
        <div>
          <h3 id="confirm-delete-title" class="text-base font-bold text-base-content m-0">Delete Skill from D1?</h3>
          <p class="text-xs text-base-content/65 m-0">This action permanently removes all stored files and prompts.</p>
        </div>
      </div>

      <p v-if="targetSkill" class="text-sm text-base-content/85 leading-relaxed m-0">
        Are you sure you want to delete
        <code class="px-1.5 py-0.5 rounded bg-base-300 text-error font-mono text-xs font-semibold">{{ targetSkill.slug }}</code>
        (<span class="font-medium">{{ targetSkill.name }}</span
        >)? Active MCP clients will immediately lose access to it.
      </p>

      <div class="modal-action mt-2">
        <button type="button" class="btn btn-ghost btn-sm cursor-pointer" :disabled="isDeleting" @click="emit('cancel')">Cancel</button>
        <button type="button" class="btn btn-error btn-sm gap-1.5 cursor-pointer" :disabled="isDeleting" @click="emit('confirm')">
          <span v-if="isDeleting" class="loading loading-spinner loading-xs" aria-hidden="true"></span>
          <Trash2 v-else class="size-3.5" aria-hidden="true" />
          <span>{{ isDeleting ? "Deleting..." : "Delete Skill" }}</span>
        </button>
      </div>
    </div>
    <form method="dialog" class="modal-backdrop" @submit.prevent="emit('cancel')">
      <button type="submit" aria-label="Close confirmation dialog">close</button>
    </form>
  </dialog>
</template>
