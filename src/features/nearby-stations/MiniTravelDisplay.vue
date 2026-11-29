<script setup lang="ts">
import { computed, shallowRef } from "vue";
import { ArrowLeftRight, Footprints } from "lucide-vue-next";
import LineIconBadge from "../../components/LineIconBadge.vue";
import { useI18n } from "../../i18n";
import { createLinePresentation, transitFamilyToMode } from "../../services/linePresentation";
import type { TransitFamily } from "../../types/transit";
import type { NearbyJourney, NearbyJourneySection } from "./nearbyHeavyTransports";
import {
  isNearbyJourneyTransitSection,
  isNearbyJourneyWalkingSection,
} from "./nearbyJourneyTiming";

const props = defineProps<{
  journey: NearbyJourney;
  hideTransitDuration?: boolean;
  compactPdf?: boolean;
}>();

const { t } = useI18n();
const selected = shallowRef<NearbyJourneySection>();

const displaySections = computed(() => {
  const display: NearbyJourneySection[] = [];
  for (const section of props.journey.sections) {
    if (!isNearbyJourneyTransitSection(section) && !isNearbyJourneyWalkingSection(section) && section.transferDurationSource !== "gtfs-minimum") continue;
    const previous = display.at(-1);
    if (previous?.finalLineAccess && section.finalLineAccess && isNearbyJourneyWalkingSection(previous) && isNearbyJourneyWalkingSection(section)
      && !previous.transferDurationSource && !section.transferDurationSource) {
      previous.durationSeconds += section.durationSeconds;
      previous.timingSource = previous.timingSource === "estimated" || section.timingSource === "estimated" ? "estimated" : "schedule";
      previous.toName = section.toName; previous.toStopPointId = section.toStopPointId;
    } else display.push({ ...section });
  }
  return display;
});

const activeLeg = computed(() => displaySections.value.find(section => section === selected.value));
const stopLabel = computed(() => {
  const count = activeLeg.value?.stopCount;
  return count === undefined ? t("nearbyStations.neighborhoodScore.miniTravel.unknownStops")
    : t(count === 1 ? "nearbyStations.neighborhoodScore.miniTravel.oneStop" : "nearbyStations.neighborhoodScore.miniTravel.stopCount", { count });
});

function toggleLeg(section: NearbyJourneySection, event: MouseEvent) {
  if (props.compactPdf) return;
  event.stopPropagation();
  const mouse = "pointerType" in event && event.pointerType === "mouse";
  selected.value = selected.value === section && !mouse ? undefined : section;
}

const journeyLabel = computed(() => displaySections.value.map((section) =>
  section.transferDurationSource === "gtfs-minimum" ? t("nearbyStations.neighborhoodScore.gtfsTransferLabel") : isNearbyJourneyWalkingSection(section)
    ? t("nearbyStations.neighborhoodScore.miniTravel.walking")
    : section.lineCode || section.lineAliases?.[0] || section.lineId || t("nearbyStations.neighborhoodScore.miniTravel.transport"),
).join(" → "));
const summary = computed(() => ({
  total: Math.ceil((props.journey.durationSeconds ?? props.journey.sections.reduce((sum, section) => sum + section.durationSeconds, 0)) / 60),
  walking: Math.ceil(props.journey.sections.filter(isNearbyJourneyWalkingSection).reduce((sum, section) => sum + section.durationSeconds, 0) / 60),
  waiting: Math.ceil(props.journey.sections.filter(section => section.type === "waiting").reduce((sum, section) => sum + section.durationSeconds, 0) / 60),
  transfers: props.journey.transferCount ?? Math.max(0, props.journey.sections.filter(isNearbyJourneyTransitSection).length - 1),
}));
const referenceDate = computed(() => props.journey.departureDateTime?.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2}).*$/u, "$3/$2/$1 $4:$5") ?? "—");
const boardingStop = computed(() => props.journey.sections.find(isNearbyJourneyTransitSection)?.fromName);
const minimumTransferSeconds = computed(() => props.journey.sections.filter(section => section.transferDurationSource === "gtfs-minimum").reduce((sum, section) => sum + section.durationSeconds, 0));
const finalAccess = computed(() => {
  const sections = props.journey.sections.filter(section => section.finalLineAccess);
  if (!sections.length) return undefined;
  const status = sections.some(section => section.finalLineAccess!.status === "incomplete") ? "incomplete"
    : sections.some(section => section.finalLineAccess!.status === "estimated") ? "estimated" : "documented";
  const ids = new Set(sections.flatMap(section => section.finalLineAccess?.entranceIds ?? []));
  const names = [...new Set(sections.flatMap(section => [
    ids.has(section.fromStopPointId ?? "") ? section.fromName : undefined,
    ids.has(section.toStopPointId ?? "") ? section.toName : undefined,
  ]).filter((name): name is string => Boolean(name)))];
  return { status, entrances: names.join(" → ") || "—" };
});
const sameLineChanges = computed(() => {
  const changes: Array<{ section: NearbyJourneySection; line: string; station: string; from?: string; to?: string; waitingSeconds: number }> = [];
  let preceding: NearbyJourneySection | undefined, waitingSeconds = 0;
  for (const section of props.journey.sections) {
    if (section.type === "waiting") waitingSeconds += section.durationSeconds;
    if (!isNearbyJourneyTransitSection(section)) continue;
    const sameLine = preceding?.lineId && section.lineId
      ? preceding.lineId === section.lineId
      : Boolean(preceding?.lineCode && preceding.lineCode === section.lineCode && preceding.lineMode === section.lineMode);
    const sameStation = Boolean(preceding?.toStopAreaId && preceding.toStopAreaId === section.fromStopAreaId)
      || Boolean(preceding?.toStopPointId && preceding.toStopPointId === section.fromStopPointId);
    const station = section.fromName ?? preceding?.toName;
    if (sameLine && sameStation && station && preceding?.vehicleJourneyId && section.vehicleJourneyId
      && preceding.vehicleJourneyId !== section.vehicleJourneyId) {
      changes.push({ section, station, line: section.lineCode ?? section.lineId!,
        from: preceding.mission ?? preceding.direction, to: section.mission ?? section.direction, waitingSeconds });
    }
    preceding = section; waitingSeconds = 0;
  }
  return changes;
});
function formatTransferDuration(seconds: number): string {
  return t("nearbyStations.neighborhoodScore.gtfsTransferDuration", { minutes: Math.floor(seconds / 60), seconds: Math.round(seconds % 60).toString().padStart(2, "0") });
}

function sectionFamily(section: NearbyJourneySection): TransitFamily {
  if (section.lineMode === "METRO") return "METRO";
  if (section.lineMode === "RER") return "RER";
  if (section.lineMode === "TRAM") return "TRAM";
  if (section.lineMode === "CABLE") return "CABLE";
  if (section.lineMode === "TRAIN" || section.lineMode === "TRANSILIEN") return "TRANSILIEN";
  if (section.lineMode === "NOCTILIEN") return "NOCTILIEN";
  return "BUS";
}

function sectionBadge(section: NearbyJourneySection) {
  const family = sectionFamily(section);
  const identity = section.lineId ?? section.lineCode ?? section.lineAliases?.[0];
  const presentation = createLinePresentation({
    id: identity,
    code: section.lineCode,
    family,
    mode: transitFamilyToMode(family),
    ref: identity,
    shortName: section.lineCode,
    color: section.lineColor,
    textColor: section.lineTextColor,
  });
  return {
    id: identity,
    ref: identity,
    label: section.lineCode || section.lineAliases?.[0] || "?",
    family,
    mode: transitFamilyToMode(family),
    ...presentation,
  };
}

function formatDuration(seconds: number, walking = false): string {
  const minutes = Math.max(1, walking ? Math.ceil(seconds / 60) : Math.round(seconds / 60));
  return minutes >= 60
    ? t("nearbyStations.travel.hoursMinutes", { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
    : t("nearbyStations.travel.minutes", { minutes });
}
</script>

<template>
  <div
    v-if="displaySections.length"
    class="mini-travel-display"
    :class="{ 'mini-travel-display--pdf': compactPdf }"
    role="list"
    :aria-label="t('nearbyStations.neighborhoodScore.miniTravel.aria', { lines: journeyLabel })"
  >
    <template v-for="(section, index) in displaySections" :key="`${index}:${section.lineId ?? section.lineCode ?? section.type ?? 'walk'}`">
      <span v-if="index" class="mini-travel-display__separator" aria-hidden="true" />
      <span class="mini-travel-display__leg" role="listitem">
        <ArrowLeftRight
          v-if="journey.source === 'gtfs' && sameLineChanges.some(change => change.section === section)"
          :size="14"
          :aria-label="t('nearbyStations.neighborhoodScore.gtfsTrainChange')"
        />
        <component
          v-if="isNearbyJourneyTransitSection(section)"
          :is="compactPdf ? 'span' : 'button'"
          :type="compactPdf ? undefined : 'button'"
          :aria-expanded="compactPdf ? undefined : activeLeg === section"
          class="mini-travel-display__line"
          @pointerenter="!compactPdf && $event.pointerType === 'mouse' && (selected = section)"
          @pointerleave="$event.pointerType === 'mouse' && selected === section && (selected = undefined)"
          @click="toggleLeg(section, $event)"
          @keydown.esc.stop="selected = undefined"
          @blur="selected === section && (selected = undefined)"
        >
          <LineIconBadge :line="sectionBadge(section)" compact eager />
        </component>
        <ArrowLeftRight v-else-if="section.transferDurationSource === 'gtfs-minimum'" :size="14" :aria-label="t('nearbyStations.neighborhoodScore.gtfsTransferLabel')" />
        <Footprints v-else :size="14" aria-hidden="true" />
        <small v-if="!props.hideTransitDuration || !isNearbyJourneyTransitSection(section)">
          <template v-if="section.timingSource === 'estimated' && isNearbyJourneyWalkingSection(section)">≈ </template>{{ section.transferDurationSource === "gtfs-minimum" || section.finalLineAccess ? formatTransferDuration(section.durationSeconds) : formatDuration(section.durationSeconds, isNearbyJourneyWalkingSection(section)) }}
        </small>
      </span>
    </template>
  </div>
  <div v-if="!compactPdf && activeLeg" class="mini-travel-display__route" aria-live="polite">
    <strong>{{ activeLeg.fromName || activeLeg.stopNames?.[0] || '—' }}</strong>
    <span class="mini-travel-display__track">{{ stopLabel }}</span>
    <strong>{{ activeLeg.toName || activeLeg.stopNames?.at(-1) || '—' }}</strong>
  </div>
  <p v-if="!compactPdf && journey.source === 'gtfs'" class="mini-travel-display__summary">
    {{ t("nearbyStations.neighborhoodScore.gtfsJourneyDate", { date: referenceDate, version: journey.datasetVersion ?? "—" }) }}<br>
    {{ t("nearbyStations.neighborhoodScore.gtfsJourneySummary", summary) }}
    <template v-if="boardingStop"><br>{{ t("nearbyStations.neighborhoodScore.gtfsBoardingStop", { station: boardingStop }) }}</template>
    <span v-if="journey.status === 'partial'"> · {{ t("nearbyStations.neighborhoodScore.gtfsJourneyPartial") }}</span>
    <template v-if="minimumTransferSeconds"><br>{{ t("nearbyStations.neighborhoodScore.gtfsTransferMinimum", { duration: formatTransferDuration(minimumTransferSeconds) }) }}</template>
    <template v-if="finalAccess"><br>{{ t(finalAccess.status === 'documented'
      ? "nearbyStations.neighborhoodScore.finalAccessDocumented" : finalAccess.status === 'estimated'
        ? "nearbyStations.neighborhoodScore.finalAccessEstimated" : "nearbyStations.neighborhoodScore.finalAccessIncomplete", finalAccess) }}</template>
    <template v-for="(change, index) in sameLineChanges" :key="index">
      <br>{{ t("nearbyStations.neighborhoodScore.gtfsSameLineChange", { line: change.line, station: change.station, duration: formatTransferDuration(change.waitingSeconds) }) }}
      <template v-if="change.from && change.to && change.from !== change.to"> {{ t("nearbyStations.neighborhoodScore.gtfsMissionChange", { from: change.from, to: change.to }) }}</template>
    </template>
  </p>
</template>

<style scoped>
.mini-travel-display__line { display: inline-flex; align-items: center; }
button.mini-travel-display__line { border: 0; padding: 0; background: transparent; border-radius: 4px; cursor: pointer; }
.mini-travel-display__route { display: grid; grid-template-columns: minmax(0, 1fr) minmax(4rem, auto) minmax(0, 1fr); gap: 8px; align-items: center; max-width: 32rem; margin: .35rem 0; padding: .5rem; border: 1px solid var(--border); border-radius: 8px; font-size: .75rem; overflow-wrap: anywhere; }
.mini-travel-display__route strong:last-child { text-align: right; }
.mini-travel-display__track { display: grid; gap: 3px; text-align: center; }
.mini-travel-display__track::before { content: ""; height: 2px; border-radius: 2px; background: currentColor; }
.mini-travel-display__summary { font-size: .75rem; margin: .5rem 0; }
.mini-travel-display { align-items: center; display: flex; gap: 6px; max-width: 100%; margin: 9px 0 2px; overflow-x: auto; padding: 2px 0 3px; scrollbar-width: thin; }
.mini-travel-display__leg { align-items: center; color: #475569; display: inline-flex; flex: 0 0 auto; gap: 3px; min-width: max-content; }
.mini-travel-display__leg small { font-size: .63rem; font-variant-numeric: tabular-nums; font-weight: 850; white-space: nowrap; }
.mini-travel-display__separator { background: rgba(100,116,139,.42); display: inline-block; flex: 0 0 12px; height: 1px; min-width: 12px; }
.mini-travel-display :deep(.line-icon-badge) { height: 24px; min-width: 27px; }
.mini-travel-display :deep(.line-icon-badge--compact) { height: 24px; }
.mini-travel-display :deep(.line-icon-badge--compact img) { max-height: 24px; max-width: 42px; }
.mini-travel-display :deep(.line-icon-badge__fallback) { min-height: 20px; min-width: 24px; padding: 2px 4px; }
.mini-travel-display :deep(.line-icon-badge__label) { font-size: .6rem; }
.mini-travel-display--pdf { flex-wrap: wrap; gap: 4px; margin: 2px 0; overflow: visible; padding: 0; }
.mini-travel-display--pdf :deep(.line-icon-badge--compact) { height: 18px; min-width: 20px; }
.mini-travel-display--pdf :deep(.line-icon-badge--compact img) { max-height: 18px; max-width: 34px; }
.mini-travel-display--pdf .mini-travel-display__separator { flex-basis: 6px; min-width: 6px; }
.mini-travel-display--pdf .mini-travel-display__leg small { font-size: 9px; }
</style>
