import { ref, type Ref } from "vue";
import { TOAST_AUTO_DISMISS_DURATION_MS } from "../constants/ui.constants";
import type { NotificationSeverity, ToastNotificationItem } from "../types/skills-admin.types";

/**
 * @description Reactive toast notification manager state and helpers.
 */
export interface UseToastsResult {
  /**
   * @description Ordered list of currently visible toast notifications.
   */
  notifications: Ref<ToastNotificationItem[]>;

  /**
   * @description Enqueues a new toast notification and schedules automatic dismissal.
   * @param severity Visual severity (`success`, `error`, or `info`).
   * @param message Notification body text.
   */
  pushToast: (severity: NotificationSeverity, message: string) => void;

  /**
   * @description Dismisses a specific toast notification immediately.
   * @param notificationId Unique toast identifier to remove.
   */
  dismissToast: (notificationId: number) => void;
}

/**
 * @description Composable managing temporary floating notifications in the Skills Admin Console.
 * @returns Toast queue and push/dismiss functions.
 */
export function useToasts(): UseToastsResult {
  const notifications = ref<ToastNotificationItem[]>([]);
  let nextNotificationId = 1;

  /**
   * @description Removes a toast item by identifier.
   * @param notificationId Target toast identifier.
   */
  function dismissToast(notificationId: number): void {
    notifications.value = notifications.value.filter((item) => item.id !== notificationId);
  }

  /**
   * @description Appends a toast notification and sets an auto-dismiss timer.
   * @param severity Visual severity level.
   * @param message Human-readable toast text.
   */
  function pushToast(severity: NotificationSeverity, message: string): void {
    const notificationId = nextNotificationId++;
    notifications.value = [...notifications.value, { id: notificationId, severity, message }];
    window.setTimeout(() => {
      dismissToast(notificationId);
    }, TOAST_AUTO_DISMISS_DURATION_MS);
  }

  return {
    notifications,
    pushToast,
    dismissToast,
  };
}
