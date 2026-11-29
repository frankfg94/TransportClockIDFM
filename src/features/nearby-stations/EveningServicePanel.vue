<script setup lang="ts">
import { Check, ChevronDown } from "lucide-vue-next";
import { computed } from "vue";
import LineIconBadge from "../../components/LineIconBadge.vue";
import { useI18n } from "../../i18n";
import { formatServiceTime } from "./neighborhood/journeys";
import { getEveningServiceDisplayDepartures } from "../../../shared/gtfs/eveningService";
import type { NeighborhoodFactKind, NeighborhoodFactPolarity } from "./neighborhood/contracts";
import type { EveningServiceObservation } from "./neighborhood/verdict-transport-facts/eveningServices";
import { buildEveningServiceDisplayGroups, type EveningServiceDisplayGroup } from "./neighborhood/verdict-transport-facts/eveningServicePresentation";
import type { TransitFamily } from "../../types/transit";

type LineIcon = {
  id: string;
  label: string;
  family: TransitFamily;
  color?: string;
  textColor?: string;
};

const props = defineProps<{
  observation: EveningServiceObservation;
  lineIcon: LineIcon;
  kind: NeighborhoodFactKind;
  polarity: NeighborhoodFactPolarity;
}>();

const { d, t } = useI18n();
const service = computed(() => props.observation.service);
const groups = computed(() => buildEveningServiceDisplayGroups(service.value));
const hasAfterMidnight = computed(() => groups.value.some(group => group.departures.some(departure => departure.seconds >= 86_400)));
const hasLaterOffset = computed(() => groups.value.some(group => group.departures.some(departure => departure.seconds >= 172_800)));

function dayOrder(weekday: number): number {
  return weekday === 0 ? 7 : weekday;
}

function weekdayName(weekday: number): string {
  const reference = new Date(Date.UTC(2026, 0, 4 + weekday));
  const label = d(reference, { weekday: "long", timeZone: "UTC" });
  return `${label.charAt(0).toLocaleUpperCase()}${label.slice(1)}`;
}

function dateLabel(date: string, withWeekday = true): string {
  const value = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8))));
  const label = d(value, { ...(withWeekday ? { weekday: "long" as const } : {}), day: "numeric", month: "short", timeZone: "UTC" });
  return `${label.charAt(0).toLocaleUpperCase()}${label.slice(1)}`;
}

function joinLabels(labels: string[]): string {
  if (labels.length < 2) return labels[0] ?? "";
  if (labels.length === 2) return `${labels[0]} ${t("nearbyStations.neighborhoodScore.eveningService.and")} ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")} ${t("nearbyStations.neighborhoodScore.eveningService.and")} ${labels.at(-1)}`;
}

function groupLabel(group: EveningServiceDisplayGroup): string {
  if (group.nights.some(night => night.date)) {
    return joinLabels(group.nights.map(night => dateLabel(night.date ?? night.observedDates[0]!, true)));
  }
  const weekdays = group.nights.map(night => night.weekday).sort((left, right) => dayOrder(left) - dayOrder(right));
  const consecutive = weekdays.every((weekday, index) => index === 0 || dayOrder(weekday) === dayOrder(weekdays[index - 1]!) + 1);
  if (weekdays.length > 1 && consecutive) return `${weekdayName(weekdays[0]!)} – ${weekdayName(weekdays.at(-1)!)}`;
  return joinLabels(weekdays.map(weekdayName));
}

function dayOffset(seconds: number): number {
  return Math.floor(seconds / 86_400);
}

function qualifies(group: EveningServiceDisplayGroup, seconds: number): boolean {
  return group.thresholdSeconds !== undefined && seconds > group.thresholdSeconds;
}

function thresholdText(group: EveningServiceDisplayGroup): string | undefined {
  if (group.thresholdSeconds === undefined) return undefined;
  const threshold = formatServiceTime(group.thresholdSeconds);
  if (group.status === "no-departures") return t("nearbyStations.neighborhoodScore.eveningService.noDeparturesObserved");
  if (group.status !== "ready") return t("nearbyStations.neighborhoodScore.eveningService.unavailable");
  if (!group.departures.length) return t("nearbyStations.neighborhoodScore.eveningService.unknown");

  const qualifying = group.departures.filter(departure => qualifies(group, departure.seconds));
  if (!qualifying.length) return t("nearbyStations.neighborhoodScore.eveningService.thresholdNotPassed", { threshold });
  const directions = new Set(group.departures.map(departure => departure.direction));
  if (qualifying.length === group.departures.length && directions.size > 1) {
    return t("nearbyStations.neighborhoodScore.eveningService.thresholdAllDirections", { threshold, count: directions.size });
  }
  const destinations = [...new Set(qualifying.map(departure => departure.destination).filter(Boolean))];
  const destination = joinLabels(destinations);
  return t(qualifying.length === group.departures.length
    ? "nearbyStations.neighborhoodScore.eveningService.thresholdTowards"
    : "nearbyStations.neighborhoodScore.eveningService.thresholdPartial", { threshold, destination });
}

function nightStatusText(status: string): string {
  if (status === "no-departures") return t("nearbyStations.neighborhoodScore.eveningService.noDeparturesObserved");
  return t("nearbyStations.neighborhoodScore.eveningService.unavailable");
}

const flatDays = computed(() => (service.value?.days ?? []).slice().sort((left, right) => left.date.localeCompare(right.date)));
function displayDepartures(day: (typeof flatDays.value)[number]) {
  return getEveningServiceDisplayDepartures(day);
}
const hasScheduleVariations = computed(() => groups.value.some(group => group.nights.some(night => night.isVariation)));
const comparedWeekCount = computed(() => {
  const nights = groups.value.flatMap(group => group.nights);
  if (!nights.length || nights.some(night => night.date)) return 0;
  const counts = new Set(nights.map(night => night.observedDates.length));
  const count = [...counts][0] ?? 0;
  return counts.size === 1 && count > 1 ? count : 0;
});
</script>

<template>
  <section class="nearby-evening-service" data-testid="evening-service-summary" :data-polarity="polarity">
    <header class="nearby-evening-service__identity">
      <LineIconBadge :line="lineIcon" compact eager />
      <span>
        <strong>{{ observation.station.name }}</strong>
        <small>{{ t("nearbyStations.neighborhoodScore.eveningService.theoreticalTitle") }}</small>
        <small v-if="observation.branch">{{ observation.branch }}</small>
      </span>
    </header>

    <p v-if="comparedWeekCount > 1 && !groups.some(group => group.nights.some(night => night.isVariation))"
      class="nearby-evening-service__context">
      {{ t("nearbyStations.neighborhoodScore.eveningService.weeksCompared", { count: comparedWeekCount }) }}
    </p>
    <p v-else-if="hasScheduleVariations" class="nearby-evening-service__context">
      {{ t("nearbyStations.neighborhoodScore.eveningService.dateVariationsShown") }}
    </p>

    <div v-if="groups.length" class="nearby-evening-service__groups">
      <article v-for="group in groups" :key="group.key" class="nearby-evening-service__group" data-testid="evening-service-group">
        <header class="nearby-evening-service__group-heading">
          <strong>{{ groupLabel(group) }}</strong>
        <small>{{ t(group.nightCount === 1
          ? "nearbyStations.neighborhoodScore.eveningService.nightCountOne"
          : "nearbyStations.neighborhoodScore.eveningService.nightCountMany", { count: group.nightCount }) }}</small>
        </header>
        <ul v-if="group.status === 'ready' && group.departures.length" class="nearby-evening-service__departures">
          <li v-for="departure in group.departures" :key="`${departure.direction}:${departure.destination}`">
            <span class="nearby-evening-service__destination">{{ departure.destination || t("nearbyStations.neighborhoodScore.eveningService.unknownDirection") }}</span>
            <time :aria-label="t('nearbyStations.neighborhoodScore.eveningService.timeAccessible', { time: formatServiceTime(departure.seconds) })"
              :class="{ 'nearby-evening-service__time--qualifies': qualifies(group, departure.seconds) }">
              {{ formatServiceTime(departure.seconds) }}
            </time>
          </li>
        </ul>
        <p v-else class="nearby-evening-service__status">{{ nightStatusText(group.status) }}</p>
        <p v-if="thresholdText(group)" class="nearby-evening-service__assessment"
          :class="{ 'nearby-evening-service__assessment--positive': group.status === 'ready' && group.departures.some(entry => qualifies(group, entry.seconds)) }">
          <Check v-if="group.status === 'ready' && group.departures.some(entry => qualifies(group, entry.seconds))" :size="14" aria-hidden="true" />
          {{ thresholdText(group) }}
        </p>
      </article>
    </div>
    <p v-else class="nearby-evening-service__status">{{ t("nearbyStations.neighborhoodScore.eveningService.unknown") }}</p>

    <p v-if="hasAfterMidnight" class="nearby-evening-service__after-midnight">
      {{ hasLaterOffset
        ? t("nearbyStations.neighborhoodScore.eveningService.afterMultipleDays")
        : t("nearbyStations.neighborhoodScore.eveningService.afterMidnight") }}
    </p>

    <details v-if="service?.days.length" class="nearby-evening-service__details" data-testid="evening-usable-departures">
      <summary>
        <span>{{ t("nearbyStations.neighborhoodScore.eveningService.departures") }}</span>
        <ChevronDown :size="15" aria-hidden="true" />
      </summary>
      <ul class="nearby-evening-service__raw-days">
        <li v-for="day in flatDays" :key="day.date" class="nearby-evening-service__raw-day">
          <strong>{{ dateLabel(day.date) }}</strong>
          <template v-if="day.status === 'ready' && displayDepartures(day).length">
            <div v-for="departure in displayDepartures(day)" :key="`${departure.direction}:${departure.destination}`" class="nearby-evening-service__raw-departure">
              <span>{{ departure.destination || t("nearbyStations.neighborhoodScore.eveningService.unknownDirection") }}</span>
              <time :aria-label="t('nearbyStations.neighborhoodScore.eveningService.timeAccessible', { time: formatServiceTime(departure.seconds) })">
                {{ formatServiceTime(departure.seconds) }}
                <small v-if="dayOffset(departure.seconds) > 1">{{ t("nearbyStations.neighborhoodScore.eveningService.afterDays", { count: dayOffset(departure.seconds) }) }}</small>
              </time>
            </div>
          </template>
          <p v-else>{{ nightStatusText(day.status) }}</p>
        </li>
      </ul>
    </details>
  </section>
</template>

<style scoped>
.nearby-evening-service { color: var(--ink, #344054); display: grid; gap: 10px; min-width: 0; }
.nearby-evening-service__identity { align-items: center; border-bottom: 1px solid var(--border, #e4e7ec); display: flex; gap: 10px; padding-bottom: 9px; }
.nearby-evening-service__identity > span { display: grid; gap: 2px; min-width: 0; }
.nearby-evening-service__identity strong { color: var(--ink, #182230); font-size: .95rem; font-weight: 750; line-height: 1.25; overflow-wrap: anywhere; }
.nearby-evening-service__identity small { color: var(--muted, #667085); font-size: .72rem; line-height: 1.35; }
.nearby-evening-service__context { color: var(--muted, #667085); font-size: .72rem; line-height: 1.4; margin: -3px 0 0; }
.nearby-evening-service__groups { display: grid; gap: 9px; }
.nearby-evening-service__group { background: var(--surface-soft, #f6f7fb); border: 1px solid var(--border, #e4e7ec); border-radius: 9px; min-width: 0; overflow: hidden; }
.nearby-evening-service__group-heading { align-items: baseline; background: color-mix(in srgb, var(--surface-soft, #f6f7fb) 65%, var(--surface, #fff)); display: flex; gap: 10px; justify-content: space-between; padding: 8px 10px; }
.nearby-evening-service__group-heading strong { color: var(--ink, #182230); font-size: .82rem; font-weight: 700; line-height: 1.35; overflow-wrap: anywhere; }
.nearby-evening-service__group-heading small { color: var(--muted, #667085); flex: 0 0 auto; font-size: .68rem; }
.nearby-evening-service__departures { display: grid; gap: 3px; list-style: none; margin: 0; padding: 4px 10px 6px; }
.nearby-evening-service__departures li { align-items: center; display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr) max-content; min-width: 0; }
.nearby-evening-service__destination { color: var(--ink, #344054); font-size: .81rem; line-height: 1.3; min-width: 0; overflow-wrap: anywhere; }
.nearby-evening-service__departures time { color: var(--ink, #182230); font-size: 1.3rem; font-variant-numeric: tabular-nums; font-weight: 750; letter-spacing: -.025em; line-height: 1; white-space: nowrap; }
.nearby-evening-service__departures time.nearby-evening-service__time--qualifies { color: #16834b; }
.nearby-evening-service__assessment { align-items: center; color: var(--muted, #667085); display: flex; font-size: .73rem; gap: 5px; line-height: 1.35; margin: 0; padding: 0 10px 9px; }
.nearby-evening-service__assessment--positive { color: #177245; }
.nearby-evening-service__status { color: var(--muted, #667085); font-size: .78rem; line-height: 1.4; margin: 0; padding: 8px 10px; }
.nearby-evening-service__after-midnight { color: var(--muted, #667085); font-size: .73rem; line-height: 1.4; margin: -1px 0 0; }
.nearby-evening-service__details { border-top: 1px solid var(--border, #e4e7ec); }
.nearby-evening-service__details > summary { align-items: center; color: var(--ink, #344054); cursor: pointer; display: flex; font-size: .78rem; font-weight: 700; justify-content: space-between; list-style: none; min-height: 42px; padding: 3px 2px; }
.nearby-evening-service__details > summary::-webkit-details-marker { display: none; }
.nearby-evening-service__details > summary svg { color: var(--muted, #667085); transition: transform .14s ease; }
.nearby-evening-service__details[open] > summary svg { transform: rotate(180deg); }
.nearby-evening-service__details > summary:focus-visible { border-radius: 5px; outline: 2px solid var(--accent, #5146ff); outline-offset: 2px; }
.nearby-evening-service__raw-days { display: grid; gap: 6px; list-style: none; margin: 0; padding: 0 2px 5px; }
.nearby-evening-service__raw-day { border-top: 1px solid var(--border, #e4e7ec); display: grid; gap: 4px; padding: 6px 0; }
.nearby-evening-service__raw-day > strong { color: var(--muted, #667085); font-size: .69rem; font-weight: 650; }
.nearby-evening-service__raw-day > p { color: var(--muted, #667085); font-size: .72rem; margin: 0; }
.nearby-evening-service__raw-departure { align-items: baseline; display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr) max-content; }
.nearby-evening-service__raw-departure > span { font-size: .74rem; line-height: 1.3; min-width: 0; overflow-wrap: anywhere; }
.nearby-evening-service__raw-departure time { font-family: inherit; font-size: .76rem; font-variant-numeric: tabular-nums; font-weight: 700; white-space: nowrap; }
.nearby-evening-service__raw-departure time small { color: var(--muted, #667085); font-size: .65rem; font-weight: 500; white-space: normal; }
@media (prefers-reduced-motion: reduce) { .nearby-evening-service__details > summary svg { transition: none; } }
</style>
