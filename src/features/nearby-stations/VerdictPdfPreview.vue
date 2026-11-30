<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Component } from "vue";
import { Briefcase, Building2, Map as MapIcon, MapPin, ShoppingBag, TrainFront, TreePine } from "lucide-vue-next";
import { translate } from "../../i18n";
import { pdfLabel, pdfNumber, withVerdictPdfContents, verdictPdfAccessPageSize, type PdfLabel, type VerdictPdfGroup, type VerdictPdfPage, type VerdictPdfReport } from "./verdictPdfReport";
import type { VerdictPdfEmploymentHub, VerdictPdfGreenAccess } from "./verdictPdfAccessModels";
import type { HealthCareAccess } from "./healthCareModel";
import { healthCareDurationSeconds } from "./healthCareModel";
import { employmentRouteColors } from "./verdictPdfAccessModels";
import { healthAccessRouteSegments, reliableJourneyGeometry } from "./accessRouteGeometry";
import { isNearbyJourneyWalkingSection } from "./nearbyJourneyTiming";
import type { DvfYearlyPrice } from "../../services/real-estate/compiledRealEstate";
import MiniTravelDisplay from "./MiniTravelDisplay.vue";
import VerdictPdfMap from "./VerdictPdfMap.vue";
import HealthCareMap from "./HealthCareMap.vue";

const props = defineProps<{ report: VerdictPdfReport; preview?: boolean }>();
const root = ref<HTMLElement>();
const scale = ref(1);
const fittedPages = ref<VerdictPdfPage[]>();
const pages = computed(() => fittedPages.value ?? props.report.pages);
const layoutError = ref(false);
const locale = computed(() => props.report.locale);
const p = (key: PdfLabel, values?: Parameters<typeof pdfLabel>[2]) => pdfLabel(locale.value, key, values);
const noValue = computed(() => translate(locale.value, "nearbyStations.neighborhoodScore.pdfScoreUnavailable"));
let observer: ResizeObserver | undefined;
let fitVersion = 0;
const mapPages = new Map<string, { waitUntilReady: () => Promise<void> }>();

function setMapPageRef(id: string, instance: unknown): void {
  if (instance && typeof instance === "object" && "waitUntilReady" in instance) {
    mapPages.set(id, instance as { waitUntilReady: () => Promise<void> });
  } else mapPages.delete(id);
}

function groups(page: VerdictPdfPage): VerdictPdfGroup[] {
  return "groups" in page ? page.groups : [];
}

function metricValue(value?: number, unit?: string): string {
  if (value === undefined || !Number.isFinite(value)) return noValue.value;
  return `${pdfNumber(locale.value, value)}${unit ? ` ${unit}` : ""}`;
}

const metricIcons: Record<string, Component> = {
  area: MapIcon,
  areas: MapPin,
  shops: ShoppingBag,
  businesses: Briefcase,
  stations: TrainFront,
  parks: TreePine,
};

type AccessListPage = Extract<VerdictPdfPage, { kind: "access-list" }>;
function pageRows<T>(items: readonly T[], page: AccessListPage): readonly T[] {
  const pageSize = verdictPdfAccessPageSize(page.accessFor);
  return items.slice((page.accessPage - 1) * pageSize, page.accessPage * pageSize);
}
function greenRows(page: AccessListPage): readonly VerdictPdfGreenAccess[] { return pageRows(props.report.mapContext.greenAccesses, page); }
function healthRows(page: AccessListPage): readonly HealthCareAccess[] { return pageRows(props.report.mapContext.healthAccesses, page); }
function employmentRows(page: AccessListPage): readonly VerdictPdfEmploymentHub[] { return pageRows(props.report.mapContext.employmentHubs, page); }
function healthHasCoordinates(access: HealthCareAccess): boolean {
  return Number.isFinite(access.lon) && Number.isFinite(access.lat);
}
function healthHasRoute(access: HealthCareAccess): boolean {
  return healthAccessRouteSegments(access).length > 0;
}
function greenHasRoute(access: VerdictPdfGreenAccess): boolean {
  if (access.walking?.route?.provider !== "straight-line" && (access.walking?.route?.coordinates.length ?? 0) > 1) return true;
  return Boolean(access.transit?.journey.sections.some(section => reliableJourneyGeometry(access.transit!.journey, section)));
}
function minutesLabel(seconds: number | undefined, estimated = false): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return p("accessNoDuration");
  const minutes = pdfNumber(locale.value, Math.ceil(seconds / 60));
  return `${estimated ? "≈ " : ""}${minutes} min${estimated ? ` · ${p("accessEstimated")}` : ` · ${p("accessMeasured")}`}`;
}
function healthMinutes(access: HealthCareAccess): string {
  const seconds = healthCareDurationSeconds(access);
  return minutesLabel(seconds, access.estimated);
}
function healthKind(access: HealthCareAccess): string {
  const kind = translate(locale.value, access.kind === "pharmacy"
    ? "nearbyStations.neighborhoodScore.healthMap.pharmacy" : "nearbyStations.neighborhoodScore.healthMap.hospital");
  const mode = translate(locale.value, access.mode === "transit"
    ? "nearbyStations.neighborhoodScore.healthMap.transit" : "nearbyStations.neighborhoodScore.healthMap.walking");
  return translate(locale.value, "nearbyStations.neighborhoodScore.pdfReport.healthAccessKind", { kind, mode });
}
function employmentMinutes(seconds: number | undefined, key: PdfLabel): string | undefined {
  return seconds === undefined || !Number.isFinite(seconds)
    ? undefined : p(key, { minutes: pdfNumber(locale.value, Math.ceil(seconds / 60)) });
}
const realEstate = computed(() => props.report.mapContext.realEstate);
const priceComparison = computed(() => realEstate.value?.localComparison);
const comparisonScale = computed(() => Math.max(priceComparison.value?.nearbyMedianPriceM2 ?? 0,
  priceComparison.value?.remainderMedianPriceM2 ?? 0, 1));
const annualValues = computed(() => [...(realEstate.value?.annualHistory.values ?? [])].sort((a, b) => a.year - b.year));
const annualPriceGraph = computed(() => createAnnualPriceGraph(annualValues.value));
const annualSalesBars = computed(() => createAnnualSalesBars(annualValues.value));
const realEstateScopeLabel = computed(() => {
  const report = realEstate.value;
  if (!report) return p("realEstateNoMap");
  if (report.coverage === "neighborhood") return report.neighborhoodName ?? p("neighborhood");
  if (report.coverage === "undivided-city") return p("realEstateScopeCity");
  return report.cityName ?? p("realEstateScopeCity");
});

function createAnnualPriceGraph(values: readonly DvfYearlyPrice[]) {
  if (!values.length) return { paths: [] as string[], dots: [] as { year: number; x: number; y: number; value: number }[] };
  const years = values.map(value => value.year);
  const minYear = Math.min(...years), maxYear = Math.max(...years);
  const prices = values.map(value => value.medianPriceM2);
  const minPrice = Math.min(...prices), maxPrice = Math.max(...prices);
  const x = (year: number) => 48 + (maxYear === minYear ? 0.5 : (year - minYear) / (maxYear - minYear)) * 520;
  const y = (price: number) => 174 - (maxPrice === minPrice ? .5 : (price - minPrice) / (maxPrice - minPrice)) * 130;
  const dots = values.map(value => ({ year: value.year, x: x(value.year), y: y(value.medianPriceM2), value: value.medianPriceM2 }));
  const paths: string[] = [];
  let segment: typeof dots = [];
  for (const dot of dots) {
    if (segment.length && dot.year !== segment.at(-1)!.year + 1) {
      if (segment.length > 1) paths.push(segment.map((point, index) => `${index ? "L" : "M"}${point.x},${point.y}`).join(" "));
      segment = [];
    }
    segment.push(dot);
  }
  if (segment.length > 1) paths.push(segment.map((point, index) => `${index ? "L" : "M"}${point.x},${point.y}`).join(" "));
  return { paths, dots };
}

function createAnnualSalesBars(values: readonly DvfYearlyPrice[]) {
  const maxSales = Math.max(1, ...values.map(value => value.transactionCount));
  const years = values.map(value => value.year);
  const minYear = Math.min(...years), maxYear = Math.max(...years);
  const x = (year: number) => 48 + (maxYear === minYear ? 0.5 : (year - minYear) / (maxYear - minYear)) * 520;
  return values.map(value => ({ year: value.year, count: value.transactionCount, x: x(value.year),
    height: value.transactionCount / maxSales * 126 }));
}

async function fitPages(): Promise<HTMLElement | undefined> {
  const version = ++fitVersion;
  fittedPages.value = props.report.pages.map(page => page.kind === "overview"
    ? { ...page, groups: page.groups.map(group => ({ ...group, items: group.items.slice(0, 4) })) }
    : page);
  await nextTick();
  await document.fonts?.ready;
  if (!root.value || version !== fitVersion) return;
  await Promise.all([...mapPages.values()].map(page => page.waitUntilReady()));
  await nextTick();
  if (version !== fitVersion) return;
  const series = new Map<string, string>();
  for (let index = 0; index < pages.value.length; index++) {
    const page = pages.value[index]!;
    const sheet = root.value?.querySelectorAll<HTMLElement>("[data-verdict-pdf-sheet]")[index];
    const body = sheet?.querySelector<HTMLElement>("[data-pdf-body]");
    const flow = body?.firstElementChild as HTMLElement | undefined;
    if (!body || !flow || flow.offsetHeight <= body.clientHeight + 1) continue;
    if (!("groups" in page)) throw new Error("Verdict PDF page overflows: " + page.id);
    const lead = page.groups.map(group => ({ ...group, items: [...group.items] }));
    const tail = page.groups.map(group => ({ ...group, items: [] as string[] }));
    while (flow.offsetHeight > body.clientHeight + 1) {
      const position = lead.findLastIndex(group => group.items.length > 0);
      if (position < 0 || lead.reduce((count, group) => count + group.items.length, 0) <= 1) {
        throw new Error("Verdict PDF item overflows: " + page.id);
      }
      tail[position]!.items.unshift(lead[position]!.items.pop()!);
      const updated = [...pages.value];
      updated[index] = { ...page, groups: lead.filter(group => group.items.length).map(group => ({ ...group, items: [...group.items] })) };
      fittedPages.value = updated;
      await nextTick();
      if (version !== fitVersion) return;
    }
    const updated = [...pages.value];
    const continuationId = page.id + "-more";
    series.set(continuationId, series.get(page.id) ?? page.id);
    updated.splice(index + 1, 0, { id: continuationId, kind: "annex", title: page.title,
      groups: tail.filter(group => group.items.length) });
    fittedPages.value = updated;
    await nextTick();
    if (version !== fitVersion) return;
  }
  const continuationTotals = new Map<string, number>();
  for (const id of series.values()) continuationTotals.set(id, (continuationTotals.get(id) ?? 1) + 1);
  const continuationNumbers = new Map<string, number>();
  const numbered = pages.value.map(page => {
    const originalId = series.get(page.id);
    if (!originalId) return page;
    const pageNumber = (continuationNumbers.get(originalId) ?? 1) + 1;
    continuationNumbers.set(originalId, pageNumber);
    return { ...page, title: p("accessListContinuation", { title: page.title, page: pageNumber, total: continuationTotals.get(originalId) }) };
  });
  fittedPages.value = withVerdictPdfContents({ ...props.report, pages: numbered }).pages;
  await nextTick();
  if (version !== fitVersion) return;
  return root.value;
}

function updateScale(): void {
  const sheet = root.value?.querySelector<HTMLElement>("[data-verdict-pdf-sheet]");
  if (root.value && sheet?.offsetWidth) scale.value = Math.max(.1, Math.min(1, (root.value.clientWidth - 24) / sheet.offsetWidth));
}

function fitPreview(): void {
  layoutError.value = false;
  void fitPages().then(updateScale).catch(() => { layoutError.value = true; });
}

onMounted(() => {
  if (!props.preview || !root.value) return;
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(updateScale);
    observer.observe(root.value);
  }
  fitPreview();
});
watch(() => props.report, () => { if (props.preview) fitPreview(); });
onBeforeUnmount(() => { fitVersion++; observer?.disconnect(); });
defineExpose({ fitPages });
</script>

<template>
  <div ref="root" class="verdict-pdf" :class="{ 'verdict-pdf--preview': preview }" :lang="locale"
    :style="{ '--verdict-pdf-scale': scale }" :aria-hidden="preview ? undefined : true" :inert="!preview">
    <p v-if="layoutError" class="vr-layout-error" role="alert">{{ translate(locale, "nearbyStations.neighborhoodScore.exportPdfError") }}</p>
    <div v-for="(page, index) in pages" :key="page.id" class="vr-frame">
      <article class="vr-sheet" :class="`vr-sheet--${page.kind}`" :data-verdict-pdf-sheet="page.id">
        <header class="vr-header">
          <div class="vr-brand">TransportClock <span>·</span> Verdict</div>
          <p v-if="report.location" class="vr-address">{{ report.location }}</p>
        </header>

        <div class="vr-body" data-pdf-body>
          <div class="vr-flow">
            <template v-if="page.kind === 'contents'">
              <div v-if="page.contentsPage === 1" class="vr-cover">
                <h1>{{ report.title }}</h1>
                <p v-if="report.location">{{ report.location }}</p>
              </div>
              <h2>{{ page.title }}</h2>
              <ol class="vr-contents">
                <li v-for="entry in page.entries" :key="entry.page">
                  <span>{{ entry.title }}</span><b>{{ String(entry.page).padStart(2, '0') }}</b>
                </li>
              </ol>
            </template>

            <div v-else-if="page.kind === 'map' || page.kind === 'legend'" class="vr-map-flow"
              :class="{ 'vr-map-flow--legend': page.kind === 'legend' }">
              <h2>{{ page.title }}</h2>
              <p class="vr-map-subtitle">{{ page.subtitle }}</p>
              <HealthCareMap v-if="page.kind === 'map' && page.mapType === 'health-access'"
                :ref="instance => setMapPageRef(page.id, instance)" :origin="report.mapContext.origin"
                :origin-icon="report.mapContext.originIcon" :accesses="report.mapContext.healthAccesses" :options="report.options" />
              <VerdictPdfMap v-else :ref="instance => setMapPageRef(page.id, instance)" :kind="page.mapType"
                :page="page" :context="report.mapContext" :options="report.options" />
            </div>

            <template v-else>
              <h2>{{ page.title }}</h2>
              <div v-if="page.kind === 'overview'" class="vr-score-hero">
                <div>
                  <p>{{ translate(locale, "nearbyStations.neighborhoodScore.pdfScoreLabel") }}</p>
                  <strong>{{ page.score }}</strong>
                </div>
                <div>
                  <b v-if="page.band">{{ page.band }}</b>
                  <p>{{ page.coverage }}</p>
                </div>
              </div>
              <template v-else-if="page.kind === 'city'">
                <p v-if="page.city" class="vr-subtitle">{{ page.city }}</p>
                <dl class="vr-metrics">
                  <div v-for="metric in page.metrics" :key="metric.label" class="vr-metric">
                    <span class="vr-metric-icon" aria-hidden="true"><component :is="metricIcons[metric.label] ?? Building2" :size="23" :stroke-width="2.1" /></span>
                    <dd :class="{ 'vr-metric-missing': metric.value === undefined }">{{ metricValue(metric.value, metric.unit) }}</dd>
                    <dt>{{ p(metric.label) }}</dt>
                  </div>
                </dl>
              </template>
              <template v-else-if="page.kind === 'category'">
                <p class="vr-score">{{ page.score }}</p>
                <p v-if="page.warning" class="vr-notice">{{ page.warning }}</p>
                <p v-if="page.empty" class="vr-note">{{ page.empty }}</p>
                <p v-else-if="!page.groups.length" class="vr-note">{{ p("noFact") }}</p>
              </template>
              <template v-else-if="page.kind === 'access-list'">
                <p v-if="page.subtitle" class="vr-subtitle">{{ page.subtitle }}</p>
                <p v-if="page.accessFor === 'green' && !greenRows(page).length"
                  class="vr-note">{{ p("accessListEmpty") }}</p>
                <ol v-else-if="page.accessFor === 'green'" class="vr-access-list">
                  <li v-for="access in greenRows(page)" :key="access.id" class="vr-access-row">
                    <span class="vr-access-marker">{{ access.marker }}</span>
                    <div>
                      <h3>{{ access.name }}</h3>
                      <p v-if="access.walking">{{ p(access.woodlandEdgeOnly ? "accessWoodlandEdge" : "accessWalking") }} · {{ minutesLabel(access.walking.durationSeconds, access.walking.estimated) }}</p>
                      <p v-if="access.transit">{{ p("accessTransit") }} · {{ minutesLabel(access.transit.elapsedSeconds, access.transit.estimated) }}</p>
                      <MiniTravelDisplay v-if="access.transit?.journey" :journey="access.transit.journey" compact-pdf />
                      <p v-if="access.transit?.station">{{ p("accessStation", { station: access.transit.station }) }}</p>
                      <p v-if="!access.walking && !access.transit">{{ p("accessNoDuration") }}</p>
                      <p v-if="!greenHasRoute(access)">{{ p("accessNoRoute") }}</p>
                    </div>
                  </li>
                </ol>
                <p v-if="page.accessFor === 'health' && !healthRows(page).length"
                  class="vr-note">{{ p("accessListEmpty") }}</p>
                <ol v-else-if="page.accessFor === 'health'" class="vr-access-list">
                  <li v-for="access in healthRows(page)" :key="`${access.id}:${access.mode}`" class="vr-access-row">
                    <span class="vr-access-marker">{{ access.marker }}</span>
                    <div>
                      <h3>{{ access.name }}</h3>
                      <p>{{ healthKind(access) }} · {{ healthMinutes(access) }}</p>
                      <MiniTravelDisplay v-if="access.journey" :journey="access.journey" compact-pdf />
                      <p v-else-if="access.lines?.length">{{ p("healthAccessLines", { lines: access.lines.join(" · ") }) }}</p>
                      <p v-if="access.station">{{ p("healthAccessStation", { station: access.station }) }}</p>
                      <p v-if="!healthHasCoordinates(access)">{{ p("healthAccessCoordinatesUnavailable") }}</p>
                      <p v-else-if="!healthHasRoute(access)">{{ p("healthAccessTraceUnavailable") }}</p>
                    </div>
                  </li>
                </ol>
                <p v-if="page.accessFor === 'employment' && !employmentRows(page).length"
                  class="vr-note">{{ p("accessListEmpty") }}</p>
                <ol v-else-if="page.accessFor === 'employment'" class="vr-access-list">
                  <li v-for="hub in employmentRows(page)" :key="hub.id" class="vr-access-row">
                    <span class="vr-access-marker" :style="{ background: employmentRouteColors[(hub.marker - 1) % employmentRouteColors.length] }">{{ hub.marker }}</span>
                    <div>
                      <h3>{{ hub.name }}</h3>
                      <p v-if="hub.status === 'unavailable'">{{ hub.reason || p("employmentHubUnavailable") }}</p>
                      <template v-else>
                        <p v-if="employmentMinutes(hub.durationSeconds, 'employmentHubDuration')">{{ employmentMinutes(hub.durationSeconds, "employmentHubDuration") }}</p>
                        <p v-if="employmentMinutes(hub.elapsedSeconds, 'employmentHubElapsed')">{{ employmentMinutes(hub.elapsedSeconds, "employmentHubElapsed") }}</p>
                        <p v-if="hub.initialWaitSeconds">{{ p("employmentHubWaiting", { minutes: pdfNumber(locale, Math.ceil(hub.initialWaitSeconds / 60)) }) }}</p>
                        <p v-if="hub.walkingSeconds">{{ p("employmentHubWalking", { minutes: pdfNumber(locale, Math.ceil(hub.walkingSeconds / 60)) }) }}</p>
                        <p v-if="hub.transfers !== undefined">{{ p("employmentHubTransfers", { count: pdfNumber(locale, hub.transfers) }) }}</p>
                        <p v-if="hub.station">{{ p("accessStation", { station: hub.station }) }}</p>
                        <MiniTravelDisplay v-if="hub.journey" :journey="hub.journey" compact-pdf />
                        <p v-if="hub.stops.length">{{ p("employmentHubStations", { stops: hub.stops.join(" → ") }) }}</p>
                      </template>
                    </div>
                  </li>
                </ol>
              </template>
              <template v-else-if="page.kind === 'real-estate-charts'">
                <p v-if="page.subtitle" class="vr-subtitle">{{ page.subtitle }}</p>
                <p v-if="!realEstate || realEstate.status === 'missing' || realEstate.status === 'error'" class="vr-notice">
                  {{ p("realEstateNoMap") }}
                </p>
                <div v-if="realEstate" class="vr-estate-report">
                  <dl class="vr-estate-summary">
                    <div><dt>{{ p("realEstatePricePerSquareMeter") }}</dt><dd>{{ metricValue(realEstate.medianPriceM2, "€/m²") }}</dd></div>
                    <div><dt>{{ p("realEstateMean") }}</dt><dd>{{ metricValue(realEstate.meanPriceM2, "€/m²") }}</dd></div>
                    <div><dt>{{ p("realEstateTransactions") }}</dt><dd>{{ realEstate.transactionCount === undefined ? noValue : pdfNumber(locale, realEstate.transactionCount) }}</dd></div>
                  </dl>
                  <section class="vr-estate-panel">
                    <h3>{{ p("realEstateLocalComparison") }}</h3>
                    <p v-if="priceComparison">{{ p("realEstateScopeLocal", { radius: pdfNumber(locale, realEstate.localRadiusMeters) }) }} · {{ realEstate.neighborhoodName }}</p>
                    <p v-else class="vr-note">{{ p("realEstateLocalUnavailable") }}</p>
                    <div v-if="priceComparison" class="vr-estate-comparison">
                      <div><span>{{ p("realEstateLocal") }}</span><b>{{ metricValue(priceComparison.nearbyMedianPriceM2, "€/m²") }}</b><i><em :style="{ width: `${priceComparison.nearbyMedianPriceM2 / comparisonScale * 100}%` }" /></i><small>{{ p("realEstateTransactions") }} · {{ pdfNumber(locale, priceComparison.nearbyTransactionCount) }}</small></div>
                      <div><span>{{ p("realEstateRemainder") }}</span><b>{{ metricValue(priceComparison.remainderMedianPriceM2, "€/m²") }}</b><i><em :style="{ width: `${priceComparison.remainderMedianPriceM2 / comparisonScale * 100}%` }" /></i><small>{{ p("realEstateTransactions") }} · {{ pdfNumber(locale, priceComparison.remainderTransactionCount) }}</small></div>
                    </div>
                  </section>
                  <section class="vr-estate-panel">
                    <h3>{{ p("realEstateAnnual") }}</h3>
                    <p>{{ realEstate.annualHistory.scope === "city" ? p("realEstateAnnualFallback") : realEstateScopeLabel }} · {{ realEstate.referencePeriod ?? noValue }}</p>
                    <p v-if="!annualValues.length" class="vr-note">{{ p("realEstateNoAnnual") }}</p>
                    <template v-else>
                      <svg class="vr-estate-chart" viewBox="0 0 620 212" role="img" :aria-label="p('realEstateAnnual')">
                        <line x1="48" y1="44" x2="48" y2="178" /><line x1="48" y1="178" x2="574" y2="178" />
                        <path v-for="(path, pathIndex) in annualPriceGraph.paths" :key="pathIndex" :d="path" class="vr-estate-price-line" />
                        <circle v-for="point in annualPriceGraph.dots" :key="point.year" :cx="point.x" :cy="point.y" r="4" class="vr-estate-price-dot">
                          <title>{{ point.year }} · {{ pdfNumber(locale, point.value) }} €/m²</title>
                        </circle>
                        <text v-for="point in annualPriceGraph.dots" :key="`year-${point.year}`" :x="point.x" y="199" text-anchor="middle">{{ point.year }}</text>
                        <text x="7" y="50">{{ pdfNumber(locale, Math.max(...annualValues.map(value => value.medianPriceM2))) }}</text>
                        <text x="7" y="174">{{ pdfNumber(locale, Math.min(...annualValues.map(value => value.medianPriceM2))) }}</text>
                      </svg>
                      <div class="vr-estate-year-values">
                        <span v-for="value in annualValues" :key="value.year"><b>{{ value.year }}</b> · {{ pdfNumber(locale, value.medianPriceM2) }} €/m² · {{ pdfNumber(locale, value.transactionCount) }} {{ p("realEstateTransactions").toLowerCase() }}</span>
                      </div>
                      <h4>{{ p("realEstateTransactions") }}</h4>
                      <svg class="vr-estate-chart vr-estate-chart--sales" viewBox="0 0 620 178" role="img" :aria-label="p('realEstateTransactions')">
                        <line x1="48" y1="20" x2="48" y2="144" /><line x1="48" y1="144" x2="574" y2="144" />
                        <rect v-for="bar in annualSalesBars" :key="bar.year" :x="bar.x - 8" :y="144 - bar.height" width="16" :height="bar.height" class="vr-estate-sales-bar" />
                        <text v-for="bar in annualSalesBars" :key="`sales-${bar.year}`" :x="bar.x" y="166" text-anchor="middle">{{ bar.year }}</text>
                        <text x="7" y="29">{{ pdfNumber(locale, Math.max(1, ...annualValues.map(value => value.transactionCount))) }}</text>
                        <text x="20" y="142">0</text>
                      </svg>
                    </template>
                  </section>
                  <section class="vr-estate-panel vr-estate-types"><h3>{{ p("realEstateHouses") }} · {{ p("realEstateApartments") }}</h3><p>{{ p("realEstateTypeUnavailable") }}</p></section>
                  <p class="vr-note">{{ p("realEstateCoverage", { scope: realEstateScopeLabel, period: realEstate.referencePeriod ?? noValue, count: realEstate.transactionCount === undefined ? noValue : pdfNumber(locale, realEstate.transactionCount) }) }}</p>
                  <p class="vr-note">{{ p("realEstateMethod") }}</p>
                  <p v-if="realEstate.rentPerSquareMeter !== undefined" class="vr-note">{{ translate(locale, "nearbyStations.realEstate.scoreRent") }} · {{ metricValue(realEstate.rentPerSquareMeter, "€/m²/mois") }} · {{ realEstate.rentalReferencePeriod ?? noValue }}</p>
                  <p v-if="realEstate.grossRentalYield !== undefined" class="vr-note">{{ translate(locale, "nearbyStations.realEstate.scoreYield") }} · {{ metricValue(realEstate.grossRentalYield, "%") }}</p>
                  <p class="vr-note"><a v-if="realEstate.source?.pageUrl" :href="realEstate.source.pageUrl" target="_blank" rel="noreferrer">{{ realEstate.source.attribution || p("realEstateSource") }}</a><span v-else>{{ p("realEstateSource") }}</span></p>
                </div>
              </template>
              <p v-else-if="page.kind === 'annex' && page.subtitle" class="vr-subtitle">{{ page.subtitle }}</p>
              <template v-else-if="page.kind === 'comparison'">
                <p v-if="page.city" class="vr-subtitle">{{ page.city }}</p>
                <p v-if="page.neighborhood" class="vr-neighborhood"><span>{{ p("neighborhood") }}</span> <strong>{{ page.neighborhood }}</strong></p>
                <p v-if="page.notice" class="vr-notice">{{ translate(locale, page.notice) }}</p>
                <template v-else>
                  <table class="vr-comparison">
                    <thead><tr><td></td><th scope="col">{{ p("neighborhood") }}</th><th scope="col">{{ p("otherAreas") }}</th><th scope="col">{{ p("rank") }}</th></tr></thead>
                    <tbody>
                      <tr v-for="metric in page.metrics" :key="metric.label">
                        <th scope="row">{{ p(metric.label) }}</th>
                        <td>{{ metricValue(metric.value, metric.unit) }}</td>
                        <td>{{ metricValue(metric.median, metric.unit) }}</td>
                        <td>{{ metric.rank === undefined ? noValue : p("rankValue", { rank: metric.rank, count: metric.count }) }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <p class="vr-note">{{ p("comparisonScope") }}</p>
                </template>
              </template>
              <div v-else-if="page.kind === 'closing'" class="vr-closing-text">
                <p v-for="(paragraph, index) in page.paragraphs" :key="index">{{ paragraph }}</p>
              </div>

              <div v-if="groups(page).length" class="vr-groups" :class="{ 'vr-groups--paired': page.kind === 'overview' }">
                <section v-for="(group, groupIndex) in groups(page)" :key="`${group.title}:${groupIndex}`"
                  class="vr-group" :class="`vr-group--${group.tone}`">
                  <h3>{{ group.title }}</h3>
                  <ul v-if="group.items.length">
                    <li v-for="(item, itemIndex) in group.items" :key="itemIndex">
                      <a v-if="report.sourceLinks?.[item]" :href="report.sourceLinks[item]">{{ item }}</a>
                      <template v-else>{{ item }}</template>
                    </li>
                  </ul>
                  <p v-else>{{ p("noFact") }}</p>
                </section>
              </div>
            </template>
          </div>
        </div>

        <footer class="vr-footer">
          <span>{{ report.updated }}</span>
          <strong>{{ translate(locale, "nearbyStations.neighborhoodScore.pdfPage", { current: index + 1, total: pages.length }) }}</strong>
        </footer>
      </article>
    </div>
  </div>
</template>

<style scoped>
.verdict-pdf {
  --vr-ink: #202240;
  --vr-muted: #4f5573;
  --vr-accent: #4936b8;
  --vr-rule: #e1dff0;
  position: fixed;
  inset: 0 auto auto -12000px;
  width: 210mm;
  pointer-events: none;
  color-scheme: light;
}
.verdict-pdf--preview {
  inset: 0;
  width: auto;
  z-index: 2100;
  overflow: auto;
  padding: 16px 0;
  pointer-events: auto;
  background: #eae8f4;
}
.vr-layout-error { margin: 0 auto 16px; width: min(calc(100% - 24px), 210mm); background: #fff5e5; color: #633d1c; padding: 12px; }
.vr-frame { width: 210mm; height: 297mm; }
.verdict-pdf--preview .vr-frame {
  width: calc(210mm * var(--verdict-pdf-scale));
  height: calc(297mm * var(--verdict-pdf-scale));
  margin: 0 auto 16px;
  overflow: hidden;
  box-shadow: 0 8px 28px #27204226;
}
.vr-sheet {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  box-sizing: border-box;
  width: 210mm;
  height: 297mm;
  padding: 11mm 14mm 9mm;
  border-top: 2mm solid #5a45cc;
  background: #fff;
  color: var(--vr-ink);
  font: 15px/1.45 var(--font-sans, Arial, sans-serif);
  overflow-wrap: anywhere;
  text-align: start;
}
.verdict-pdf--preview .vr-sheet { transform: scale(var(--verdict-pdf-scale)); transform-origin: top left; }
.vr-sheet :is(p, h1, h2, h3, ul, ol, dd, dl) { margin: 0; }
.vr-header, .vr-footer { display: flex; gap: 16px; justify-content: space-between; align-items: baseline; }
.vr-header { border-bottom: 1px solid var(--vr-rule); padding-bottom: 12px; }
.vr-brand { flex: none; color: var(--vr-accent); font-size: 13px; font-weight: 800; }
.vr-brand span { color: #8a7bd3; margin: 0 3px; }
.vr-address { color: var(--vr-muted); font-size: 12px; max-width: 62%; text-align: end; }
.vr-body { min-height: 0; overflow: hidden; }
.vr-flow { padding: 32px 0 14px; }
.vr-sheet--map .vr-body { display: flex; }
.vr-sheet--map .vr-flow { display: flex; flex: 1 1 auto; min-height: 0; flex-direction: column; padding: 22px 0 10px; }
.vr-map-flow { display: flex; flex: 1 1 auto; min-height: 0; flex-direction: column; gap: 12px; }
.vr-map-flow h2 { flex: none; }
.vr-map-subtitle { flex: none; color: var(--vr-muted); font-size: 13px; }
.vr-map-flow :deep(.vr-map-figure) { min-height: 0; }
.vr-flow h1, .vr-flow h2 { font-weight: 820; letter-spacing: -.025em; line-height: 1.1; }
.vr-flow h1 { font-size: 49px; }
.vr-flow h2 { font-size: 37px; margin-bottom: 18px; }
.vr-cover { margin-bottom: 28px; border-radius: 20px; padding: 25px 28px; background: #eeeaff; }
.vr-cover p { margin-top: 10px; font-size: 17px; color: var(--vr-muted); }
.vr-contents { padding: 0; list-style: none; }
.vr-contents li { display: flex; justify-content: space-between; gap: 20px; padding: 5px 1px; border-bottom: 1px solid var(--vr-rule); font-size: 13px; font-weight: 650; }
.vr-contents b { color: var(--vr-accent); font-variant-numeric: tabular-nums; }
.vr-score-hero { display: grid; grid-template-columns: 1fr 1fr; align-items: end; gap: 24px; border-radius: 18px; padding: 24px; margin: 12px 0 25px; background: #4b36b4; color: #fff; }
.vr-score-hero strong { display: block; font-size: 46px; line-height: 1.15; font-weight: 820; }
.vr-score-hero b { display: block; font-size: 22px; margin-bottom: 4px; }
.vr-score { display: inline-block; background: #eeeaff; color: var(--vr-accent); padding: 7px 15px; border-radius: 10px; font-size: 27px; font-weight: 820; }
.vr-flow .vr-subtitle { font-weight: 750; color: var(--vr-accent); font-size: 21px; margin-bottom: 18px; }
.vr-flow .vr-neighborhood { display: grid; gap: 2px; background: #eeeaff; padding: 14px 16px; border-radius: 10px; margin-bottom: 16px; }
.vr-neighborhood span { color: var(--vr-muted); font-size: 12px; }
.vr-neighborhood strong { color: var(--vr-accent); font-size: 20px; }
.vr-metrics { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 17px; }
.vr-metric { position: relative; display: grid; grid-template-columns: 38px minmax(0, 1fr); grid-template-rows: auto auto; align-content: center; align-items: center; column-gap: 12px; row-gap: 7px; min-height: 140px; padding: 19px; border-radius: 16px; border: 1px solid #ddd6fb; background: #f4f0ff; }
.vr-metric:nth-child(3n+2) { background: #eef5fc; border-color: #d8e7f8; }
.vr-metric:nth-child(3n) { background: #edf7f3; border-color: #d3eae1; }
.vr-metric-icon { display: grid; grid-row: 1 / span 2; place-items: center; width: 38px; height: 38px; border-radius: 12px; color: #4936b8; background: #fff; box-shadow: 0 1px 3px #30265d18; }
.vr-metric dt { grid-column: 2; grid-row: 2; font-size: 14px; color: var(--vr-muted); font-weight: 650; }
.vr-metric dd { grid-column: 2; grid-row: 1; color: #30265d; font-size: 34px; line-height: 1.1; font-weight: 820; font-variant-numeric: tabular-nums; }
.vr-metric dd.vr-metric-missing { font-size: 17px; color: var(--vr-muted); }
.vr-comparison { border-collapse: collapse; table-layout: fixed; width: 100%; text-align: start; }
.vr-comparison :is(th, td) { border-bottom: 1px solid var(--vr-rule); padding: 12px 10px; text-align: start; }
.vr-comparison thead { color: var(--vr-muted); font-size: 12px; }
.vr-comparison :is(th, td):first-child { width: 32%; }
.vr-comparison :is(th, td):nth-child(2) { background: #f3efff; color: var(--vr-accent); font-weight: 760; }
.vr-comparison :is(th, td):last-child { width: 16%; }
.vr-flow .vr-notice { margin: 11px 0; border-left: 3px solid #c17b25; padding: 10px 13px; background: #fff5e5; color: #633d1c; font-size: 13px; }
.vr-flow .vr-note { margin-top: 12px; color: var(--vr-muted); font-size: 12px; }
.vr-groups { display: grid; gap: 12px; margin-top: 16px; }
.vr-groups--paired { grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: 15px; }
.vr-group { padding: 12px 15px; border: 1px solid #e5e1f1; border-radius: 12px; background: #f8f7fc; }
.vr-group--positive { border-color: #d4eade; background: #eff8f3; }
.vr-group--negative { border-color: #f0e0c7; background: #fff8ee; }
.vr-group h3 { margin-bottom: 6px; color: #362d65; font-size: 15px; font-weight: 800; }
.vr-group--positive h3 { color: #266044; }
.vr-group--negative h3 { color: #794a22; }
.vr-group ul { padding-left: 17px; }
.vr-group li + li { margin-top: 4px; }
.vr-group p { color: var(--vr-muted); font-size: 13px; }
.vr-sheet--sources .vr-group, .vr-sheet--annex .vr-group { font-size: 13px; }
.vr-closing-text { max-width: 560px; margin-top: 20px; }
.vr-flow .vr-closing-text p { font-size: 18px; line-height: 1.55; margin-bottom: 18px; }
.vr-sheet--access-list .vr-flow { padding-top: 24px; }
.vr-sheet--access-list .vr-flow h2 { margin-bottom: 12px; }
.vr-access-list { display: grid; gap: 7px; margin: 0; padding: 0; list-style: none; }
.vr-access-row { display: grid; grid-template-columns: 28px minmax(0, 1fr); gap: 9px; padding: 8px 10px; border: 1px solid #dfe5ed; border-radius: 8px; background: #fbfcfe; break-inside: avoid; }
.vr-access-marker { display: grid; place-items: center; align-self: start; width: 26px; height: 26px; border-radius: 50%; color: #fff; background: #1769aa; font-size: 12px; font-weight: 800; }
.vr-access-row h3 { color: #25264a; font-size: 14px; line-height: 1.25; margin-bottom: 2px; }
.vr-access-row p { color: var(--vr-muted); font-size: 11.5px; line-height: 1.3; }
.vr-access-row p + p { margin-top: 2px; }
.vr-estate-report a { color: #3d318f; text-decoration: underline; }
.vr-estate-report { display: grid; gap: 10px; }
.vr-estate-summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.vr-estate-summary > div { min-width: 0; padding: 9px 11px; border: 1px solid #dedbf0; border-radius: 9px; background: #f7f5ff; }
.vr-estate-summary dt { color: var(--vr-muted); font-size: 10px; font-weight: 700; }
.vr-estate-summary dd { margin: 3px 0 0; color: #30265d; font-size: 18px; line-height: 1.15; font-weight: 800; }
.vr-estate-panel { padding: 8px 10px; border: 1px solid #e1e4ec; border-radius: 9px; background: #fff; break-inside: avoid; }
.vr-estate-panel h3 { color: #30265d; font-size: 13px; font-weight: 800; }
.vr-estate-panel h4 { margin: 3px 0; color: #313a55; font-size: 11px; }
.vr-estate-panel > p { color: var(--vr-muted); font-size: 10.5px; line-height: 1.25; }
.vr-estate-comparison { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 7px; }
.vr-estate-comparison > div { display: grid; grid-template-columns: 1fr auto; gap: 2px 7px; min-width: 0; font-size: 11px; }
.vr-estate-comparison b { text-align: end; font-variant-numeric: tabular-nums; }
.vr-estate-comparison i { grid-column: 1 / -1; display: block; height: 8px; overflow: hidden; border-radius: 8px; background: #eef0f5; }
.vr-estate-comparison em { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #65bd58, #f1c445, #d85b48); }
.vr-estate-comparison small { grid-column: 1 / -1; color: var(--vr-muted); font-size: 9px; }
.vr-estate-chart { display: block; width: 100%; height: 138px; overflow: visible; }
.vr-estate-chart--sales { height: 112px; }
.vr-estate-chart line { stroke: #aab1c1; stroke-width: 1; }
.vr-estate-chart text { fill: #4f5573; font: 10px Arial, sans-serif; }
.vr-estate-price-line { fill: none; stroke: #5146b9; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.vr-estate-price-dot { fill: #fff; stroke: #5146b9; stroke-width: 2.5; }
.vr-estate-sales-bar { fill: #428e75; }
.vr-estate-year-values { display: flex; flex-wrap: wrap; gap: 2px 10px; color: #4f5573; font-size: 9px; line-height: 1.2; }
.vr-estate-types { background: #f6f7fa; }
.vr-sheet--real-estate-charts .vr-flow { padding-top: 18px; }
.vr-sheet--real-estate-charts .vr-flow h2 { font-size: 32px; margin-bottom: 8px; }
.vr-sheet--real-estate-charts .vr-flow .vr-subtitle { margin-bottom: 7px; font-size: 15px; }
.vr-sheet--real-estate-charts .vr-flow .vr-note { margin-top: 2px; font-size: 9.5px; line-height: 1.25; }
.vr-sheet--real-estate-charts .vr-estate-report { gap: 6px; }
.vr-sheet--real-estate-charts .vr-estate-summary dd { font-size: 16px; }
.vr-sheet--real-estate-charts .vr-estate-panel { padding: 6px 8px; }
.vr-sheet--real-estate-charts .vr-estate-chart { height: 112px; }
.vr-sheet--real-estate-charts .vr-estate-chart--sales { height: 92px; }
.vr-footer { border-top: 1px solid var(--vr-rule); padding-top: 10px; color: var(--vr-muted); font-size: 11px; }
.vr-footer strong { flex: none; color: var(--vr-accent); }

@media print {
  @page verdict-report { size: A4 portrait; margin: 0; }
  :global(body:has(> .verdict-pdf--preview)) { margin: 0 !important; }
  :global(body:has(> .verdict-pdf--preview) > :not(.verdict-pdf--preview)) { display: none !important; }
  .verdict-pdf--preview { position: static; overflow: visible; padding: 0; background: #fff; }
  .vr-layout-error { display: none; }
  .verdict-pdf--preview .vr-frame { width: 210mm; height: 297mm; margin: 0; box-shadow: none; page: verdict-report; break-inside: avoid; }
  .verdict-pdf--preview .vr-frame + .vr-frame { break-before: page; }
  .verdict-pdf--preview .vr-sheet { transform: none; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
}
</style>
