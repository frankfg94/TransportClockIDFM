<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "../i18n";
import { createRatpLineIconUrls } from "../services/lineIcons";
import { transitModeToFamily } from "../services/linePresentation";
import type { TransitFamily, TransitMode } from "../types/transit";

type LineIconLike = {
  color?: string;
  family?: TransitFamily;
  id?: string;
  iconUrl?: string;
  iconUrls?: string[];
  label?: string;
  longName?: string;
  mode?: TransitMode | string;
  ref?: string;
  shortName?: string;
  textColor?: string;
};

const props = defineProps<{
  line: LineIconLike;
  compact?: boolean;
  eager?: boolean;
  fallbackUntilLoaded?: boolean;
}>();
const { t } = useI18n();

const iconIndex = ref(0);
const loadedIconUrl = ref<string>();
const displayLabel = computed(
  () => props.line.label ?? props.line.shortName ?? "?",
);
const resolvedFamily = computed(
  () => props.line.family ?? transitModeToFamily(props.line.mode),
);
const resolvedMode = computed<TransitMode | undefined>(() => {
  const mode = props.line.mode;

  return mode &&
    ["tram", "rer", "metro", "bus", "train"].includes(mode)
    ? (mode as TransitMode)
    : undefined;
});
const generatedIconUrls = computed(() =>
  createRatpLineIconUrls({
    code: displayLabel.value,
    family: resolvedFamily.value,
    id: props.line.id,
    mode: resolvedMode.value,
    ref: props.line.ref,
  }),
);
const iconCandidates = computed(() => {
  const candidates = Array.from(
    new Set([...(props.line.iconUrls ?? []), ...generatedIconUrls.value]),
  );

  if (props.line.iconUrl && !candidates.includes(props.line.iconUrl)) {
    return [props.line.iconUrl, ...candidates];
  }

  return candidates;
});
const currentIconUrl = computed(() => iconCandidates.value[iconIndex.value]);
const iconCandidatesKey = computed(() => JSON.stringify(iconCandidates.value));

watch(iconCandidatesKey, () => {
  iconIndex.value = 0;
});

function showNextIconCandidate(): void {
  iconIndex.value += 1;
}

function getLineModeLabel(line: typeof props.line): string {
  const family = line.family ?? transitModeToFamily(line.mode);

  if (family === "TRAM") {
    return "TRAM";
  }

  if (family === "TRANSILIEN") {
    return "TRAIN";
  }

  return family ?? "";
}

</script>

<template>
  <span
    class="line-icon-badge"
    :class="{ 'line-icon-badge--compact': compact }"
  >
    <span
      v-if="!currentIconUrl || (fallbackUntilLoaded && loadedIconUrl !== currentIconUrl)"
      class="line-icon-badge__fallback"
      role="img"
      :aria-label="t('lineMap.lineAlt', { line: displayLabel })"
      :style="{
        '--line-bg': line.color ?? '#0064ff',
        '--line-fg': line.textColor ?? '#ffffff',
      }"
    >
      <span class="line-icon-badge__label">{{ displayLabel }}</span>
    </span>
    <img
      v-if="currentIconUrl"
      v-show="!fallbackUntilLoaded || loadedIconUrl === currentIconUrl"
      :src="currentIconUrl"
      :data-line-icon-candidates="eager ? iconCandidatesKey : undefined"
      :alt="t('lineMap.lineAlt', { line: displayLabel })"
      :loading="eager ? 'eager' : 'lazy'"
      decoding="async"
      @load="loadedIconUrl = ($event.target as HTMLImageElement).getAttribute('src') ?? undefined"
      @error="showNextIconCandidate"
    />
  </span>
</template>

<style scoped>
.line-icon-badge {
  align-items: center;
  display: inline-flex;
  flex: 0 0 auto;
  height: 36px;
  min-width: 42px;
}

.line-icon-badge img {
  display: block;
  max-height: 36px;
  max-width: 68px;
  object-fit: contain;
}

.line-icon-badge--compact {
  height: 30px;
}

.line-icon-badge--compact img {
  max-height: 30px;
  max-width: 58px;
}

.line-icon-badge.board-line-icon {
  height: 72px;
  min-width: 76px;
}

.line-icon-badge.board-line-icon img {
  max-height: 72px;
  max-width: 92px;
}

.line-icon-badge.board-line-icon .line-icon-badge__fallback {
  height: 72px;
}

.line-icon-badge.board-line-icon .line-icon-badge__label {
  font-size: 1.55rem;
  min-width: 72px;
}

.line-icon-badge.alarm-summary__line,
.line-icon-badge.pattern-modal__line {
  height: 54px;
  min-width: 58px;
}

.line-icon-badge.alarm-summary__line img,
.line-icon-badge.pattern-modal__line img {
  max-height: 54px;
  max-width: 78px;
}

.line-icon-badge__fallback {
  align-items: stretch;
  background: #ffffff;
  border: 1px solid rgba(16, 35, 63, 0.12);
  border-radius: 6px;
  color: var(--ink);
  display: inline-flex;
  height: 34px;
  overflow: hidden;
}

.line-icon-badge__mode {
  align-items: center;
  color: var(--line-bg);
  display: inline-flex;
  font-size: 0.58rem;
  font-weight: 950;
  justify-content: center;
  padding: 0 6px;
}

.line-icon-badge__label {
  align-items: center;
  background: var(--line-bg);
  color: var(--line-fg);
  display: inline-flex;
  font-size: 1rem;
  font-weight: 950;
  justify-content: center;
  min-width: 38px;
  padding: 0 8px;
}
</style>

