<script setup lang="ts">
import { AlertCircle, CheckCircle2, Info, X } from "lucide-vue-next";
import type { ToastNotificationItem } from "../../types/skills-admin.types";

/**
 * @description Props for the floating toast notification stack.
 */
interface ToastContainerProps {
  /**
   * @description Active toast notification items to display.
   */
  notifications: ToastNotificationItem[];
}

defineProps<ToastContainerProps>();

const emit = defineEmits<{
  /**
   * @description Requests dismissing a toast notification by identifier.
   */
  dismiss: [notificationId: number];
}>();
</script>

<template>
  <div class="toast toast-end toast-bottom z-50 max-w-sm w-full px-4 pointer-events-none" aria-live="polite">
    <div
      v-for="notificationItem in notifications"
      :key="notificationItem.id"
      role="status"
      :class="[
        'workbench-toast pointer-events-auto rounded-md border border-base-300 border-l-[3px] bg-base-200 text-base-content shadow-lg px-3.5 py-2.5 flex items-center gap-2.5 text-xs sm:text-[13px]',
        notificationItem.severity === 'error' ? 'border-l-error' : notificationItem.severity === 'success' ? 'border-l-success' : 'border-l-primary',
      ]">
      <AlertCircle v-if="notificationItem.severity === 'error'" class="size-4 text-error shrink-0" aria-hidden="true" />
      <CheckCircle2 v-else-if="notificationItem.severity === 'success'" class="size-4 text-success shrink-0" aria-hidden="true" />
      <Info v-else class="size-4 text-primary shrink-0" aria-hidden="true" />
      <span class="flex-1 break-words leading-snug">{{ notificationItem.message }}</span>
      <button
        type="button"
        class="btn btn-ghost btn-xs btn-square size-6 min-h-0 text-base-content/55 hover:text-base-content cursor-pointer"
        aria-label="Dismiss notification"
        @click="emit('dismiss', notificationItem.id)">
        <X class="size-3.5" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
