<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, useId, watch, type ComputedRef } from "vue";
import { LayoutGrid, List, Navigation2, RefreshCw, SlidersHorizontal } from "lucide-vue-next";
import LineTrafficIcon from "../traffic/LineTrafficIcon.vue";
import { resolveBoardTrafficLineRef } from "../traffic/dashboardTrafficBranches";
import { getLineTrafficPresentation } from "../traffic/lineTrafficPresentation";
import { createNetworkScheduler } from "../../services/networkScheduler";
import AutoStopCompass from "./AutoStopCompass.vue";
import type { TrafficLineReport, TrafficResponse } from "../traffic/types";
import { toServerApiUrl } from "../../services/serverApi";
import { useMapHeading } from "../../composables/useMapHeading";
import TransitBoard from "../../components/TransitBoard.vue";
import { useUserGeolocation } from "../../composables/useUserGeolocation";
import { getCoordinatesDistanceMeters } from "../../services/distance";
import { fetchBoardDepartures, fetchDirectionGroupsForStation, searchLineStations } from "../../services/idfm";
import { idfmLineToSiriRef } from "../../services/idfmStopReferences";
import { createBoardFromDraft, createFallbackDirectionGroup } from "../../services/boardBuilder";
import { getNearbyWalkingRouteMatrix } from "../../services/nearbyWalkingRoutes";
import type { TransitBoardConfig, BoardDeparturesResult, Departure, DirectionDepartureGroup, StationSearchOption } from "../../types/transit";
import { useI18n } from "../../i18n";
import { filterTerminalOnly } from "../app-settings/appSettings";
import { normalizeStationLabel } from "../nearby-stations/nearbyStationSchedules";
import { useNearbyStations } from "../nearby-stations/useNearbyStations";
import type { NearbyWalkingRoute } from "../nearby-stations/nearbyWalkingRoutes";
import { toDashboardLineOption } from "../transport-map/adapters/dashboard";
import { collectAutoDashboardCandidates, selectAutoDashboardRouteStations, type AutoDashboardCandidate } from "./candidates";
import { isAutoDashboardEligible } from "./eligibility";
import { isAutoDashboardMovement, readAutoDashboardFix, walkingMetrics, type AutoDashboardFix } from "./position";
import {
  AUTO_DASHBOARD_MAX_RADIUS_METERS, AUTO_DASHBOARD_MODES, AUTO_DASHBOARD_RADII, DEFAULT_AUTO_DASHBOARD_DETECTION,
  type AutoDashboardDetection, type AutoDashboardMode,
} from "./detectionSettings";

const emit = defineEmits<{
  back: [];
  "update:ultra-compact": [enabled: boolean];
  "update:detection": [detection: AutoDashboardDetection];
  "show-pattern": [payload: { board: TransitBoardConfig; directionGroup: DirectionDepartureGroup; departure: Departure }];
}>();
const props = withDefaults(defineProps<{
  ultraCompact?: boolean;
  displayMode?: "grid" | "list";
  closedSummaryMode?: "last" | "next";
  terminalDirectionsOnly?: boolean;
  maxDeparturesPerDirection?: "default" | 1 | 2 | 3 | 4 | 6 | 8 | 10;
  detection?: AutoDashboardDetection;
}>(), {
  displayMode: "grid", closedSummaryMode: "last", terminalDirectionsOnly: false,
  maxDeparturesPerDirection: "default", detection: () => DEFAULT_AUTO_DASHBOARD_DETECTION,
});
const { t, n, locale } = useI18n();
const location = useUserGeolocation({ autoStart: false });
const nearby = useNearbyStations({ stationCatalog: "full", maxRadiusMeters: AUTO_DASHBOARD_MAX_RADIUS_METERS, rescanOnFilterChange: false });
nearby.clusterGroupingDistanceMeters.value = 0;

const MAX_CARDS = 12;
const MAX_BOARD_CANDIDATES = 24;
const FIX_MAX_AGE_MS = 60_000;

interface Card {
  candidate: AutoDashboardCandidate;
  board: TransitBoardConfig;
  route: NearbyWalkingRoute;
  origin: AutoDashboardFix;
  result?: BoardDeparturesResult;
  loading: boolean;
  error?: string;
  updatedAt?: Date;
  expandedDirectionIds: string[];
}

const cards = ref<Card[]>([]);
const validPosition = ref<AutoDashboardFix>();
const { heading, requestPermission } = useMapHeading(computed(() => !!validPosition.value));
const compass = { position: validPosition, heading };
const hasHeading = computed(() => heading.value !== undefined);
const needsHeadingPermission = ref(false);
const dialog = ref<HTMLDialogElement>();
const detailId = useId();
const selectedCardId = ref<string>();
const selectedCard = computed(() => cards.value.find((card) => card.board.id === selectedCardId.value));
const directionsByCard = new WeakMap<Card, {
  visible: ComputedRef<DirectionDepartureGroup[]>;
  collapsed: ComputedRef<string[]>;
}>();
function cardDirections(card: Card) {
  let directions = directionsByCard.get(card);
  if (!directions) {
    const visible = computed(() => filterTerminalOnly(card.result?.directionGroups ?? [], props.terminalDirectionsOnly));
    const collapsed = computed(() => visible.value.map(({ id }) => id).filter((id) => !card.expandedDirectionIds.includes(id)));
    directions = { visible, collapsed };
    directionsByCard.set(card, directions);
  }
  return directions;
}

const displayedCards = computed(() => props.ultraCompact ? (selectedCard.value ? [selectedCard.value] : []) : cards.value);
const traffic = ref(new Map<string, TrafficLineReport>());
const trafficLineRefs = computed(() => props.ultraCompact
  ? [...new Set(cards.value.map((card) => resolveBoardTrafficLineRef(card.board)))].sort().join(",") : "");
let trafficRequest: AbortController | undefined;

async function refreshCompactTraffic(): Promise<void> {
  trafficRequest?.abort();
  if (!trafficLineRefs.value || document.hidden || loading.value) return;
  const controller = new AbortController();
  trafficRequest = controller;
  try {
    const params = new URLSearchParams({ lineRefs: trafficLineRefs.value, locale: locale.value });
    const response = await fetch(toServerApiUrl(`/api/traffic?${params}`), { signal: controller.signal });
    if (!response.ok) throw new Error();
    const payload = await response.json() as TrafficResponse;
    if (!controller.signal.aborted) {
      traffic.value = new Map(payload.lines.map((report) => [report.lineRef, report]));
    }
  } catch {
    if (!controller.signal.aborted) traffic.value = new Map();
  }
}

function trafficReport(card: Card) {
  return traffic.value.get(resolveBoardTrafficLineRef(card.board));
}

function compactDistance(card: Card): string {
  const fix = validPosition.value;
  if (!fix) return "—";
  const { meters, estimated } = walkingMetrics(card.route, card.origin, fix, card.candidate.station);
  return t("autoDashboard.meters", { meters: `${estimated ? "≈ " : ""}${n(meters)}` });
}

function openDetails(card: Card): void {
  selectedCardId.value = card.board.id;
  dialog.value?.showModal();
  void requestPermission();
}

watch(selectedCard, (card) => { if (!card) dialog.value?.close?.(); });
const loading = ref(false);
watch([trafficLineRefs, locale, loading], () => { void refreshCompactTraffic(); });
const scanComplete = ref(false);
const scanError = ref(false);
const partial = ref(false);
const settingsOpen = ref(false);
const settingsId = useId();
const radiusControl = ref<HTMLSelectElement>();
const boardCache = new Map<string, TransitBoardConfig>();
const departureController = new AbortController();
const scheduleDeparture = createNetworkScheduler(3);
let activeScan: AbortController | undefined;
let lastOrigin: AutoDashboardFix | undefined;
let lastFixTimestamp = 0;
let forceRequested = false;
let refreshTimer: ReturnType<typeof setInterval> | undefined;
let positionTimer: ReturnType<typeof setInterval> | undefined;
let fixExpiry: ReturnType<typeof setTimeout> | undefined;
let activationRequested = false;

const permission = computed(() => location.permissionState.value);
const locating = computed(() => !validPosition.value && location.isLoading.value);
const searching = computed(() => loading.value || locating.value);
const showRadar = computed(() => !cards.value.length && permission.value !== "denied" &&
  permission.value !== "unsupported" && (loading.value || locating.value || permission.value === "checking"));
const message = computed(() => {
  if (permission.value === "unsupported") return t("autoDashboard.unsupported");
  if (permission.value === "denied") return t("autoDashboard.denied");
  if (permission.value === "checking") return t("autoDashboard.permissionLoading");
  if (locating.value) return t(activationRequested && !location.isAuthorized.value && permission.value !== "granted"
    ? "autoDashboard.permissionLoading" : "autoDashboard.positionLoading");
  if (permission.value === "prompt" || permission.value === "unknown") return t("autoDashboard.permissionRequest");
  if (!validPosition.value) return t(location.error.value ? "autoDashboard.positionError" : "autoDashboard.noPosition");
  if (loading.value) return t("autoDashboard.loading");
  if (scanError.value) return t("autoDashboard.scanError");
  if (scanComplete.value && !cards.value.length) return t(partial.value ? "autoDashboard.emptyPartial" : "autoDashboard.empty");
  return "";
});

const confirmedEmpty = computed(() =>
  scanComplete.value && !!validPosition.value && !loading.value && !scanError.value && !cards.value.length,
);

function requestScan(force = false): void {
  if (force) {
    forceRequested = true;
    activeScan?.abort();
    if (activeScan) nearby.cancelStationScan();
  }
  const point = validPosition.value;
  if (departureController.signal.aborted || activeScan || !point || document.hidden || !location.isAuthorized.value) return;
  if (Date.now() - point.timestamp >= FIX_MAX_AGE_MS) return;
  if (!forceRequested && lastOrigin && !isAutoDashboardMovement(lastOrigin, point)) return;
  forceRequested = false;
  lastOrigin = point;
  const controller = new AbortController();
  activeScan = controller;
  loading.value = true;
  scanError.value = false;
  partial.value = false;
  void scan(point, props.detection, controller.signal).finally(() => {
    if (activeScan !== controller) return;
    activeScan = undefined;
    // Read the latest accepted fix on handover. Intermediate fixes never queue.
    requestScan();
    if (!activeScan) loading.value = false;
  });
}

async function scan(origin: AutoDashboardFix, detection: AutoDashboardDetection, signal: AbortSignal): Promise<void> {
  const current = () => {
    if (signal.aborted || departureController.signal.aborted || !location.isAuthorized.value) return false;
    const latest = validPosition.value;
    return !latest || !isAutoDashboardMovement(origin, latest);
  };

  try {
    nearby.radius.value = detection.radiusMeters;
    await nearby.selectPlace({ lat: origin.lat, lon: origin.lon, provider: "device", label: "AUTO" });
    if (!current()) return;
    if (nearby.error.value) throw new Error("Station catalog unavailable");
    const candidates = collectAutoDashboardCandidates(nearby.stations.value, origin, detection.radiusMeters);
    const oldStations = new Set(cards.value.map((card) => card.candidate.station.id));
    const destinations = selectAutoDashboardRouteStations(candidates, oldStations);
    const point = { lat: origin.lat, lon: origin.lon };
    // ORS handles the whole batch in one call. The preferred provider can
    // fan out per stop, so use it only for the closest unresolved destinations.
    const routes = await getNearbyWalkingRouteMatrix(point, destinations, signal, "ors-only", { persistentCache: false });
    if (!current()) return;
    const routesByStation = new Map(routes.map((route) => [route.id, route]));
    const unresolved = destinations.filter(({ id }) => {
      const route = routesByStation.get(id);
      return !route || route.fallback || route.provider === "straight-line";
    }).slice(0, 8);
    if (unresolved.length) {
      const refined = await getNearbyWalkingRouteMatrix(point, unresolved, signal, "preferred", { persistentCache: false });
      if (!current()) return;
      for (const route of refined) routesByStation.set(route.id, route);
    }
    partial.value = destinations.length < new Set(candidates.map(({ station }) => station.id)).size ||
      routesByStation.size < destinations.length ||
      [...routesByStation.values()].some((route) => route.fallback || route.provider === "straight-line");

    const eligible = candidates.flatMap((candidate) => {
      const route = routesByStation.get(candidate.station.id);
      if (!route || !isAutoDashboardEligible(candidate.line.mode, route.durationSeconds, detection)) return [];
      return [{ candidate, route }];
    }).sort((a, b) => a.route.durationSeconds - b.route.durationSeconds ||
      a.candidate.straightLineMeters - b.candidate.straightLineMeters ||
      a.candidate.key.localeCompare(b.candidate.key));

    const railStopsByLine = new Map<string, number[]>();
    eligible.forEach(({ candidate }, index) => {
      const { id, mode } = candidate.line;
      if (mode !== "TRAM" && mode !== "RER") return;
      const stops = railStopsByLine.get(id) ?? [];
      stops.push(index);
      railStopsByLine.set(id, stops);
    });

    const previous = new Map(cards.value.map((card) => [card.board.id, card]));
    const previousByCandidate = new Map(cards.value.map((card) => [card.candidate.key, card]));
    const resolved = new Map<string, { card: Card; rank: number }>();
    const matchesByLine = new Map<string, Promise<StationSearchOption[]>>();
    const attempted = new Set<number>();

    // Publish each resolved card immediately. Keep existing cards on screen while
    // other stop areas and directions are still resolving.
    function publish(complete: boolean): void {
      const next = [...resolved.values()].sort((a, b) => a.rank - b.rank).map(({ card }) => card);
      if (!complete) {
        const retained = cards.value.filter((card) => !resolved.has(card.board.id));
        next.push(...retained);
      }
      cards.value = next.slice(0, MAX_CARDS);
      for (const card of cards.value) {
        if (!card.updatedAt && !card.error) void refreshCard(card);
      }
    }

    async function resolveCandidate(index: number, rank: number): Promise<boolean> {
      if (!current() || attempted.size >= MAX_BOARD_CANDIDATES) return false;
      attempted.add(index);
      const { candidate, route } = eligible[index]!;
      const freshBoard = await resolveBoard(candidate, matchesByLine, signal, current);
      if (!current()) return false;
      if (!freshBoard) partial.value = true;
      const board = freshBoard ?? previousByCandidate.get(candidate.key)?.board;
      if (!board) return false;
      const existing = resolved.get(board.id);
      if (existing && existing.rank < rank) return true;
      const card = existing?.card ?? previous.get(board.id) ?? reactive<Card>({
        candidate, board, route, origin, expandedDirectionIds: [], loading: false,
      });
      Object.assign(card, { candidate, board, route, origin });
      resolved.set(board.id, { card, rank });
      publish(false);
      return true;
    }

    async function runWorkers<T>(items: readonly T[], work: (item: T, rank: number) => Promise<unknown>) {
      let index = 0;
      await Promise.all(Array.from({ length: Math.min(3, items.length) }, async () => {
        while (current() && index < items.length && attempted.size < MAX_BOARD_CANDIDATES && resolved.size < MAX_CARDS) {
          const rank = index++;
          await work(items[rank]!, rank);
        }
      }));
    }

    const railGroups = [...railStopsByLine.values()];
    await runWorkers(railGroups, async (stops, rank) => {
      for (const index of stops) {
        if (!current() || attempted.size >= MAX_BOARD_CANDIDATES || resolved.size >= MAX_CARDS) break;
        if (await resolveCandidate(index, rank)) break;
      }
    });
    if (!current()) return;

    const remaining = eligible.map((_, index) => index).filter((index) => !attempted.has(index));
    await runWorkers(remaining, (index) => resolveCandidate(index, railGroups.length + index));
    if (!current()) return;
    if (attempted.size >= MAX_BOARD_CANDIDATES && resolved.size < MAX_CARDS && attempted.size < eligible.length) partial.value = true;
    publish(true);
    scanComplete.value = true;
  } catch {
    if (current()) scanError.value = true;
  }
}

async function resolveBoard(
  candidate: AutoDashboardCandidate,
  matchesByLine: Map<string, Promise<StationSearchOption[]>>,
  signal: AbortSignal,
  current: () => boolean,
): Promise<TransitBoardConfig | undefined> {
  const cached = boardCache.get(candidate.key);
  if (cached) return cached;
  const line = toDashboardLineOption(candidate.line);
  if (!line) return undefined;
  let stations = matchesByLine.get(line.navitiaId);
  if (!stations) {
    stations = searchLineStations(line, "", { signal });
    matchesByLine.set(line.navitiaId, stations);
  }
  const source = candidate.station;
  const label = normalizeStationLabel(source.name);
  // Keep the same-name, nearby and line-specific match. A map quay ID is
  // not interchangeable with the official stop-area reference for departures.
  const matches = (await stations.catch(() => [])).filter((station) =>
    station.scheduleStopAreaRef && station.lat !== undefined && station.lon !== undefined &&
    normalizeStationLabel(station.label) === label &&
    getCoordinatesDistanceMeters(source.lat, source.lon, station.lat, station.lon) <= 150,
  );
  if (!current() || matches.length !== 1) return undefined;
  const station = matches[0]!;
  const groups = await fetchDirectionGroupsForStation(line, station, { signal }).catch(() => []);
  if (!current()) return undefined;
  const resolvedGroups = groups.length ? groups : [createFallbackDirectionGroup(station.label)];
  const board = createBoardFromDraft(
    { family: line.family, line: { ...line, ref: idfmLineToSiriRef(line.ref) }, station },
    resolvedGroups.map((group) => group.id === "all-directions"
      ? { ...group, label: t("autoDashboard.allDirections") } : group),
  );
  const result = { ...board, id: `auto-${board.id}` };
  // Retry direction discovery on the next scan after a transient error.
  if (groups.length) {
    if (boardCache.size >= 256) boardCache.delete(boardCache.keys().next().value!);
    boardCache.set(candidate.key, result);
  }
  return result;
}

async function refreshCard(card: Card): Promise<void> {
  const signal = departureController.signal;
  if (signal.aborted || document.hidden || card.loading) return;
  const current = () => !signal.aborted && cards.value.includes(card);
  card.loading = true;
  try {
    const board = typeof props.maxDeparturesPerDirection === "number"
      ? { ...card.board, maxDeparturesPerDirection: props.maxDeparturesPerDirection } : card.board;
    const result = await scheduleDeparture((requestSignal) => {
      if (!current() || document.hidden) return Promise.resolve(undefined);
      return fetchBoardDepartures(board, {
        signal: requestSignal,
        onUpdate: (update) => { if (current() && !requestSignal.aborted) card.result = update; },
      });
    }, signal);
    if (!result) return;
    if (!current()) return;
    card.result = result;
    card.error = undefined;
    card.updatedAt = new Date();
  } catch {
    if (current()) card.error = t("autoDashboard.departuresError");
  } finally {
    card.loading = false;
  }
}

async function refreshDepartures(): Promise<void> {
  await Promise.all(cards.value.map(refreshCard));
}

function walkingLabel(card: Card): string {
  const point = validPosition.value;
  if (!point) return t("autoDashboard.walkingUnavailable");
  const metrics = walkingMetrics(card.route, card.origin, point, card.candidate.station);
  return t(metrics.straightLine ? "autoDashboard.straightDistance"
    : metrics.estimated ? "autoDashboard.estimatedWalkingDistance" : "autoDashboard.walkingDistance",
  { meters: n(metrics.meters), minutes: n(metrics.minutes) });
}

function toggle(card: Card, id: string): void {
  card.expandedDirectionIds = card.expandedDirectionIds.includes(id)
    ? card.expandedDirectionIds.filter((value) => value !== id) : [...card.expandedDirectionIds, id];
}

function onVisibility(): void {
  if (document.hidden) return;
  requestScan();
  void refreshDepartures();
  void refreshCompactTraffic();
}

function activate(): void {
  if (activationRequested || location.isLoading.value || permission.value !== "granted") return;
  requestLocation();
}

function requestLocation(): void {
  activationRequested = true;
  void location.askGeolocation();
}

function refresh(): void {
  if (searching.value) return;
  requestScan(true);
  if (!validPosition.value) requestLocation();
}

function receiveFix(): void {
  if (!location.isAuthorized.value) return;
  const point = readAutoDashboardFix(location.coordinates.value, Date.now(), FIX_MAX_AGE_MS);
  if (!point || point.timestamp < lastFixTimestamp) return;
  lastFixTimestamp = point.timestamp;
  validPosition.value = point;
  if (fixExpiry !== undefined) clearTimeout(fixExpiry);
  fixExpiry = setTimeout(() => { validPosition.value = undefined; }, FIX_MAX_AGE_MS - (Date.now() - point.timestamp));
  requestScan();
}

async function widenSearch(): Promise<void> {
  settingsOpen.value = true;
  await nextTick();
  radiusControl.value?.focus();
}

function changeRadius(event: Event): void {
  emit("update:detection", { ...props.detection, radiusMeters: Number((event.target as HTMLSelectElement).value) });
}

function changeWalkingLimit(mode: AutoDashboardMode, event: Event): void {
  const minutes = Number((event.target as HTMLSelectElement).value);
  emit("update:detection", { ...props.detection, walkingMinutes: { ...props.detection.walkingMinutes, [mode]: minutes } });
}

function prepareLeavingCard(element: Element): void {
  if (!(element instanceof HTMLElement)) return;
  element.inert = true;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = element;
  Object.assign(element.style, {
    left: `${offsetLeft}px`, top: `${offsetTop}px`, width: `${offsetWidth}px`, height: `${offsetHeight}px`,
  });
}

watch(() => location.coordinates.value, receiveFix);
watch([permission, () => location.isLoading.value], activate);
watch(() => location.isAuthorized.value, (authorized) => {
  if (authorized) {
    receiveFix();
    return;
  }
  activeScan?.abort();
  nearby.cancelStationScan();
  validPosition.value = undefined;
  cards.value = [];
  lastOrigin = undefined;
  lastFixTimestamp = 0;
  scanComplete.value = false;
});
watch(() => [props.detection.radiusMeters, ...AUTO_DASHBOARD_MODES.map((mode) => props.detection.walkingMinutes[mode])],
  (next, previous) => { if (next.some((value, index) => value !== previous[index])) requestScan(true); });

onMounted(() => {
  document.addEventListener("visibilitychange", onVisibility);
  needsHeadingPermission.value = typeof DeviceOrientationEvent !== "undefined" &&
    "requestPermission" in DeviceOrientationEvent;
  activate();
  refreshTimer = setInterval(() => { void refreshDepartures(); void refreshCompactTraffic(); }, 60_000);
  positionTimer = setInterval(() => {
    if (document.hidden || !location.isAuthorized.value || location.isLoading.value) return;
    if (!validPosition.value || Date.now() - validPosition.value.timestamp >= 30_000) void location.refresh();
  }, 30_000);
});
onBeforeUnmount(() => {
  departureController.abort();
  activeScan?.abort();
  if (refreshTimer !== undefined) clearInterval(refreshTimer);
  if (positionTimer !== undefined) clearInterval(positionTimer);
  if (fixExpiry !== undefined) clearTimeout(fixExpiry);
  trafficRequest?.abort();
  document.removeEventListener("visibilitychange", onVisibility);
});
</script>

<template>
  <section class="auto-dashboard">
    <div class="auto-dashboard__status">
      <header class="auto-dashboard__header">
        <strong>{{ t("autoDashboard.title") }}</strong>
        <div class="auto-dashboard__actions">
          <button type="button" class="icon-button" :aria-pressed="ultraCompact"
            :aria-label="t('autoDashboard.ultraCompact')" :title="t('autoDashboard.ultraCompact')"
            @click="emit('update:ultra-compact', !ultraCompact)">
            <component :is="ultraCompact ? List : LayoutGrid" :size="19" aria-hidden="true" />
          </button>
          <button v-if="needsHeadingPermission && validPosition && !hasHeading" type="button"
            class="icon-button" :aria-label="t('autoDashboard.enableCompass')"
            :title="t('autoDashboard.enableCompass')" @click="requestPermission">
            <Navigation2 :size="19" aria-hidden="true" />
          </button>
          <button
            type="button" class="icon-button" :aria-label="t('autoDashboard.refresh')"
            :title="t('autoDashboard.refresh')" :disabled="searching || permission === 'checking' || permission === 'unsupported'"
            @click="refresh"
          >
            <RefreshCw :size="19" aria-hidden="true" :class="{ 'auto-dashboard__spinning': searching }" />
          </button>
          <button
            type="button" class="icon-button" :aria-label="t('autoDashboard.detectionSettings')"
            :title="t('autoDashboard.detectionSettings')" :aria-expanded="settingsOpen" :aria-controls="settingsId"
            @click="settingsOpen = !settingsOpen"
          >
            <SlidersHorizontal :size="19" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div v-show="settingsOpen" :id="settingsId" class="auto-dashboard__settings">
        <label>
          {{ t("autoDashboard.radius") }}
          <select ref="radiusControl" :value="detection.radiusMeters" @change="changeRadius">
            <option v-for="radius in AUTO_DASHBOARD_RADII" :key="radius" :value="radius">
              {{ t("autoDashboard.meters", { meters: n(radius) }) }}
            </option>
          </select>
        </label>
        <fieldset>
          <legend>{{ t("autoDashboard.walkingLimits") }}</legend>
          <label v-for="mode in AUTO_DASHBOARD_MODES" :key="mode">
            {{ t(`autoDashboard.modes.${mode}`) }}
            <select :value="detection.walkingMinutes[mode]" @change="changeWalkingLimit(mode, $event)">
              <option v-for="minutes in 30" :key="minutes" :value="minutes">{{ n(minutes) }}</option>
            </select>
          </label>
        </fieldset>
        <button type="button" class="button-secondary" @click="emit('update:detection', DEFAULT_AUTO_DASHBOARD_DETECTION)">
          {{ t("autoDashboard.resetDetection") }}
        </button>
      </div>

      <div class="auto-dashboard__feedback" :class="{ 'auto-dashboard__feedback--radar': showRadar }">
        <div v-if="showRadar" class="auto-dashboard__radar" aria-hidden="true">
          <span v-if="validPosition" class="auto-dashboard__radar-fix"></span>
        </div>
        <p v-if="message" role="status">{{ message }}</p>
      </div>
      <p v-if="partial && validPosition && (cards.length || !loading)" class="auto-dashboard__note">{{ t("autoDashboard.partial") }}</p>
      <div class="auto-dashboard__status-actions">
        <button
          v-if="!validPosition && !locating && permission !== 'unsupported' && permission !== 'checking'"
          type="button" class="button-secondary" @click="requestLocation"
        >
          {{ t(permission === "prompt" || permission === "unknown" ? "autoDashboard.requestLocation" : "autoDashboard.retry") }}
        </button>
        <button v-if="confirmedEmpty" type="button" class="button-secondary" @click="widenSearch">
          {{ t("autoDashboard.widenSearch") }}
        </button>
        <button type="button" class="button-secondary" @click="emit('back')">{{ t("autoDashboard.back") }}</button>
      </div>
    </div>

    <div v-if="ultraCompact" class="auto-dashboard__compact">
      <button v-for="card in cards" :key="card.board.id" type="button" class="auto-dashboard__tile"
        aria-haspopup="dialog" :aria-label="`${card.board.line.shortName} · ${card.board.title} · ${compactDistance(card)}`"
        @click="openDetails(card)">
        <LineTrafficIcon :line="card.board.line" v-bind="getLineTrafficPresentation(trafficReport(card))"
          :ready="!!trafficReport(card)" />
        <span>{{ compactDistance(card) }}</span>
        <AutoStopCompass :source="compass" :stop="card.candidate.station" />
      </button>
    </div>

    <component :is="ultraCompact ? 'dialog' : 'div'" ref="dialog"
      :class="{ 'auto-dashboard__dialog': ultraCompact }" :aria-labelledby="ultraCompact ? detailId : undefined"
      @close="selectedCardId = undefined">
      <div v-if="ultraCompact" class="auto-dashboard__dialog-header">
        <strong :id="detailId">{{ selectedCard?.board.title }}</strong>
        <form method="dialog"><button class="button-secondary" autofocus>{{ t("autoDashboard.closeDetails") }}</button></form>
      </div>
    <TransitionGroup
      tag="div" name="auto-card" class="boards-grid" :class="{ 'boards-grid--list': displayMode === 'list' }"
      @before-leave="prepareLeavingCard"
    >
      <div v-for="card in displayedCards" :key="card.board.id" class="board-drag-item">
        <TransitBoard
          :board="card.board" :departures="card.result?.departures ?? []"
          :direction-groups="cardDirections(card).visible.value"
          :collapsed-direction-ids="cardDirections(card).collapsed.value"
          :loading="card.loading" :error="card.error" :updated-at="card.updatedAt"
          :display-mode="displayMode" :closed-summary-mode="closedSummaryMode" :show-actions="false"
          :show-alarm-action="false" :show-station-change-action="false"
          @toggle-direction="toggle(card, $event)" @show-pattern="dialog?.close?.(); emit('show-pattern', $event)"
        >
          <template #station-details>
            <p class="auto-dashboard__distance">
              {{ walkingLabel(card) }}
              <AutoStopCompass :source="compass" :stop="card.candidate.station" />
            </p>
          </template>
        </TransitBoard>
      </div>
    </TransitionGroup>
    </component>
  </section>
</template>

<style scoped>
.auto-dashboard__compact { display: grid; grid-template-columns: repeat(auto-fit, minmax(5rem, 1fr)); gap: .5rem; }
.auto-dashboard__tile {
  display: grid; justify-items: center; align-content: center; gap: .35rem; min-height: 6rem;
  padding: .5rem; border: 1px solid var(--border); border-radius: var(--radius-md);
  color: var(--ink); background: var(--surface); cursor: pointer; font-weight: 600;
}
.auto-dashboard__dialog {
  width: min(96vw, 40rem); max-height: 90dvh; overflow: auto;
  padding: .75rem; background: var(--surface); color: var(--ink);
  border: 1px solid var(--border); border-radius: var(--radius-md);
}
.auto-dashboard__dialog::backdrop { background: #0008; }
.auto-dashboard__dialog .boards-grid { padding-bottom: 0; }
.auto-dashboard__dialog-header { display: flex; justify-content: space-between; align-items: center; gap: .5rem; margin-bottom: .75rem; }

.auto-dashboard { display: grid; gap: 1rem; grid-template-columns: minmax(0, 1fr); min-width: 0; }
.auto-dashboard .boards-grid { position: relative; min-width: 0; width: 100%; }
.auto-dashboard__status { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md); padding: 1rem; }
.auto-dashboard__header, .auto-dashboard__actions, .auto-dashboard__status-actions { display: flex; gap: .5rem; align-items: center; }
.auto-dashboard__header { justify-content: space-between; }
.auto-dashboard__actions .icon-button { min-width: 44px; min-height: 44px; }
.auto-dashboard__status-actions { flex-wrap: wrap; margin-top: .5rem; }
.auto-dashboard__feedback p, .auto-dashboard__note { margin: .5rem 0; }
.auto-dashboard__note { font-size: .875rem; }
.auto-dashboard__feedback--radar { display: grid; justify-items: center; padding: .75rem 0 .25rem; text-align: center; }
.auto-dashboard__radar {
  position: relative;
  display: grid;
  place-items: center;
  width: 6rem;
  aspect-ratio: 1;
  border: 1px solid var(--border);
  border-radius: 50%;
  overflow: hidden;
  background: repeating-radial-gradient(circle, transparent 0 13px, var(--border) 14px 15px, transparent 16px 17px);
}
.auto-dashboard__radar::before {
  content: "";
  position: absolute;
  inset: 0;
  background: conic-gradient(from 0deg, transparent 75%, color-mix(in srgb, var(--idfm-blue) 38%, transparent));
  animation: auto-rotation 2.4s linear infinite;
}
.auto-dashboard__radar-fix { z-index: 1; width: .55rem; aspect-ratio: 1; border-radius: 50%; background: var(--idfm-blue); }
.auto-dashboard__spinning { animation: auto-rotation 1s linear infinite; }
@keyframes auto-rotation { to { transform: rotate(360deg); } }

.auto-dashboard__settings {
  display: grid;
  justify-items: start;
  gap: 1rem;
  padding: .875rem;
  margin: .5rem 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.auto-dashboard__settings fieldset { display: flex; flex-wrap: wrap; gap: .625rem 1rem; border: 0; padding: 0; margin: 0; min-width: 0; }
.auto-dashboard__settings legend { margin-bottom: .5rem; font-weight: 600; }
.auto-dashboard__settings label { display: grid; gap: .25rem; }
.auto-dashboard__settings select { min-height: 40px; }
.auto-dashboard__distance { margin: .24rem 0 0; color: var(--ink); font-size: .875rem; font-weight: 600; }

.auto-card-move { transition: transform 280ms ease; }
.auto-card-enter-active { transition: opacity 240ms ease, transform 340ms cubic-bezier(.2, .75, .35, 1); }
.auto-card-enter-from { opacity: 0; transform: translateY(6px) scale(.97); }
.auto-card-enter-active :deep(.board) { animation: auto-card-glow 540ms ease-out; }
.auto-card-leave-active { position: absolute; pointer-events: none; transition: opacity 220ms ease, transform 220ms ease; }
.auto-card-leave-to { opacity: 0; transform: translateY(-5px) scale(.98); }
@keyframes auto-card-glow {
  35% { box-shadow: var(--shadow-card), 0 0 1.1rem color-mix(in srgb, var(--line-color) 44%, transparent); }
}
@media (prefers-reduced-motion: reduce) {
  .auto-dashboard__radar::before, .auto-dashboard__spinning, .auto-card-enter-active :deep(.board) { animation: none; }
  .auto-card-move, .auto-card-enter-active, .auto-card-leave-active { transition: none; }
  .auto-card-enter-from, .auto-card-leave-to { transform: none; }
  .auto-card-enter-from { opacity: 1; }
  .auto-card-leave-active { display: none; }
}
</style>
