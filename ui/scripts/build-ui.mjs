import console from "node:console";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UI_ROOT_DIRECTORY = path.resolve(__dirname, "..");
const REPOSITORY_ROOT_DIRECTORY = path.resolve(UI_ROOT_DIRECTORY, "..");
const TEMP_BUILD_DIRECTORY = path.join(UI_ROOT_DIRECTORY, ".build");
const GENERATED_OUTPUT_DIRECTORY = path.join(REPOSITORY_ROOT_DIRECTORY, "src", "presentation", "ui", "generated");
const NODE_MODULES_DIRECTORY = path.join(REPOSITORY_ROOT_DIRECTORY, "node_modules");

const SELF_HOSTED_FONT_SOURCES = [
  {
    servedFilename: "ibm-plex-sans-latin-400.woff2",
    sourceRelativePath: "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2",
  },
  {
    servedFilename: "ibm-plex-sans-latin-500.woff2",
    sourceRelativePath: "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2",
  },
  {
    servedFilename: "ibm-plex-sans-latin-600.woff2",
    sourceRelativePath: "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2",
  },
  {
    servedFilename: "ibm-plex-sans-vietnamese-400.woff2",
    sourceRelativePath: "@fontsource/ibm-plex-sans/files/ibm-plex-sans-vietnamese-400-normal.woff2",
  },
  {
    servedFilename: "ibm-plex-sans-vietnamese-500.woff2",
    sourceRelativePath: "@fontsource/ibm-plex-sans/files/ibm-plex-sans-vietnamese-500-normal.woff2",
  },
  {
    servedFilename: "ibm-plex-sans-vietnamese-600.woff2",
    sourceRelativePath: "@fontsource/ibm-plex-sans/files/ibm-plex-sans-vietnamese-600-normal.woff2",
  },
  {
    servedFilename: "jetbrains-mono-latin-wght.woff2",
    sourceRelativePath: "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2",
  },
  {
    servedFilename: "jetbrains-mono-vietnamese-wght.woff2",
    sourceRelativePath: "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-vietnamese-wght-normal.woff2",
  },
];

const REQUEST_ORIGIN_TOKEN = "%%MCP_REQUEST_ORIGIN%%";
const THEME_STORAGE_KEY = "azure-devops-mcp-theme";
const DARK_THEME_NAME = "mcp-dark";
const LIGHT_THEME_NAME = "mcp-light";

/**
 * @description Inline anti-flash script evaluated in `<head>` to apply the persisted or system theme before first paint.
 */
const ANTI_FLASH_THEME_SCRIPT = `<script>(function(){var k=${JSON.stringify(THEME_STORAGE_KEY)},n=${JSON.stringify(DARK_THEME_NAME)};try{var s=localStorage.getItem(k);if(s===${JSON.stringify(LIGHT_THEME_NAME)}||s===${JSON.stringify(DARK_THEME_NAME)}){n=s;}else if(window.matchMedia&&window.matchMedia("(prefers-color-scheme: light)").matches){n=${JSON.stringify(LIGHT_THEME_NAME)};}}catch{}document.documentElement.dataset.theme=n;})();</script>`;

/**
 * @description Tiny inline script attached to static pre-rendered pages so `[data-theme-toggle]` buttons switch themes without shipping Vue runtime.
 */
const STATIC_THEME_TOGGLE_SCRIPT = `<script>(function(){var k=${JSON.stringify(THEME_STORAGE_KEY)},d=document.documentElement,b=document.querySelectorAll("[data-theme-toggle]");for(var i=0;i<b.length;i++){b[i].addEventListener("click",function(){var n=d.dataset.theme===${JSON.stringify(DARK_THEME_NAME)}?${JSON.stringify(LIGHT_THEME_NAME)}:${JSON.stringify(DARK_THEME_NAME)};d.dataset.theme=n;try{localStorage.setItem(k,n);}catch{}});}})();</script>`;

/**
 * @description Recursively locates the first file inside `directoryPath` matching `extension`.
 * @param directoryPath Directory path to inspect.
 * @param extension Required file extension suffix (e.g., `.html` or `.css`).
 * @returns Absolute path to the matched file.
 * @throws Error when no matching file is found.
 */
function findFirstFileWithExtension(directoryPath, extension) {
  const entries = fs.readdirSync(directoryPath, { withFileTypes: true });
  for (const entry of entries) {
    const resolvedPath = path.join(directoryPath, entry.name);
    if (entry.isDirectory()) {
      try {
        return findFirstFileWithExtension(resolvedPath, extension);
      } catch {
        continue;
      }
    }
    if (entry.isFile() && entry.name.endsWith(extension)) {
      return resolvedPath;
    }
  }
  throw new Error(`No '${extension}' output artifact found under '${directoryPath}'.`);
}

/**
 * @description Wraps a Vue-pre-rendered static HTML fragment into a full self-contained HTML5 document.
 * @param options Document title, extra head metadata tags, minified CSS, and pre-rendered HTML body.
 * @returns Complete HTML5 string with LF line endings.
 */
function buildStaticDocumentHtml(options) {
  const safeCss = options.stylesheetCss.replace(/<\/style/gi, "<\\/style");
  const extraHead = options.extraHeadTags ? `\n  ${options.extraHeadTags}` : "";
  return [
    "<!DOCTYPE html>",
    `<html lang="en" data-theme="${DARK_THEME_NAME}">`,
    "<head>",
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `  <title>${options.title}</title>`,
    `  <link rel="icon" type="image/png" href="${REQUEST_ORIGIN_TOKEN}/logo.png" />${extraHead}`,
    `  ${ANTI_FLASH_THEME_SCRIPT}`,
    `  <style>${safeCss}</style>`,
    "</head>",
    '<body class="bg-base-100 text-base-content antialiased">',
    `  ${options.bodyHtml}`,
    `  ${STATIC_THEME_TOGGLE_SCRIPT}`,
    "</body>",
    "</html>",
  ].join("\n");
}

/**
 * @description Writes a generated TypeScript constants file with exhaustive TSDoc comments and POSIX LF endings.
 * @param fileName Target filename inside `src/presentation/ui/generated/`.
 * @param entries Constant definitions `{ name, description, value }` to emit.
 */
function writeGeneratedModule(fileName, entries) {
  const filePath = path.join(GENERATED_OUTPUT_DIRECTORY, fileName);
  const blocks = entries.map((entry) => ["/**", ` * @description ${entry.description}`, " */", `export const ${entry.name}: string = ${JSON.stringify(entry.value)};`].join("\n"));
  const fileContent = `// AUTO-GENERATED BY ui/scripts/build-ui.mjs — DO NOT EDIT MANUALLY.\n\n${blocks.join("\n\n")}\n`;
  fs.writeFileSync(filePath, fileContent.replace(/\r\n/g, "\n"), "utf8");
}

/**
 * @description Reads self-hosted WOFF2 font files from installed `@fontsource` packages, base64-encodes them,
 * and emits `src/presentation/ui/generated/font-assets.generated.ts` so both Workers serve fonts without external CDNs.
 */
function buildSelfHostedFontAssetsModule() {
  const fontAssetsRecord = {};
  for (const fontSource of SELF_HOSTED_FONT_SOURCES) {
    const absoluteFontPath = path.join(NODE_MODULES_DIRECTORY, fontSource.sourceRelativePath);
    if (!fs.existsSync(absoluteFontPath)) {
      throw new Error(`Missing required self-hosted font binary at '${absoluteFontPath}'.`);
    }
    fontAssetsRecord[fontSource.servedFilename] = fs.readFileSync(absoluteFontPath).toString("base64");
  }

  const filePath = path.join(GENERATED_OUTPUT_DIRECTORY, "font-assets.generated.ts");
  const fileContent = [
    "// AUTO-GENERATED BY ui/scripts/build-ui.mjs — DO NOT EDIT MANUALLY.",
    "",
    "/**",
    " * @description Base64-encoded self-hosted WOFF2 typography assets keyed by canonical filename.",
    " */",
    `export const UI_FONT_ASSETS_BASE64: Readonly<Record<string, string>> = ${JSON.stringify(fontAssetsRecord, null, 2)};`,
    "",
  ].join("\n");

  fs.writeFileSync(filePath, fileContent.replace(/\r\n/g, "\n"), "utf8");
}

/**
 * @description Executes the 3-pass Vite build pipeline (SPA single-file, shared Tailwind/DaisyUI CSS, Vue SSR static pages)
 * and emits Worker-importable TypeScript template modules.
 */
async function buildAllUiAssets() {
  fs.rmSync(TEMP_BUILD_DIRECTORY, { recursive: true, force: true });
  fs.mkdirSync(GENERATED_OUTPUT_DIRECTORY, { recursive: true });

  try {
    buildSelfHostedFontAssetsModule();
    const spaOutputDirectory = path.join(TEMP_BUILD_DIRECTORY, "spa");
    await build({
      root: UI_ROOT_DIRECTORY,
      logLevel: "warn",
      plugins: [vue(), tailwindcss(), viteSingleFile()],
      build: {
        outDir: spaOutputDirectory,
        emptyOutDir: true,
        minify: "esbuild",
        cssMinify: true,
        assetsInlineLimit: 100_000_000,
        rollupOptions: {
          input: path.resolve(UI_ROOT_DIRECTORY, "entries/skills-admin.html"),
        },
      },
    });

    const spaHtmlPath = findFirstFileWithExtension(spaOutputDirectory, ".html");
    const spaHtmlContent = fs.readFileSync(spaHtmlPath, "utf8").replace(/\r\n/g, "\n").trim();

    const staticCssOutputDirectory = path.join(TEMP_BUILD_DIRECTORY, "static-css");
    await build({
      root: UI_ROOT_DIRECTORY,
      logLevel: "warn",
      plugins: [tailwindcss()],
      build: {
        outDir: staticCssOutputDirectory,
        emptyOutDir: true,
        cssMinify: true,
        rollupOptions: {
          input: path.resolve(UI_ROOT_DIRECTORY, "src/styles/theme.css"),
        },
      },
    });

    const staticCssPath = findFirstFileWithExtension(staticCssOutputDirectory, ".css");
    const staticCssContent = fs.readFileSync(staticCssPath, "utf8").replace(/\r\n/g, "\n").trim();

    const ssrOutputDirectory = path.join(TEMP_BUILD_DIRECTORY, "ssr");
    await build({
      root: UI_ROOT_DIRECTORY,
      logLevel: "warn",
      plugins: [vue()],
      build: {
        outDir: ssrOutputDirectory,
        emptyOutDir: true,
        ssr: path.resolve(UI_ROOT_DIRECTORY, "src/ssr/render-static-pages.ts"),
        rollupOptions: {
          output: {
            format: "es",
            entryFileNames: "render-static-pages.mjs",
          },
        },
      },
    });

    const ssrModulePath = path.join(ssrOutputDirectory, "render-static-pages.mjs");
    const ssrModule = await import(`${pathToFileURL(ssrModulePath).href}?t=${Date.now()}`);
    const renderedPages = await ssrModule.renderStaticPages();

    const landingDocumentHtml = buildStaticDocumentHtml({
      title: "Azure DevOps MCP Server",
      extraHeadTags: [
        `<link rel="apple-touch-icon" href="${REQUEST_ORIGIN_TOKEN}/logo.png" />`,
        '<meta property="og:title" content="Azure DevOps MCP Server" />',
        '<meta property="og:description" content="Remote Model Context Protocol Server for Azure DevOps" />',
        `<meta property="og:image" content="${REQUEST_ORIGIN_TOKEN}/logo.png" />`,
      ].join("\n  "),
      stylesheetCss: staticCssContent,
      bodyHtml: renderedPages.landingHtml,
    });

    const accessDeniedDocumentHtml = buildStaticDocumentHtml({
      title: "Access Denied - Azure DevOps MCP Skills Admin",
      stylesheetCss: staticCssContent,
      bodyHtml: renderedPages.accessDeniedHtml,
    });

    const oauthAuthorizeDocumentHtml = buildStaticDocumentHtml({
      title: "Authorize Access - Azure DevOps MCP",
      stylesheetCss: staticCssContent,
      bodyHtml: renderedPages.oauthAuthorizeHtml,
    });

    const oauthErrorDocumentHtml = buildStaticDocumentHtml({
      title: "Authorization Error - Azure DevOps MCP",
      stylesheetCss: staticCssContent,
      bodyHtml: renderedPages.oauthErrorHtml,
    });

    writeGeneratedModule("skills-admin-spa.generated.ts", [
      {
        name: "SKILLS_ADMIN_SPA_HTML_TEMPLATE",
        description: "Self-contained Vue 3 + DaisyUI single-file HTML template for `/admin/skills`.",
        value: spaHtmlContent,
      },
    ]);

    writeGeneratedModule("landing-static.generated.ts", [
      {
        name: "LANDING_PAGE_STATIC_HTML_TEMPLATE",
        description: "Pre-rendered Vue 3 + DaisyUI static HTML template for the public `/` landing page.",
        value: landingDocumentHtml,
      },
    ]);

    writeGeneratedModule("access-denied-static.generated.ts", [
      {
        name: "ACCESS_DENIED_STATIC_HTML_TEMPLATE",
        description: "Pre-rendered Vue 3 + DaisyUI static HTML template for `/admin/*` access denied responses.",
        value: accessDeniedDocumentHtml,
      },
    ]);

    writeGeneratedModule("oauth-authorize-static.generated.ts", [
      {
        name: "OAUTH_AUTHORIZE_STATIC_HTML_TEMPLATE",
        description: "Pre-rendered Vue 3 + DaisyUI static HTML template for `/oauth/authorize` consent pages.",
        value: oauthAuthorizeDocumentHtml,
      },
      {
        name: "OAUTH_VERIFIED_DOMAIN_FRAGMENT",
        description: "Pre-rendered HTML fragment displaying the verified CIMD client domain badge.",
        value: renderedPages.oauthVerifiedDomainFragment,
      },
      {
        name: "OAUTH_UNVERIFIED_DOMAIN_FRAGMENT",
        description: "Pre-rendered HTML fragment displaying the unverified client verification notice.",
        value: renderedPages.oauthUnverifiedDomainFragment,
      },
      {
        name: "OAUTH_LOOPBACK_WARNING_FRAGMENT",
        description: "Pre-rendered HTML alert fragment warning about local loopback OAuth redirect targets.",
        value: renderedPages.oauthLoopbackWarningFragment,
      },
      {
        name: "OAUTH_SCOPE_CHECKED_FRAGMENT",
        description: "Pre-rendered checked OAuth scope checkbox item HTML fragment.",
        value: renderedPages.oauthScopeCheckedFragment,
      },
      {
        name: "OAUTH_SCOPE_UNCHECKED_FRAGMENT",
        description: "Pre-rendered unchecked OAuth scope checkbox item HTML fragment.",
        value: renderedPages.oauthScopeUncheckedFragment,
      },
      {
        name: "OAUTH_ACCESS_SECRET_FRAGMENT",
        description: "Pre-rendered HTML fragment containing the optional `OAUTH_ACCESS_SECRET` password input.",
        value: renderedPages.oauthAccessSecretFragment,
      },
    ]);

    writeGeneratedModule("oauth-error-static.generated.ts", [
      {
        name: "OAUTH_ERROR_STATIC_HTML_TEMPLATE",
        description: "Pre-rendered Vue 3 + DaisyUI static HTML template for OAuth authorization error pages.",
        value: oauthErrorDocumentHtml,
      },
    ]);

    console.log("Built Vue 3 UI assets successfully into src/presentation/ui/generated/.");
  } finally {
    fs.rmSync(TEMP_BUILD_DIRECTORY, { recursive: true, force: true });
  }
}

buildAllUiAssets().catch((error) => {
  console.error("Failed to build Vue 3 UI assets:", error);
  process.exit(1);
});
