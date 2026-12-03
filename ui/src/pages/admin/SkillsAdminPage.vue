<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import AdminNavbar from "../../components/admin/AdminNavbar.vue";
import ConfirmDeleteModal from "../../components/admin/ConfirmDeleteModal.vue";
import SkillEditor from "../../components/admin/SkillEditor.vue";
import SkillSidebar from "../../components/admin/SkillSidebar.vue";
import ToastContainer from "../../components/admin/ToastContainer.vue";
import { createSkillsAdminApiClient } from "../../composables/useSkillsApi";
import { useTheme } from "../../composables/useTheme";
import { useToasts } from "../../composables/useToasts";
import { DEFAULT_SKILL_MARKDOWN_CONTENT, SKILL_REFERENCES_PATH_PREFIX, SKILL_ROOT_MARKDOWN_FILENAME } from "../../constants/ui.constants";
import type {
  AdminSkillDetail,
  AdminSkillPromptArgument,
  AdminSkillSummary,
  AdminSkillUpsertPayload,
  NotificationSeverity,
  SkillEditorDraft,
  SkillsAdminBootstrapConfig,
} from "../../types/skills-admin.types";

/**
 * @description Props injected at mount time from `#skills-admin-bootstrap`.
 */
interface SkillsAdminPageProps {
  /**
   * @description Runtime Admin API and identity configuration.
   */
  bootstrapConfig: SkillsAdminBootstrapConfig;
}

const props = defineProps<SkillsAdminPageProps>();

const apiClient = createSkillsAdminApiClient(props.bootstrapConfig);
const { toggleTheme } = useTheme();
const { notifications, pushToast, dismissToast } = useToasts();

/**
 * @description Creates a fresh default draft for composing a new skill.
 * @returns Initialized `SkillEditorDraft`.
 */
function createEmptyDraft(): SkillEditorDraft {
  return {
    slug: "",
    enabled: true,
    promptName: "",
    promptTitle: "",
    promptDescription: "",
    promptArguments: [],
    files: [{ relativePath: SKILL_ROOT_MARKDOWN_FILENAME, content: DEFAULT_SKILL_MARKDOWN_CONTENT }],
  };
}

/**
 * @description Maps an API skill detail or imported bundle record into an editable form draft.
 * @param rawSkill Partial or complete skill bundle payload.
 * @returns Normalized `SkillEditorDraft`.
 */
function mapSkillToDraft(rawSkill: Partial<AdminSkillDetail>): SkillEditorDraft {
  const mappedFiles = Array.isArray(rawSkill.files)
    ? rawSkill.files.map((fileEntry) => ({
        relativePath: String(fileEntry.relativePath ?? ""),
        content: String(fileEntry.content ?? ""),
      }))
    : [];

  return {
    slug: String(rawSkill.slug ?? ""),
    enabled: rawSkill.enabled !== false,
    promptName: String(rawSkill.promptName ?? ""),
    promptTitle: String(rawSkill.promptTitle ?? ""),
    promptDescription: String(rawSkill.promptDescription ?? ""),
    promptArguments: Array.isArray(rawSkill.promptArguments)
      ? rawSkill.promptArguments.map((argumentItem: AdminSkillPromptArgument) => ({
          name: String(argumentItem.name ?? ""),
          ...(typeof argumentItem.description === "string" ? { description: argumentItem.description } : {}),
          required: Boolean(argumentItem.required),
        }))
      : [],
    files: mappedFiles.length > 0 ? mappedFiles : [{ relativePath: SKILL_ROOT_MARKDOWN_FILENAME, content: DEFAULT_SKILL_MARKDOWN_CONTENT }],
  };
}

const skills = ref<AdminSkillSummary[]>([]);
const activeSlug = ref<string | null>(null);
const editorDraft = ref<SkillEditorDraft>(createEmptyDraft());
const baselineSnapshot = ref<string>(JSON.stringify(editorDraft.value));
const isLoadingSkills = ref<boolean>(true);
const isSavingSkill = ref<boolean>(false);
const togglingSlug = ref<string | null>(null);
const pendingDeleteSkill = ref<AdminSkillSummary | null>(null);
const isDeletingSkill = ref<boolean>(false);
const inlineBanner = ref<{ severity: NotificationSeverity; message: string } | null>(null);

const enabledSkillsCount = computed<number>(() => skills.value.filter((skillItem) => skillItem.enabled).length);
const isDraftDirty = computed<boolean>(() => JSON.stringify(editorDraft.value) !== baselineSnapshot.value);

/**
 * @description Displays an inline form alert and emits a matching floating toast notification.
 * @param severity Visual severity level.
 * @param message Notification text.
 */
function reportStatus(severity: NotificationSeverity, message: string): void {
  inlineBanner.value = { severity, message };
  pushToast(severity, message);
}

/**
 * @description Loads the latest skill summaries from `/api/admin/skills`.
 */
async function refreshSkillsList(): Promise<void> {
  isLoadingSkills.value = true;
  try {
    const response = await apiClient.listSkills();
    skills.value = response.skills ?? [];
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Failed to load skills.";
    reportStatus("error", `Failed to load skills: ${errorMessage}`);
  } finally {
    isLoadingSkills.value = false;
  }
}

/**
 * @description Resets the editor to a fresh new-skill draft.
 */
function handleCreateNewSkill(): void {
  inlineBanner.value = null;
  activeSlug.value = null;
  const freshDraft = createEmptyDraft();
  editorDraft.value = freshDraft;
  baselineSnapshot.value = JSON.stringify(freshDraft);
}

/**
 * @description Fetches full file contents for the chosen skill and loads it into the editor.
 * @param slug Skill slug identifier.
 */
async function handleSelectSkill(slug: string): Promise<void> {
  inlineBanner.value = null;
  try {
    const skillDetail = await apiClient.getSkillDetail(slug);
    activeSlug.value = skillDetail.slug;
    const loadedDraft = mapSkillToDraft(skillDetail);
    editorDraft.value = loadedDraft;
    baselineSnapshot.value = JSON.stringify(loadedDraft);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Unable to load skill details.";
    reportStatus("error", errorMessage);
  }
}

/**
 * @description Toggles a skill's live enabled status via `PATCH /api/admin/skills/:slug/enabled`.
 * @param targetSkill Skill summary row being toggled.
 */
async function handleToggleSkillEnabled(targetSkill: AdminSkillSummary): Promise<void> {
  inlineBanner.value = null;
  togglingSlug.value = targetSkill.slug;
  const nextEnabledState = !targetSkill.enabled;
  try {
    await apiClient.setSkillEnabled(targetSkill.slug, nextEnabledState);
    if (activeSlug.value === targetSkill.slug) {
      editorDraft.value = { ...editorDraft.value, enabled: nextEnabledState };
      baselineSnapshot.value = JSON.stringify(editorDraft.value);
    }
    await refreshSkillsList();
    reportStatus("success", `${nextEnabledState ? "Enabled" : "Disabled"} skill '${targetSkill.slug}'.`);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Failed to update skill status.";
    reportStatus("error", errorMessage);
  } finally {
    togglingSlug.value = null;
  }
}

/**
 * @description Confirms and deletes the pending skill from D1.
 */
async function handleConfirmDeleteSkill(): Promise<void> {
  const targetSkill = pendingDeleteSkill.value;
  if (!targetSkill) {
    return;
  }

  inlineBanner.value = null;
  isDeletingSkill.value = true;
  try {
    await apiClient.deleteSkill(targetSkill.slug);
    if (activeSlug.value === targetSkill.slug) {
      handleCreateNewSkill();
    }
    pendingDeleteSkill.value = null;
    await refreshSkillsList();
    reportStatus("success", `Deleted skill '${targetSkill.slug}'.`);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Failed to delete skill.";
    reportStatus("error", errorMessage);
  } finally {
    isDeletingSkill.value = false;
  }
}

/**
 * @description Saves the active editor draft to D1 via `PUT /api/admin/skills/:slug`.
 */
async function handleSaveSkill(): Promise<void> {
  inlineBanner.value = null;
  const normalizedSlug = editorDraft.value.slug.trim();
  if (!normalizedSlug) {
    reportStatus("error", "Skill slug is required before saving.");
    return;
  }

  const payload: AdminSkillUpsertPayload = {
    slug: normalizedSlug,
    enabled: editorDraft.value.enabled,
    promptName: editorDraft.value.promptName.trim() || null,
    promptTitle: editorDraft.value.promptTitle.trim() || null,
    promptDescription: editorDraft.value.promptDescription.trim() || null,
    promptArguments: editorDraft.value.promptArguments.map((argumentItem) => ({
      name: argumentItem.name.trim(),
      ...(argumentItem.description?.trim() ? { description: argumentItem.description.trim() } : {}),
      required: Boolean(argumentItem.required),
    })),
    files: editorDraft.value.files,
  };

  isSavingSkill.value = true;
  try {
    const savedSkill = await apiClient.saveSkill(payload);
    activeSlug.value = savedSkill.slug;
    const savedDraft = mapSkillToDraft(savedSkill);
    editorDraft.value = savedDraft;
    baselineSnapshot.value = JSON.stringify(savedDraft);
    await refreshSkillsList();
    reportStatus("success", `Saved skill '${savedSkill.slug}' to D1. Immediately live on /mcp.`);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Failed to save skill.";
    reportStatus("error", errorMessage);
  } finally {
    isSavingSkill.value = false;
  }
}

/**
 * @description Parses an imported JSON skill bundle file and loads it into the editor draft.
 * @param bundleFile Selected `.json` bundle file.
 */
async function handleImportJsonBundle(bundleFile: File): Promise<void> {
  inlineBanner.value = null;
  try {
    const parsedBundle = JSON.parse(await bundleFile.text()) as Partial<AdminSkillDetail>;
    const importedDraft = mapSkillToDraft(parsedBundle);
    activeSlug.value = typeof parsedBundle.slug === "string" && parsedBundle.slug.trim() ? parsedBundle.slug.trim() : null;
    editorDraft.value = importedDraft;
    reportStatus("info", `Loaded bundle '${parsedBundle.slug || bundleFile.name}' into editor. Click 'Save Skill to D1' to publish.`);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Malformed JSON file.";
    reportStatus("error", `Invalid JSON bundle: ${errorMessage}`);
  }
}

/**
 * @description Loads multiple selected `.md` / `.txt` / `.json` files into the skill files editor.
 * @param selectedFiles Array of browser `File` objects.
 */
async function handleUploadMarkdownFiles(selectedFiles: File[]): Promise<void> {
  inlineBanner.value = null;
  const loadedFiles = await Promise.all(
    selectedFiles.map(async (selectedFile) => ({
      relativePath: selectedFile.name === SKILL_ROOT_MARKDOWN_FILENAME ? SKILL_ROOT_MARKDOWN_FILENAME : `${SKILL_REFERENCES_PATH_PREFIX}${selectedFile.name}`,
      content: await selectedFile.text(),
    })),
  );

  editorDraft.value = {
    ...editorDraft.value,
    files: loadedFiles,
  };
  reportStatus("success", `Loaded ${loadedFiles.length} file(s) into editor.`);
}

/**
 * @description Serializes the active editor draft to a formatted `.bundle.json` download.
 */
function handleExportJsonBundle(): void {
  const bundlePayload = {
    slug: editorDraft.value.slug.trim(),
    enabled: editorDraft.value.enabled,
    promptName: editorDraft.value.promptName.trim() || null,
    promptTitle: editorDraft.value.promptTitle.trim() || null,
    promptDescription: editorDraft.value.promptDescription.trim() || null,
    promptArguments: editorDraft.value.promptArguments,
    files: editorDraft.value.files,
  };

  const jsonBlob = new Blob([JSON.stringify(bundlePayload, null, 2)], { type: "application/json" });
  const objectUrl = URL.createObjectURL(jsonBlob);
  const downloadAnchor = document.createElement("a");
  downloadAnchor.href = objectUrl;
  downloadAnchor.download = `${bundlePayload.slug || "skill"}.bundle.json`;
  downloadAnchor.click();
  URL.revokeObjectURL(objectUrl);
}

onMounted(() => {
  void refreshSkillsList();
});
</script>

<template>
  <div class="min-h-screen bg-base-100 text-base-content mcp-surface-grid flex flex-col">
    <AdminNavbar
      :request-origin="bootstrapConfig.requestOrigin"
      :auth-mode-badge="bootstrapConfig.authModeBadge"
      :authenticated-email="bootstrapConfig.authenticatedEmail"
      :logout-path="bootstrapConfig.logoutPath"
      :total-skills-count="skills.length"
      :enabled-skills-count="enabledSkillsCount"
      @toggle-theme="toggleTheme" />

    <main class="flex-1 w-full max-w-[1380px] mx-auto p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] gap-5 items-start">
      <SkillSidebar
        :skills="skills"
        :active-slug="activeSlug"
        :is-loading="isLoadingSkills"
        :toggling-slug="togglingSlug"
        @create-new="handleCreateNewSkill"
        @select-skill="handleSelectSkill"
        @toggle-skill-enabled="handleToggleSkillEnabled"
        @request-delete-skill="pendingDeleteSkill = $event"
        @import-json-bundle="handleImportJsonBundle"
        @upload-markdown-files="handleUploadMarkdownFiles" />

      <SkillEditor
        v-model="editorDraft"
        :active-slug="activeSlug"
        :is-dirty="isDraftDirty"
        :is-saving="isSavingSkill"
        :inline-banner="inlineBanner"
        @save="handleSaveSkill"
        @reset="handleCreateNewSkill"
        @export-json="handleExportJsonBundle"
        @dismiss-banner="inlineBanner = null" />
    </main>

    <ConfirmDeleteModal :target-skill="pendingDeleteSkill" :is-deleting="isDeletingSkill" @confirm="handleConfirmDeleteSkill" @cancel="pendingDeleteSkill = null" />

    <ToastContainer :notifications="notifications" @dismiss="dismissToast" />
  </div>
</template>
