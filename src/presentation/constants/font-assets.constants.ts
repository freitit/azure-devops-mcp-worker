/**
 * @description Route prefix under which self-hosted WOFF2 typography assets are served by both Workers.
 */
export const UI_FONT_ROUTE_PREFIX = "/assets/fonts/";

/**
 * @description Canonical MIME content type for WOFF2 web font binary responses.
 */
export const UI_FONT_MIME_TYPE = "font/woff2";

/**
 * @description Immutable HTTP cache header applied to self-hosted font responses.
 */
export const UI_FONT_CACHE_CONTROL_HEADER = "public, max-age=31536000, immutable";

/**
 * @description Canonical served filenames for self-hosted `IBM Plex Sans` and `JetBrains Mono` WOFF2 subsets.
 */
export const UI_FONT_FILENAMES = {
  /**
   * @description IBM Plex Sans regular (400) Latin subset filename.
   */
  IBM_PLEX_SANS_LATIN_400: "ibm-plex-sans-latin-400.woff2",

  /**
   * @description IBM Plex Sans medium (500) Latin subset filename.
   */
  IBM_PLEX_SANS_LATIN_500: "ibm-plex-sans-latin-500.woff2",

  /**
   * @description IBM Plex Sans semi-bold (600) Latin subset filename.
   */
  IBM_PLEX_SANS_LATIN_600: "ibm-plex-sans-latin-600.woff2",

  /**
   * @description IBM Plex Sans regular (400) Vietnamese subset filename.
   */
  IBM_PLEX_SANS_VIETNAMESE_400: "ibm-plex-sans-vietnamese-400.woff2",

  /**
   * @description IBM Plex Sans medium (500) Vietnamese subset filename.
   */
  IBM_PLEX_SANS_VIETNAMESE_500: "ibm-plex-sans-vietnamese-500.woff2",

  /**
   * @description IBM Plex Sans semi-bold (600) Vietnamese subset filename.
   */
  IBM_PLEX_SANS_VIETNAMESE_600: "ibm-plex-sans-vietnamese-600.woff2",

  /**
   * @description JetBrains Mono variable weight (100-800) Latin subset filename.
   */
  JETBRAINS_MONO_LATIN_WEIGHT: "jetbrains-mono-latin-wght.woff2",

  /**
   * @description JetBrains Mono variable weight (100-800) Vietnamese subset filename.
   */
  JETBRAINS_MONO_VIETNAMESE_WEIGHT: "jetbrains-mono-vietnamese-wght.woff2",
} as const;
