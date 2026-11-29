<script setup lang="ts">
import { computed, defineAsyncComponent, ref, useId } from "vue";
import { Info } from "lucide-vue-next";
import type { NearbyJourney } from "./nearbyHeavyTransports";
import type { NeighborhoodFact, NeighborhoodJourneyBenchmark } from "./neighborhood/contracts";
import { getNeighborhoodFactMarker } from "./neighborhood/facts";
import { transportSectionValues } from "./neighborhood/factPresentation";
import type { JourneyPreviewRun } from "./neighborhood/journeyPreview";
import type { LonLatPoint } from "../transport-map/geo/coordinateKernel";
import type { TransportMapNetwork } from "../transport-map/contracts/network";
import type { GlobalMapPath } from "../transport-map/contracts/manifest";
import { analyzeNearbyJourneyTiming } from "./nearbyJourneyTiming";
import { useI18n } from "../../i18n";
import VerdictPanel from "./VerdictPanel.vue";

interface TransportChoice {
  id: string;
  group: "destinations" | "access";
  label: string;
  summary?: string;
  marker?: string;
  polarity?: NeighborhoodFact["polarity"];
  detail?: string;
  benchmark: NeighborhoodJourneyBenchmark;
  destination?: LonLatPoint & { id: string; label: string };
}

const props = defineProps<{
  modelValue: boolean;
  selectedId?: string;
  facts: readonly NeighborhoodFact[];
  origin?: LonLatPoint;
  originLabel?: string;
  journeyRun?: JourneyPreviewRun;
  network?: TransportMapNetwork;
  loadPaths: (layer: "core" | "bus") => Promise<GlobalMapPath[]>;
  loadDetailPaths?: (lineId: string) => Promise<GlobalMapPath[]>;
}>();
const emit = defineEmits<{
  "update:modelValue": [open: boolean];
  "update:selectedId": [id: string];
}>();

const { t } = useI18n();
const prefix = "nearbyStations.neighborhoodScore.transportFocus" as const;
const JourneyPreview = defineAsyncComponent(() => import("./NeighborhoodJourneyPreview.vue"));
const detailsId = useId();
const expandedFactId = ref<string>();
const expanded = computed({
  get: () => props.modelValue,
  set: (open: boolean) => emit("update:modelValue", open),
});

function pointFor(fact: NeighborhoodFact, journeys: readonly NearbyJourney[]): LonLatPoint | undefined {
  const station = fact.transportMapAccess?.station;
  if (station && Number.isFinite(station.lon) && Number.isFinite(station.lat)) return { lon: station.lon, lat: station.lat };
  const end = journeys[0]?.sections.findLast(section => section.toPoint)?.toPoint;
  return end && Number.isFinite(end.lon) && Number.isFinite(end.lat) ? end : undefined;
}

function factLabel(fact: NeighborhoodFact): string {
  return fact.label ?? (fact.labelKey ? t(fact.labelKey, transportSectionValues(fact, fact.labelValues, t)) : fact.id);
}

function factDetail(fact: NeighborhoodFact): string | undefined {
  if (fact.tooltip) return fact.tooltip;
  if (fact.tooltipKey) return t(fact.tooltipKey, fact.tooltipValues);
  if (fact.evidence.rule) return fact.evidence.rule;
  return fact.evidence.ruleKey ? t(fact.evidence.ruleKey, fact.evidence.ruleValues) : undefined;
}

function firstJourneyMinutes(journeys: readonly NearbyJourney[]): number | undefined {
  const journey = journeys[0];
  return journey ? Math.ceil(analyzeNearbyJourneyTiming(journey).elapsedSeconds / 60) : undefined;
}

const choices = computed<TransportChoice[]>(() => {
  const destinations = (props.journeyRun?.benchmarks ?? []).map(benchmark => {
    const point = props.journeyRun?.destinations.find(destination => destination.id === benchmark.id);
    return {
      id: benchmark.id,
      group: "destinations" as const,
      label: benchmark.label,
      summary: firstJourneyMinutes(benchmark.journeys) === undefined ? undefined
        : t("nearbyStations.neighborhoodScore.journeyPreview.minutes", { minutes: firstJourneyMinutes(benchmark.journeys)! }),
      benchmark,
      destination: point ? { ...point, label: benchmark.label } : undefined,
    };
  });

  const accessChoices = props.facts.flatMap(fact => {
    const routeJourneys = fact.travel?.routes?.map(route => route.journey) ?? [];
    const journeys = routeJourneys.length ? routeJourneys : fact.travel ? [fact.travel.journey] : [];
    if (!journeys.length) return [];
    const label = factLabel(fact);
    const destinationPoint = pointFor(fact, journeys);
    const benchmark: NeighborhoodJourneyBenchmark = {
      id: `access:${fact.id}`,
      label,
      stationLabel: fact.transportMapAccess?.station.name,
      journeys,
      status: "ready",
    };
    return [{
      id: benchmark.id,
      group: "access" as const,
      label,
      summary: firstJourneyMinutes(journeys) === undefined ? undefined
        : t("nearbyStations.neighborhoodScore.journeyPreview.minutes", { minutes: firstJourneyMinutes(journeys)! }),
      marker: getNeighborhoodFactMarker(fact),
      polarity: fact.polarity,
      detail: factDetail(fact),
      benchmark,
      destination: destinationPoint ? { ...destinationPoint, id: benchmark.id, label } : undefined,
    }];
  });

  return [...destinations, ...accessChoices];
});

const preferredChoice = computed(() => choices.value.find(choice => choice.group === "destinations" && choice.benchmark.journeys.length)
  ?? choices.value.find(choice => choice.benchmark.journeys.length)
  ?? choices.value[0]);
const selectedChoice = computed(() => choices.value.find(choice => choice.id === props.selectedId) ?? preferredChoice.value);
const groupedChoices = computed(() => [
  { id: "destinations", title: t(`${prefix}.destinations`), choices: choices.value.filter(choice => choice.group === "destinations") },
  { id: "access", title: t(`${prefix}.access`), choices: choices.value.filter(choice => choice.group === "access") },
].filter(group => group.choices.length));

const journeyRun = computed<JourneyPreviewRun | undefined>(() => {
  const origin = props.journeyRun?.origin ?? props.origin;
  if (!origin || !choices.value.length) return undefined;
  return {
    token: props.journeyRun?.token ?? 0,
    origin,
    destinations: choices.value.flatMap(choice => choice.destination ? [choice.destination] : []),
    benchmarks: choices.value.map(choice => choice.benchmark),
  };
});

function selectChoice(id: string): void {
  expandedFactId.value = undefined;
  emit("update:selectedId", id);
}

function toggleDetails(id: string): void {
  expandedFactId.value = expandedFactId.value === id ? undefined : id;
}
</script>

<template>
  <VerdictPanel v-model="expanded" :title="t(`${prefix}.title`)" :expand-label="t(`${prefix}.expand`)" :disabled="!choices.length">
    <template #controls>
      <nav class="transport-focus-list" :aria-label="t(`${prefix}.title`)">
        <section v-for="group in groupedChoices" :key="group.id" class="transport-focus-list__group" :aria-labelledby="`${detailsId}-${group.id}`">
          <h3 :id="`${detailsId}-${group.id}`">{{ group.title }}</h3>
          <article v-for="choice in group.choices" :key="choice.id" class="transport-focus-list__row">
            <button type="button" class="transport-focus-list__choice" :aria-pressed="selectedChoice?.id === choice.id"
              @click="selectChoice(choice.id)">
              <span v-if="choice.marker" class="transport-focus-list__marker" :data-polarity="choice.polarity">{{ choice.marker }}</span>
              <span class="transport-focus-list__label">
                <strong>{{ choice.label }}</strong>
                <small v-if="choice.summary">{{ choice.summary }}</small>
                <small v-else-if="choice.benchmark.status === 'loading'">{{ t('nearbyStations.neighborhoodScore.journeyPreview.loading', { destination: choice.label }) }}</small>
              </span>
            </button>
            <button v-if="choice.detail" type="button" class="transport-focus-list__details"
              :aria-label="t(`${prefix}.details`, { name: choice.label })" :aria-expanded="expandedFactId === choice.id"
              :aria-controls="`${detailsId}-${choice.id}`" @click="toggleDetails(choice.id)">
              <Info :size="17" aria-hidden="true" />
            </button>
            <p v-if="choice.detail && expandedFactId === choice.id" :id="`${detailsId}-${choice.id}`" class="transport-focus-list__fact-detail">
              {{ choice.detail }}
            </p>
          </article>
        </section>
      </nav>
    </template>

    <JourneyPreview v-if="journeyRun && selectedChoice" :key="journeyRun.token" :run="journeyRun"
      :origin-label="originLabel ?? ''" :network="network" :load-paths="loadPaths" :load-detail-paths="loadDetailPaths"
      :selected-destination-id="selectedChoice.id" :show-destination-selector="false" expanded
      @update:selected-destination-id="selectChoice" />
  </VerdictPanel>
</template>

<style scoped>
.transport-focus-list { min-height: 100%; padding: .75rem .45rem 1rem; color: var(--ink); }
.transport-focus-list__group + .transport-focus-list__group { margin-top: 1rem; }
.transport-focus-list__group h3 { margin: 0; padding: .45rem .65rem .55rem; color: var(--muted); font-size: .82rem; font-weight: 750; letter-spacing: .025em; }
.transport-focus-list__row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: stretch; border-bottom: 1px solid var(--border); }
.transport-focus-list__row:has(.transport-focus-list__choice[aria-pressed="true"]) { background: var(--surface-muted); }
.transport-focus-list__choice { display: flex; align-items: center; gap: .65rem; min-width: 0; min-height: 3.25rem; padding: .5rem .65rem; border: 0; border-inline-start: 3px solid transparent; background: transparent; color: inherit; text-align: left; cursor: pointer; }
.transport-focus-list__choice[aria-pressed="true"] { border-inline-start-color: var(--idfm-blue); }
.transport-focus-list__choice:focus-visible, .transport-focus-list__details:focus-visible { outline: 2px solid var(--idfm-blue); outline-offset: -2px; }
.transport-focus-list__marker { display: grid; place-items: center; flex: 0 0 1.85rem; min-height: 1.85rem; border: 1px solid var(--border); border-radius: 9px; background: var(--surface); font-size: .8rem; font-weight: 800; }
.transport-focus-list__marker[data-polarity="positive"] { color: var(--success, #176348); }
.transport-focus-list__marker[data-polarity="negative"] { color: var(--danger, #b42318); }
.transport-focus-list__label { display: grid; gap: .2rem; min-width: 0; overflow-wrap: anywhere; }
.transport-focus-list__label strong { font-size: .86rem; line-height: 1.3; }
.transport-focus-list__label small { color: var(--muted); font-size: .78rem; font-variant-numeric: tabular-nums; }
.transport-focus-list__details { display: grid; place-items: center; align-self: center; width: 2.6rem; height: 2.6rem; margin-inline-end: .35rem; border: 0; border-radius: 8px; background: transparent; color: var(--muted); cursor: pointer; }
.transport-focus-list__details:hover, .transport-focus-list__details[aria-expanded="true"] { background: var(--surface-soft); color: var(--ink); }
.transport-focus-list__fact-detail { grid-column: 1 / -1; margin: 0; padding: .3rem .75rem .75rem 3.2rem; color: var(--muted); font-size: .81rem; line-height: 1.45; }
</style>
