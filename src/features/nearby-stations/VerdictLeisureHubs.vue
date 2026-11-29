<script setup lang="ts">
import { computed, ref } from "vue";
import { ChevronDown, Gamepad2, LoaderCircle } from "lucide-vue-next";
import { useI18n } from "../../i18n";
import MiniTravelDisplay from "./MiniTravelDisplay.vue";
import LeisurePanel from "./LeisurePanel.vue";
import type { GreenPoint } from "../../../shared/natureInCity";
import { LEISURE_SCOPE, sortLeisureByJourney, type LeisureArea, type LeisureHub } from "./neighborhood/criteria/leisureHubs";
import type { TransportMapNetwork } from "../transport-map/contracts/network";
import type { GlobalMapPath } from "../transport-map/contracts/manifest";
import type { VerdictLeisureHubs } from "./useVerdictLeisureHubs";

const props = defineProps<{
  hubs: VerdictLeisureHubs;
  focus?: string;
  origin?: GreenPoint;
  originLabel?: string;
  originIcon?: string;
  originColor?: string;
  network?: TransportMapNetwork;
  paths?: readonly GlobalMapPath[];
}>();
const emit = defineEmits<{ "update:focus": [focus: string | undefined]; prepare: [id: string] }>();
const hubs = props.hubs;
const { n, t } = useI18n();
const key = "nearbyStations.neighborhoodScore.leisureHubs" as const;
const rows = computed(() => hubs.rows.value);
const places = computed(() => sortLeisureByJourney([...hubs.rows.value, ...hubs.additionalRows.value]));
const additionalQuery = ref("");
const additionalGroupOpen = ref(false);
const leisurePanelOpen = ref(false);
const searchText = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const additionalMatches = computed(() => {
  const terms = searchText(additionalQuery.value).trim().split(/\s+/u);
  return sortLeisureByJourney(hubs.additionalRows.value.filter(({ hub }) => {
    const label = searchText([hub.name, hub.city, ...(hub.subsites ?? [])].filter(Boolean).join(" "));
    return terms.every(term => label.includes(term));
  }));
});
const statusMessage = computed(() => {
  const status = hubs.outcome.value;
  if (status === "empty" || status === "insufficient" || status === "partial" || status === "error") return t(`${key}.outcome.${status}`);
});
const groups = computed(() => [
  { id: "local", rows: rows.value.filter(row => row.hub.category !== "theme-park"), radius: LEISURE_SCOPE.localMetres },
  { id: "regional", rows: rows.value.filter(row => row.hub.category === "theme-park"), radius: LEISURE_SCOPE.regionalMetres },
  { id: "additional", rows: hubs.additionalRows.value, radius: LEISURE_SCOPE.additionalMetres },
] as const);

function duration(seconds: number) {
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60 ? t("nearbyStations.travel.minutes", { minutes })
    : t("nearbyStations.travel.hoursMinutes", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

function straightLineDistance(metres: number): string {
  return metres < 1_000
    ? t(`${key}.straightLineMetres`, { distance: n(Math.round(metres)) })
    : t(`${key}.straightLineKilometres`, { distance: n(metres / 1_000, { maximumFractionDigits: 1 }) });
}

function displayArea(area: LeisureArea | undefined): string {
  if (!area) return t(`${key}.surfaceUnknown`);
  const value = n(area.m2, { maximumFractionDigits: 0 });
  return t(`${key}.area.${area.kind === "indoor-reported" && area.basis === "at-least" ? "indoor-at-least" : area.kind}`, { value });
}

function areaSources(hub: LeisureHub) {
  const sourceLabel = t(`${key}.surfaceSource`);
  const area = hub.area;
  if (!area) return [];
  if (area.kind === "indoor-reported") return [{ url: area.sourceUrl, label: sourceLabel }];
  const parks = area.kind === "park-group-footprint" && area.sourceIds?.length === hub.subsites?.length ? hub.subsites : undefined;
  return (area.sourceIds ?? [hub.id]).map((id, index) => ({ url: osmUrl(id), label: parks?.[index] ?? sourceLabel }));
}

function osmUrl(id: string): string {
  return "https://www.openstreetmap.org/" + id.replace(":", "/");
}

function setAdditionalDemand(source: "group" | "panel", open: boolean) {
  if (source === "group") additionalGroupOpen.value = open;
  else leisurePanelOpen.value = open;
  hubs.setAdditionalOpen(additionalGroupOpen.value || leisurePanelOpen.value);
}

function onGroupToggle(group: string, event: Event) {
  if (group === "additional" && event.currentTarget instanceof HTMLDetailsElement) {
    setAdditionalDemand("group", event.currentTarget.open);
  }
}
</script>

<template>
  <section v-if="hubs.outcome.value !== 'idle'" class="verdict-leisure" aria-labelledby="verdict-leisure-title"
    data-testid="verdict-leisure" :data-outcome="hubs.outcome.value" :aria-busy="hubs.loading.value">
    <header>
      <Gamepad2 :size="18" aria-hidden="true" />
      <h4 id="verdict-leisure-title">{{ t(`${key}.title`) }}</h4>
      <LeisurePanel :places="places" :origin="props.origin" :focus="props.focus"
        :origin-label="props.originLabel" :origin-icon="props.originIcon" :origin-color="props.originColor"
        :network="props.network" :paths="props.paths"
        @update:focus="emit('update:focus', $event)" @prepare="emit('prepare', $event)"
        @additional-open="setAdditionalDemand('panel', $event)" />
    </header>
    <p v-if="hubs.loading.value" class="verdict-leisure__status" role="status" data-testid="verdict-leisure-loading">
      <LoaderCircle class="verdict-leisure__spinner" :size="15" aria-hidden="true" />
      {{ t(`${key}.loading`) }}
      <span v-if="hubs.progress.value.total">{{ t(`${key}.progress`, hubs.progress.value) }}</span>
    </p>
    <p v-else-if="statusMessage" class="verdict-leisure__status" role="status">
      {{ statusMessage }}
    </p>
    <details v-for="group in groups.filter(entry => entry.rows.length)" :key="group.id" class="verdict-leisure__group"
      :data-group="group.id" :open="group.id === 'additional' ? additionalGroupOpen : undefined"
      @toggle="onGroupToggle(group.id, $event)">
      <summary>
        <span>{{ t(`${key}.groups.${group.id}`) }}</span>
        <small>{{ t(group.id === 'additional' ? `${key}.additionalCount` : `${key}.groupCount`,
          { count: n(group.rows.length), km: n(group.radius / 1000) }) }}</small>
      </summary>
      <input v-if="group.id === 'additional'" v-model="additionalQuery" type="search"
        :aria-label="t(`${key}.searchAdditional`)" :placeholder="t(`${key}.searchAdditional`)" />
      <p v-if="group.id === 'additional' && !additionalMatches.length" role="status">{{ t(`${key}.noAdditionalMatch`) }}</p>
      <ul>
        <li v-for="{ hub, distanceMeters, transit, walk } in group.id === 'additional' ? additionalMatches : group.rows"
          :key="hub.id" :data-hub-id="hub.id" :data-transit-status="transit.status">
          <details class="verdict-leisure__row">
            <summary>
              <span>
                <strong>{{ hub.name }}</strong>
                <small>{{ t(`${key}.categories.${hub.category}`) }}<template v-if="hub.city"> · {{ hub.city }}</template>
                  · <span data-testid="verdict-leisure-distance">{{ straightLineDistance(distanceMeters) }}</span>
                </small>
              </span>
              <span class="verdict-leisure__times">
                <span v-if="transit.status === 'ready'" :title="transit.estimated ? t(`${key}.estimated`) : undefined">
                  {{ t(`${key}.transit`, { time: (transit.estimated ? "≈ " : "") + duration(transit.elapsedSeconds) }) }}
                </span>
                <span v-else>{{ t(`${key}.accessStatus.${transit.status}`) }}</span>
                <span v-if="walk?.status === 'ready'">{{ t(`${key}.walk`, { time: duration(walk.seconds) }) }}</span>
              </span>
              <ChevronDown class="verdict-leisure__disclosure" :size="14" aria-hidden="true" />
            </summary>
            <div class="verdict-leisure__details">
              <p data-testid="verdict-leisure-surface" :data-surface="hub.area?.kind ?? 'unknown'">
                {{ displayArea(hub.area) }}
                <span v-if="hub.area" class="verdict-leisure__area-sources">
                  <a v-for="source in areaSources(hub)" :key="source.url" :href="source.url"
                    target="_blank" rel="noopener noreferrer">{{ source.label }}</a>
                </span>
              </p>
              <p v-if="hub.activities?.length">{{ hub.activities.map(activity => t(`${key}.activities.${activity}`)).join(" · ") }}</p>
              <p v-if="hub.subsites?.length">{{ hub.subsites.join(" · ") }}</p>
              <template v-if="transit.status === 'ready'">
                <p>
                  {{ t(`${key}.accessKind.${transit.access.kind}`) }}
                  <template v-if="transit.access.name"> · {{ transit.access.name }}</template>
                </p>
                <p v-if="transit.estimated">{{ t(`${key}.estimated`) }}</p>
                <MiniTravelDisplay :journey="transit.journey" />
              </template>
              <p v-if="walk && walk.status !== 'ready' && walk.status !== 'loading'">{{ t(`${key}.walkingUnavailable`) }}</p>
              <p class="verdict-leisure__sources">
                <a v-if="hub.website" :href="hub.website" target="_blank" rel="noopener noreferrer">{{ t(`${key}.officialWebsite`) }}</a>
                <a :href="osmUrl(hub.id)" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>
              </p>
            </div>
          </details>
        </li>
      </ul>
    </details>
    <p v-if="rows.length || hubs.additionalRows.value.length || hubs.outcome.value === 'empty'" class="verdict-leisure__note">
      {{ t(`${key}.coverageNote`) }}
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap</a>
    </p>
  </section>
</template>

<style scoped>
.verdict-leisure { border: 1px solid var(--border); border-radius: 12px; background: var(--surface); margin: 8px 0; padding: 12px; }
.verdict-leisure header, .verdict-leisure__status { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
.verdict-leisure h4 { margin: 0; color: var(--ink); font-size: .9rem; }
.verdict-leisure__status, .verdict-leisure__note { margin: 8px 0 0; font-size: .78rem; color: var(--muted); }
.verdict-leisure__spinner { animation: verdict-leisure-spin 1s linear infinite; }
.verdict-leisure__group { border-top: 1px solid var(--border); margin-top: 9px; padding-top: 8px; }
.verdict-leisure__group summary { cursor: pointer; font-size: .82rem; }
.verdict-leisure small { color: var(--muted); font-weight: normal; font-size: .72rem; }
.verdict-leisure__group > summary small { margin-inline-start: 7px; }
.verdict-leisure__group input[type="search"] { box-sizing: border-box; max-width: 100%; width: 20rem; margin-top: 8px; }
.verdict-leisure ul { list-style: none; padding: 0; margin: 7px 0 0; }
.verdict-leisure li + li { border-top: 1px solid var(--border); }
.verdict-leisure__row > summary { display: flex; gap: 4px 10px; flex-wrap: wrap; justify-content: space-between; padding: 7px 0; }
.verdict-leisure__row > summary strong { color: var(--ink); overflow-wrap: anywhere; }
.verdict-leisure__disclosure { align-self: center; color: var(--muted); }
.verdict-leisure__row[open] > summary .verdict-leisure__disclosure { transform: rotate(180deg); }
.verdict-leisure__row > summary small { display: block; margin-top: 2px; }
.verdict-leisure__times { display: grid; gap: 2px; color: var(--ink); font-size: .76rem; font-variant-numeric: tabular-nums; }
.verdict-leisure__details { border-inline-start: 2px solid var(--border); padding: 0 0 4px 9px; font-size: .76rem; overflow-wrap: anywhere; }
.verdict-leisure__details p { margin: 0 0 5px; }
.verdict-leisure__details a, .verdict-leisure__note a { text-decoration: underline; text-underline-offset: 2px; }
.verdict-leisure__area-sources { display: inline-flex; flex-wrap: wrap; gap: 7px; margin-inline-start: 6px; }
.verdict-leisure__sources { display: flex; flex-wrap: wrap; gap: 8px; }
@keyframes verdict-leisure-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .verdict-leisure__spinner { animation: none; } }
</style>
