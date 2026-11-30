<script setup lang="ts">
import { summarizeComparisonGreen } from "./neighborhoodComparisonRules";
import { computed, defineAsyncComponent, ref, shallowRef, watch } from "vue";
import { useI18n, type TranslationKey } from "../../../i18n";
import type { TransportMapNetwork } from "../../transport-map/contracts/network";
import type { GlobalMapPath } from "../../transport-map/contracts/manifest";
import { aggregateComparisonScopeTransport, comparisonScope, perSquareKilometer, type CityPlaceInventory } from "./aggregate";
import { useCityEconomicActivity } from "./useCityEconomicActivity";
import { fetchComparisonGeography, fetchComparisonGreenSnapshot, fetchComparisonPlaces } from "./api";
import { comparisonOriginKey, type ComparisonGreen, type NeighborhoodComparisonGeography, type VerdictScopeData } from "./types";

const props = defineProps<{
  origin?: { lat: number; lon: number; code?: string };
  scope: "neighborhood" | "rest";
  network?: TransportMapNetwork;
  transportReady: boolean;
  transportError?: boolean;
  loadRailPaths?: (lineId: string) => Promise<GlobalMapPath[]>;
}>();
const emit = defineEmits<{ "report-state": [data: VerdictScopeData] }>();
const { t, n } = useI18n();
const RestOfCityComparison = defineAsyncComponent(() => import("./RestOfCityComparison.vue"));
const geography = shallowRef<NeighborhoodComparisonGeography>();
const places = shallowRef<CityPlaceInventory>();
const { aggregateAsync } = useCityEconomicActivity();
const placesDate = shallowRef<string>();
const green = shallowRef<Record<string, ComparisonGreen>>();
const greenMap = shallowRef<VerdictScopeData["greenMap"]>();
const canopyCoverage = shallowRef<VerdictScopeData["canopyCoverage"]>();
const placesStatus = ref<"loading" | "ready" | "error">("loading");
const greenStatus = ref<"loading" | "ready" | "error" | "unavailable">("loading");
const loading = shallowRef(false);
const boundary = shallowRef(false);

watch(() => [props.origin?.lat, props.origin?.lon, props.origin?.code] as const, async (_, __, onCleanup) => {
  const origin = props.origin;
  geography.value = places.value = placesDate.value = green.value = undefined;
  greenMap.value = canopyCoverage.value = undefined;
  placesStatus.value = greenStatus.value = "loading";
  boundary.value = false;
  loading.value = Boolean(origin);
  if (!origin) return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const signal = controller.signal;
  try {
    const data = await fetchComparisonGeography(origin, signal);
    signal.throwIfAborted();
    geography.value = data;
    await Promise.allSettled([
      fetchComparisonPlaces(data.commune.code)
        .then(async ({ city, manifest }) => {
          const value = await aggregateAsync(data.neighborhoods, city.places, signal);
          if (!signal.aborted) {
            places.value = value;
            placesDate.value = manifest.generatedAt;
            placesStatus.value = "ready";
          }
        }).catch(() => { if (!signal.aborted) placesStatus.value = "error"; }),
      fetchComparisonGreenSnapshot(data.commune.code, data.generatedAt, signal)
        .then(value => {
          if (!signal.aborted) {
            green.value = value.neighborhoods;
            greenMap.value = value.greenMap;
            canopyCoverage.value = value.canopyCoverage;
            greenStatus.value = value.neighborhoods ? "ready" : "unavailable";
          }
        }).catch(() => { if (!signal.aborted) greenStatus.value = "error"; }),
    ]);
  } catch (error) {
    if (!signal.aborted) boundary.value = error instanceof Error && error.message === "409";
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}, { immediate: true });

watch([loading, boundary, geography, places, placesDate, green, greenMap, canopyCoverage], () => {
  emit("report-state", {
    originKey: comparisonOriginKey(props.origin),
    loading: loading.value,
    boundary: boundary.value,
    geography: geography.value,
    places: places.value,
    placesDate: placesDate.value,
    green: green.value,
    greenMap: greenMap.value,
    canopyCoverage: canopyCoverage.value,
  });
}, { immediate: true });

const neighborhoods = computed(() => comparisonScope(geography.value?.neighborhoods ?? [], geography.value?.selectedCode, props.scope));
const area = computed(() => neighborhoods.value.reduce((sum, item) => sum + item.areaM2, 0));
const transport = computed(() => props.transportReady && props.network && neighborhoods.value.length
  ? aggregateComparisonScopeTransport(neighborhoods.value, props.network) : undefined);
const counts = computed(() => {
  const inventory = places.value;
  if (!inventory || !neighborhoods.value.length) return undefined;
  return neighborhoods.value.reduce((total, item) => {
    const row = inventory.counts[item.codeIris];
    return { commerce: total.commerce + (row?.commerce ?? 0), economic: total.economic + (row?.economic ?? 0) };
  }, { commerce: 0, economic: 0 });
});
const greenTotals = computed(() => summarizeComparisonGreen(neighborhoods.value.map(item => green.value?.[item.codeIris])));
const format = (value: number) => n(value, { maximumFractionDigits: 1 });
function density(count: number) {
  const value = perSquareKilometer(count, area.value);
  return value === undefined ? "" : t("nearbyStations.comparison.perKm2", { value: format(value) });
}
const sections = computed<{ title: TranslationKey; details: string[] }[]>(() => [
  { title: "nearbyStations.comparison.commerce", details: counts.value ? [t("nearbyStations.comparison.scopeInventory", { count: n(counts.value.commerce), density: density(counts.value.commerce) })] : [] },
  { title: "nearbyStations.comparison.economic", details: counts.value ? [t("nearbyStations.comparison.scopeInventory", { count: n(counts.value.economic), density: density(counts.value.economic) })] : [] },
  { title: "nearbyStations.comparison.green", details: [
    ...(greenTotals.value?.canopy !== undefined ? [t("nearbyStations.comparison.scopeCanopy", { percent: format(greenTotals.value.canopy) })] : []),
    ...(greenTotals.value?.parks !== undefined && area.value > 0 ? [t("nearbyStations.comparison.scopeParks", { hectares: format(greenTotals.value.parks / 10000), percent: format(100 * greenTotals.value.parks / area.value) })] : []),
  ] },
  { title: "nearbyStations.comparison.transport", details: transport.value ? [
    t("nearbyStations.comparison.transportDetail", { stations: n(transport.value.stationCount), lines: n(transport.value.lineCount) }),
    density(transport.value.stationCount),
  ] : [] },
]);
</script>

<template>
  <section class="verdict-scope" :aria-label="t('nearbyStations.comparison.title')" data-testid="verdict-scope-comparison">
    <p v-if="loading && !neighborhoods.length" role="status">{{ t('nearbyStations.comparison.loading') }}</p>
    <p v-else-if="!neighborhoods.length" role="status">{{ t(geography && !geography.selectedCode ? 'nearbyStations.comparison.scopeBoundary' : scope === 'rest' && geography?.selectedCode ? 'nearbyStations.comparison.scopeNoRest' : 'nearbyStations.comparison.unavailable') }}</p>
    <template v-else>
      <p class="verdict-scope__area">{{ scope === 'neighborhood' ? neighborhoods[0]?.name : geography?.commune.name }} · {{ format(area / 1_000_000) }} km²</p>
      <div v-if="scope !== 'rest'" class="verdict-scope__cards">
        <article v-for="section in sections" :key="section.title">
          <h3>{{ t(section.title) }}</h3>
          <p v-for="detail in section.details" :key="detail">{{ detail }}</p>
          <p v-if="!section.details.length">{{ t(loading ? 'nearbyStations.comparison.loadingValue' : 'nearbyStations.comparison.unavailable') }}</p>
        </article>
      </div>
      <RestOfCityComparison v-else-if="geography" :origin="origin" :geography="geography" :places="places" :places-date="placesDate" :places-status="placesStatus"
        :economic-places="places?.economicPlacesByNeighborhood"
        :green="green" :green-status="greenStatus" :green-map="greenMap" :canopy-coverage="canopyCoverage"
        :network="network" :transport-ready="transportReady" :transport-error="transportError" :load-rail-paths="loadRailPaths" />
    </template>
  </section>
</template>

<style scoped>
.verdict-scope { margin-block: 1rem; }
.verdict-scope__area { color: var(--muted); }
.verdict-scope__cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr)); gap: .75rem; }
article { padding: .875rem; background: var(--surface-soft); border-radius: .75rem; }
h3, p { margin: 0 0 .3rem; }
</style>
