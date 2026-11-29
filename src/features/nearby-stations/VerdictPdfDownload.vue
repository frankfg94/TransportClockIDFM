<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "../../i18n";

const props = defineProps<{
  pages: readonly string[];
  fileName: string;
  phase: "ready" | "saving" | "manual" | "finished";
  message: string;
  allowRecovery: boolean;
  failed: boolean;
}>();
const emit = defineEmits<{ close: []; save: [automatic: boolean] }>();
const { t } = useI18n();
const dialog = ref<HTMLDialogElement>();
const duration = 10_000;
const remaining = ref(duration);
const seconds = computed(() => Math.ceil(remaining.value / 1_000));
let progressTimer: ReturnType<typeof setInterval> | undefined;
let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

function stopCountdown() {
  clearInterval(progressTimer);
  clearTimeout(deadlineTimer);
}

function dismiss() {
  closeDialog();
  emit("close");
}

function closeDialog() {
  stopCountdown();
  if (dialog.value?.open) dialog.value.close();
}

function saveNow() {
  stopCountdown();
  emit("save", false);
}

onMounted(() => {
  dialog.value?.showModal();
  const deadline = performance.now() + duration;
  progressTimer = setInterval(() => { remaining.value = Math.max(0, deadline - performance.now()); }, 100);
  deadlineTimer = setTimeout(() => {
    stopCountdown();
    remaining.value = 0;
    emit("save", true);
  }, duration);
});
watch(() => props.phase, phase => { if (phase !== "ready") stopCountdown(); });
onBeforeUnmount(closeDialog);
</script>

<template>
  <dialog ref="dialog" class="verdict-download" aria-labelledby="verdict-download-title"
    data-testid="verdict-pdf-download-dialog" @cancel.prevent="dismiss">
    <header class="verdict-download__header">
      <div>
        <h2 id="verdict-download-title">{{ t("nearbyStations.neighborhoodScore.exportPreview.title") }}</h2>
        <p>{{ fileName }}</p>
      </div>
      <button type="button" data-testid="verdict-pdf-close" @click="dismiss">{{ t("nearbyStations.neighborhoodScore.exportPreview.close") }}</button>
    </header>
    <div class="verdict-download__pages" tabindex="0" :aria-label="t('nearbyStations.neighborhoodScore.exportPreview.pages')">
      <img v-for="(page, index) in pages" :key="index" :src="page" :loading="index === 0 ? 'eager' : 'lazy'"
        decoding="async" :alt="t('nearbyStations.neighborhoodScore.exportPreview.page', { page: index + 1, total: pages.length })">
    </div>
    <footer class="verdict-download__footer">
      <div v-if="phase === 'ready'">
        <p>{{ t("nearbyStations.neighborhoodScore.exportPreview.countdown", { seconds }) }}</p>
        <progress :value="duration - remaining" :max="duration"
          :aria-label="t('nearbyStations.neighborhoodScore.exportPreview.progress')" />
      </div>
      <p v-else :role="failed ? 'alert' : 'status'">{{ message }}</p>
      <button v-if="phase === 'ready' || phase === 'manual' || allowRecovery" type="button" class="verdict-download__save"
        data-testid="verdict-pdf-save" @click="saveNow">
        {{ t(allowRecovery ? "nearbyStations.neighborhoodScore.exportPreview.recover" : "nearbyStations.neighborhoodScore.exportPreview.download") }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.verdict-download {
  border: 1px solid var(--border, #d5dbea);
  border-radius: 14px;
  box-sizing: border-box;
  color: var(--ink, #18243a);
  background: var(--surface, #fff);
  inline-size: min(820px, 94vw);
  max-block-size: 92dvh;
  padding: 0;
}
.verdict-download[open] { display: flex; flex-direction: column; }
.verdict-download::backdrop { background: rgb(10 19 41 / 65%); }
.verdict-download__header, .verdict-download__footer {
  align-items: center;
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 10px;
  justify-content: space-between;
  padding: 12px 16px;
}
.verdict-download__header h2, .verdict-download p { margin: 0; overflow-wrap: anywhere; }
.verdict-download__header h2 { font-size: 1.2rem; }
.verdict-download__header > div { min-inline-size: 0; }
.verdict-download__pages {
  background: #dce1eb;
  min-block-size: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 12px;
}
.verdict-download__pages img {
  aspect-ratio: 210 / 297;
  background: #fff;
  display: block;
  inline-size: min(100%, 650px);
  margin: 0 auto 12px;
  object-fit: contain;
}
.verdict-download button {
  background: var(--surface, #fff);
  border: 1px solid var(--border, #aeb8cc);
  border-radius: 8px;
  color: inherit;
  cursor: pointer;
  font: inherit;
  font-weight: 700;
  min-block-size: 40px;
  padding: 6px 12px;
}
.verdict-download .verdict-download__save { background: #5146ff; border-color: #5146ff; color: #fff; }
.verdict-download progress { accent-color: #5146ff; inline-size: min(230px, 65vw); }
</style>
