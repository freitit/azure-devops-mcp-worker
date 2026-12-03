import { computed, onMounted, ref, type ComputedRef, type Ref } from "vue";
import { UI_THEME_NAMES, UI_THEME_STORAGE_KEY, type UiThemeName } from "../constants/ui.constants";

/**
 * @description Reactive theme composable state and toggle controls.
 */
export interface UseThemeResult {
  /**
   * @description Currently active DaisyUI theme identifier.
   */
  currentTheme: Ref<UiThemeName>;

  /**
   * @description Computed boolean indicating whether the active theme is dark mode.
   */
  isDarkTheme: ComputedRef<boolean>;

  /**
   * @description Toggles between dark and light themes and persists the selection to `localStorage`.
   */
  toggleTheme: () => void;

  /**
   * @description Explicitly applies a specific theme and persists it to `localStorage`.
   * @param nextTheme Target theme name (`mcp-dark` or `mcp-light`).
   */
  applyTheme: (nextTheme: UiThemeName) => void;
}

/**
 * @description Resolves the initial theme from the root `<html data-theme>` attribute, `localStorage`, or system preference.
 * @returns Initial `UiThemeName`.
 */
function resolveInitialTheme(): UiThemeName {
  if (typeof document !== "undefined") {
    const attributeTheme = document.documentElement.dataset.theme;
    if (attributeTheme === UI_THEME_NAMES.DARK || attributeTheme === UI_THEME_NAMES.LIGHT) {
      return attributeTheme;
    }
  }

  try {
    const storedTheme = localStorage.getItem(UI_THEME_STORAGE_KEY);
    if (storedTheme === UI_THEME_NAMES.DARK || storedTheme === UI_THEME_NAMES.LIGHT) {
      return storedTheme;
    }
  } catch {
    // Ignore storage access errors in restricted browser contexts.
  }

  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? UI_THEME_NAMES.LIGHT : UI_THEME_NAMES.DARK;
  }

  return UI_THEME_NAMES.DARK;
}

/**
 * @description Composable managing Dark / Light DaisyUI theme synchronization across the SPA.
 * @returns Reactive theme state and toggle actions.
 */
export function useTheme(): UseThemeResult {
  const currentTheme = ref<UiThemeName>(resolveInitialTheme());
  const isDarkTheme = computed<boolean>(() => currentTheme.value === UI_THEME_NAMES.DARK);

  /**
   * @description Writes the chosen theme to `<html data-theme>` and `localStorage`.
   * @param nextTheme Theme identifier to activate.
   */
  function applyTheme(nextTheme: UiThemeName): void {
    currentTheme.value = nextTheme;
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = nextTheme;
    }
    try {
      localStorage.setItem(UI_THEME_STORAGE_KEY, nextTheme);
    } catch {
      // Ignore storage quota or sandbox restrictions.
    }
  }

  /**
   * @description Switches between `mcp-dark` and `mcp-light`.
   */
  function toggleTheme(): void {
    applyTheme(currentTheme.value === UI_THEME_NAMES.DARK ? UI_THEME_NAMES.LIGHT : UI_THEME_NAMES.DARK);
  }

  onMounted(() => {
    applyTheme(resolveInitialTheme());
  });

  return {
    currentTheme,
    isDarkTheme,
    toggleTheme,
    applyTheme,
  };
}
