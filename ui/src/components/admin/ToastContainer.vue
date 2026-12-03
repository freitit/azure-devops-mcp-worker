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
        'alert shadow-xl pointer-events-auto text-xs sm:text-sm py-2.5 px-3.5',
        notificationItem.severity === 'error' ? 'alert-error' : notificationItem.severity === 'success' ? 'alert-success' : 'alert-info',
      ]">
      <AlertCircle v-if="notificationItem.severity === 'error'" class="size-4 shrink-0" aria-hidden="true" />
      <CheckCircle2 v-else-if="notificationItem.severity === 'success'" class="size-4 shrink-0" aria-hidden="true" />
      <Info v-else class="size-4 shrink-0" aria-hidden="true" />
      <span class="flex-1 break-words">{{ notificationItem.message }}</span>
      <button type="button" class="btn btn-ghost btn-xs btn-circle cursor-pointer" aria-label="Dismiss notification" @click="emit('dismiss', notificationItem.id)">
        <X class="size-3.5" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
