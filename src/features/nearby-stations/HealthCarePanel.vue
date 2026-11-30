<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { Activity, ChevronLeft, ChevronRight, Footprints, Hospital, Pill } from "lucide-vue-next";
import { useI18n } from "../../i18n";
import type { NeighborhoodFact } from "./neighborhood/contracts";
import type { GreenPoint } from "../../../shared/natureInCity";
import VerdictPanel from "./VerdictPanel.vue";
import HealthCareMap from "./HealthCareMap.vue";
import { collectHealthCareAccesses, healthCareDurationSeconds } from "./healthCareModel";
import type { HealthCareAccess } from "./healthCareModel";
import type { NearbyWalkingRoute } from "./nearbyWalkingRoutes";
import { healthAccessRouteSegments } from "./accessRouteGeometry";

const props = defineProps<{ facts: readonly NeighborhoodFact[]; origin?: GreenPoint; focus?: string;
  originIcon?: string;
  walkingRoutes?: Readonly<Record<string, NearbyWalkingRoute | undefined>> }>();
const emit = defineEmits<{ "update:focus": [focus: string | undefined] }>();
const { n, t } = useI18n();
const prefix = "nearbyStations.neighborhoodScore.healthMap" as const;
const open = ref(false);
const selectedKey = ref<string>();
const list = ref<HTMLElement>();
const allAccesses = computed(() => collectHealthCareAccesses(props.facts, props.walkingRoutes));
const transit = ref(false);
const hasWalking = computed(() => allAccesses.value.some(access => access.mode === "walking"));
const hasTransit = computed(() => allAccesses.value.some(access => access.mode === "transit"));
const mode = computed(() => (hasTransit.value && (transit.value || !hasWalking.value)) ? "transit" : "walking");
const accesses = computed(() => allAccesses.value.filter(access => access.mode === mode.value));
const selected = computed(() => accesses.value.find(access => `${access.id}:${access.mode}` === selectedKey.value));
const position = computed(() => accesses.value.findIndex(access => `${access.id}:${access.mode}` === selectedKey.value));

function addressKey(origin: GreenPoint | undefined): string {
  return origin && Number.isFinite(origin.lon) && Number.isFinite(origin.lat)
    ? `${origin.lon.toFixed(5)},${origin.lat.toFixed(5)}` : "unknown";
}
function healthFocusKey(origin: GreenPoint | undefined, access?: HealthCareAccess): string {
  return `health:${addressKey(origin)}:${access ? encodeURIComponent(access.id) + ":" + access.mode : "all"}`;
}
function parseFocus(focus: string | undefined): string | undefined {
  if (!focus?.startsWith(`health:${addressKey(props.origin)}:`)) return;
  const suffix = focus.slice(`health:${addressKey(props.origin)}:`.length);
  if (suffix === "all") return "all";
  try { return decodeURIComponent(suffix); } catch { return; }
}

watch([() => props.focus, allAccesses, () => addressKey(props.origin)], ([focus], [previousFocus]) => {
  if (!focus) {
    if (previousFocus?.startsWith("health:")) open.value = false;
    return;
  }
  if (!focus.startsWith("health:")) { open.value = false; return; }
  const placeId = parseFocus(focus);
  if (placeId === undefined) { open.value = false; selectedKey.value = undefined; return; }
  if (placeId === "all") selectedKey.value = undefined;
  else {
    const access = allAccesses.value.find(entry => entry.id + ":" + entry.mode === placeId)
      ?? allAccesses.value.find(entry => entry.id === placeId);
    if (!access) { open.value = false; selectedKey.value = undefined; return; }
    selectedKey.value = `${access.id}:${access.mode}`;
    transit.value = access.mode === "transit";
  }
  open.value = true;
}, { immediate: true });

const transitToggle = computed({
  get: () => mode.value === "transit",
  set: (value: boolean) => {
    if (value === transitToggle.value) return;
    transit.value = value;
    selectedKey.value = undefined;
    emit("update:focus", healthFocusKey(props.origin));
  },
});

function setOpen(next: boolean): void {
  open.value = next;
  emit("update:focus", next ? healthFocusKey(props.origin, selected.value) : undefined);
  if (next) void nextTick(() => list.value?.querySelector<HTMLButtonElement>("[aria-pressed='true']")?.focus());
}

function select(key: string): void {
  if (!accesses.value.some(access => `${access.id}:${access.mode}` === key)) return;
  selectedKey.value = key;
  const access = accesses.value.find(item => `${item.id}:${item.mode}` === key);
  emit("update:focus", healthFocusKey(props.origin, access));
}

function moveSelection(delta: number): void {
  if (!accesses.value.length) return;
  const next = position.value < 0 ? 0 : (position.value + delta + accesses.value.length) % accesses.value.length;
  const access = accesses.value[next]!;
  select(`${access.id}:${access.mode}`);
  void nextTick(() => [...(list.value?.querySelectorAll<HTMLButtonElement>("[data-health-access]") ?? [])]
    .find(button => button.dataset.healthAccess === `${access.id}:${access.mode}`)?.focus());
}

function accessDuration(access: typeof accesses.value[number]): string {
  if (access.minutes === undefined && access.durationSeconds === undefined) return t(`${prefix}.durationUnavailable`);
  const seconds = healthCareDurationSeconds(access);
  const minutes = seconds === undefined ? access.minutes! : Math.max(0, Math.ceil(seconds / 60));
  return t(access.estimated ? `${prefix}.estimatedMinutes` : `${prefix}.minutes`, { minutes: n(minutes) });
}
function accessMode(access: typeof accesses.value[number]): string {
  return t(access.mode === "transit" ? `${prefix}.transit` : `${prefix}.walking`);
}
function hasReliableRoute(access: HealthCareAccess): boolean {
  return healthAccessRouteSegments(access).length > 0;
}
function handleChoiceKeydown(event: KeyboardEvent): void {
  if (event.key === "ArrowDown" || event.key === "ArrowRight") { event.preventDefault(); moveSelection(1); }
  if (event.key === "ArrowUp" || event.key === "ArrowLeft") { event.preventDefault(); moveSelection(-1); }
}
</script>

<template>
  <VerdictPanel v-model="open" v-model:transit="transitToggle" show-travel-toggle
    :walking-disabled="!hasWalking" :transit-disabled="!hasTransit"
    :title="t(`${prefix}.title`)" :expand-label="t(`${prefix}.expand`)" :disabled="!allAccesses.length"
    @update:model-value="setOpen">
    <template #controls>
      <section ref="list" class="health-care-panel__controls" :aria-label="t(`${prefix}.places`)">
        <p class="health-care-panel__intro">{{ t(`${prefix}.intro`, { count: n(accesses.length) }) }}</p>
        <div class="health-care-panel__navigation">
          <button type="button" :disabled="position <= 0" :aria-label="t(`${prefix}.previous`)" @click="moveSelection(-1)">
            <ChevronLeft :size="17" aria-hidden="true" /> {{ t(`${prefix}.previous`) }}
          </button>
          <span>{{ position < 0 ? t(`${prefix}.allPlaces`) : `${position + 1} / ${accesses.length}` }}</span>
          <button type="button" :disabled="position < 0 || position >= accesses.length - 1" :aria-label="t(`${prefix}.next`)" @click="moveSelection(1)">
            {{ t(`${prefix}.next`) }} <ChevronRight :size="17" aria-hidden="true" />
          </button>
        </div>
        <ul class="health-care-panel__list" @keydown="handleChoiceKeydown">
          <li v-for="access in accesses" :key="`${access.id}:${access.mode}`">
            <button type="button" class="health-care-panel__place" :data-health-access="`${access.id}:${access.mode}`"
              :aria-pressed="selectedKey === `${access.id}:${access.mode}`"
              @click="select(`${access.id}:${access.mode}`)">
              <span class="health-care-panel__marker">{{ access.marker }}</span>
              <span class="health-care-panel__summary">
                <strong>{{ access.name }}</strong>
                <small><component :is="access.kind === 'pharmacy' ? Pill : Hospital" :size="14" aria-hidden="true" />
                  {{ t(access.kind === 'pharmacy' ? `${prefix}.pharmacy` : `${prefix}.hospital`) }}
                  · <Footprints v-if="access.mode === 'walking'" :size="13" aria-hidden="true" />{{ accessMode(access) }}
                  · {{ accessDuration(access) }}
                </small>
              </span>
            </button>
            <a v-if="access.sourceUrl" class="health-care-panel__source" :href="access.sourceUrl" target="_blank" rel="noreferrer">{{ access.sourceName || t(`${prefix}.source`) }}</a>
            <span v-else-if="access.sourceName" class="health-care-panel__source">{{ access.sourceName }}</span>
          </li>
        </ul>
        <p v-if="selected" class="health-care-panel__detail" aria-live="polite">
          <strong>{{ selected.name }}</strong>
          <span>{{ t(`${prefix}.proof`, { proof: t(selected.proof === 'direct' ? `${prefix}.measured` : `${prefix}.derived`) }) }}</span>
          <span v-if="selected.lines?.length">{{ t(`${prefix}.lines`, { lines: selected.lines.join(' · ') }) }}</span>
          <span v-if="selected.station">{{ t(`${prefix}.station`, { station: selected.station }) }}</span>
          <span>{{ t(hasReliableRoute(selected) ? `${prefix}.traceAvailable` : `${prefix}.traceUnavailable`) }}</span>
        </p>
      </section>
    </template>
    <HealthCareMap expanded :origin="origin" :origin-icon="originIcon" :accesses="allAccesses"
      :access-mode="mode" :selected-key="selectedKey" @select="select" />
  </VerdictPanel>
</template>

<style scoped>
.health-care-panel__controls { display: grid; gap: .55rem; padding: 12px; color: var(--ink); }
.health-care-panel__intro { margin: 0; color: var(--muted); font-size: .84rem; line-height: 1.4; }
.health-care-panel__navigation { display: flex; align-items: center; justify-content: space-between; gap: 4px; padding: 4px 0; color: var(--muted); font-size: .76rem; }
.health-care-panel__navigation button { display: inline-flex; align-items: center; gap: 2px; min-height: 34px; padding: 4px 6px; border: 0; border-radius: 6px; color: var(--ink); background: transparent; cursor: pointer; }
.health-care-panel__navigation button:disabled { opacity: .4; cursor: default; }
.health-care-panel__navigation button:focus-visible, .health-care-panel__place:focus-visible { outline: 3px solid #5146ff; outline-offset: 2px; }
.health-care-panel__list { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.health-care-panel__list li { display: grid; gap: 2px; padding: 3px 0 5px; border-bottom: 1px solid var(--border); }
.health-care-panel__place { display: grid; grid-template-columns: 32px minmax(0, 1fr); gap: 8px; width: 100%; min-height: 48px; padding: 5px; border: 1px solid transparent; border-radius: 8px; color: inherit; background: transparent; text-align: start; cursor: pointer; }
.health-care-panel__place[aria-pressed="true"] { border-color: #0f766e; background: #e8f5f1; }
.health-care-panel__marker { display: grid; place-items: center; place-self: center; box-sizing: border-box; inline-size: 28px; block-size: 28px; border-radius: 50%; color: #fff; background: #2563eb; font-size: .8rem; font-weight: 800; line-height: 1; }
.health-care-panel__summary { display: grid; gap: 3px; min-width: 0; align-self: center; }
.health-care-panel__summary strong { overflow-wrap: anywhere; font-size: .86rem; }
.health-care-panel__summary small { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; color: var(--muted); font-size: .73rem; }
.health-care-panel__source { justify-self: end; color: #475569; font-size: .7rem; }
.health-care-panel__detail { display: grid; gap: 3px; margin: 3px 0 0; padding: 9px; border-radius: 8px; color: #244055; background: #eff6f5; font-size: .76rem; }
@media (max-width: 680px) { .health-care-panel__controls { padding: 8px; } .health-care-panel__list { gap: 4px; } }
</style>
