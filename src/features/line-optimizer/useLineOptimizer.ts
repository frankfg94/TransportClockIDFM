import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import {
  useAddressBook,
  toAddressBookPoint,
  type AddressBookEntry,
} from "../address-book/addressBook";
import { createIgnTransportMapGeocoder } from "../../services/geocoding/ign";
import { searchNavitiaDestinationPoints } from "../../services/idfm";
import type { GeocoderPoint } from "../transport-map/contracts/geocoder";
import { DEFAULT_OPTIMIZER_SETTINGS } from "./lineOptimizer";
import { createLineOptimizerProvider, type LineOptimizerResult } from "./lineOptimizerProvider";
import { optimizerNameKey, type LineOptimizerConfig } from "./optimizerConfig";
import { parisDateTime, turboTime } from "../nearby-stations/travelTurbo";

// A geocoder can return unrelated streets when it cannot find the requested address.
// For numbered addresses, require the number and street to match before routing.
export function matchingAddress(query: string, points: GeocoderPoint[]): GeocoderPoint | undefined {
  const street = query.split(",")[0]!.replace(/\b\d{5}\b.*$/, "").trim();
  if (!/^\d+\b/.test(street)) return points[0];
  const key = optimizerNameKey(street);
  const fullKey = optimizerNameKey(query);
  const hasLocality = fullKey !== key;
  const postcode = query.match(/\b\d{5}\b/)?.[0];
  const withoutPostcode = (value: string) => value.replace(/\b\d{5}\b/g, "").replace(/\s+/g, " ").trim();
  const addressKey = withoutPostcode(fullKey);
  return points.find((point) => {
    const label = optimizerNameKey(point.label ?? point.address);
    if (postcode && postcode !== point.postcode && !label.split(" ").includes(postcode)) return false;
    if (withoutPostcode(label) === addressKey) return true;
    return !hasLocality && (label === key || label.startsWith(`${key} `));
  });
}

export function resolveOptimizerStart(simulationTime: string, now: number): number {
  if (!simulationTime) return now;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(simulationTime)) throw new Error("optimizer-invalid-time");
  const civil = `${parisDateTime(now).slice(0, 8)}T${simulationTime.replace(":", "")}00`;
  const simulated = turboTime(civil);
  // Reject nonexistent civil times at the spring daylight-saving change.
  if (simulated === undefined || parisDateTime(simulated) !== civil) throw new Error("optimizer-invalid-time");
  return simulated;
}

export function useLineOptimizer(config: LineOptimizerConfig) {
  const addressBook = useAddressBook();
  const geocoder = createIgnTransportMapGeocoder();
  const provider = createLineOptimizerProvider();
  const originQuery = ref(config.defaultOrigin);
  const destinationQuery = ref(config.defaultDestination);
  const originPoint = shallowRef<GeocoderPoint>();
  const destinationPoint = shallowRef<GeocoderPoint>();
  const reversed = ref(false);
  const corridor = computed(() => reversed.value ? {
    ...config,
    mode: config.connectingMode,
    lineCode: config.connectingLineCode,
    connectingMode: config.mode,
    connectingLineCode: config.lineCode,
  } : config);
  const settings = ref({ ...DEFAULT_OPTIMIZER_SETTINGS, ...(config.destinationOptimizer ? { walkSeconds: undefined, transferSeconds: undefined, preferSemiDirect: false, minimizeBusTransfers: true, limitConnections: true } : {}) });
  const result = shallowRef<LineOptimizerResult>();
  const status = ref<"idle" | "loading" | "ready" | "partial" | "empty" | "error">("idle");
  const errorPhase = ref<"locations" | "journeys" | "simulation">("locations");
  // Empty means live mode; a simulation uses today’s civil time in Paris.
  const simulationTime = ref("");
  const now = ref(Date.now());
  const candidates = computed(
    () => result.value?.candidates.filter((candidate) => candidate.leaveAt >= now.value) ?? [],
  );
  const winner = computed(() => candidates.value[0]);
  let generation = 0;
  let controller: AbortController | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let clockTimer: ReturnType<typeof setInterval> | undefined;
  let active = false;
  let enabled = false;
  let resolveOriginAsStation = false;

  function stop() {
    generation++;
    controller?.abort();
    clearTimeout(refreshTimer);
  }
  function invalidate() {
    stop();
    enabled = false;
    result.value = undefined;
    status.value = "idle";
  }
  watch(
    originQuery,
    () => {
      originPoint.value = undefined;
      resolveOriginAsStation = false;
      settings.value.walkSeconds = undefined;
      invalidate();
    },
    { flush: "sync" },
  );
  watch(
    destinationQuery,
    () => {
      destinationPoint.value = undefined;
      invalidate();
    },
    { flush: "sync" },
  );
  watch(settings, invalidate, { deep: true, flush: "sync" });
  watch(simulationTime, () => {
    invalidate();
    now.value = Date.now();
  }, { flush: "sync" });

  function selectPoint(point: GeocoderPoint, side: "origin" | "destination") {
    if (side === "origin") {
      originQuery.value = point.label ?? point.address ?? originQuery.value;
      originPoint.value = point;
    } else {
      destinationQuery.value = point.label ?? point.address ?? destinationQuery.value;
      destinationPoint.value = point;
    }
    void refresh();
  }

  function selectAddress(entry: AddressBookEntry, side: "origin" | "destination") {
    selectPoint({ ...toAddressBookPoint(entry), label: entry.address || entry.name }, side);
  }

  function swapEndpoints() {
    const origin = originPoint.value;
    const destination = destinationPoint.value;
    const previousOriginQuery = originQuery.value;
    originQuery.value = destinationQuery.value;
    destinationQuery.value = previousOriginQuery;
    originPoint.value = destination;
    destinationPoint.value = origin;
    reversed.value = !reversed.value;
    resolveOriginAsStation = !destination;
    settings.value.walkSeconds = undefined;
    invalidate();
    if (originQuery.value.trim() && destinationQuery.value.trim()) void refresh();
  }

  async function resolveDestination(query: string, signal: AbortSignal): Promise<GeocoderPoint | undefined> {
    const stations = await searchNavitiaDestinationPoints(
      query,
      { includeStations: true, count: 8 },
      { signal },
    );
    signal.throwIfAborted();
    const exact = stations.filter(
      (station) => optimizerNameKey(station.label) === optimizerNameKey(query),
    );
    if (exact.length === 1) return exact[0];
    if (!config.destinationOptimizer && optimizerNameKey(query) === optimizerNameKey(config.defaultDestination)) return undefined;
    return matchingAddress(query, await geocoder.geocode(query, signal));
  }

  async function refresh() {
    stop();
    enabled = true;
    const token = generation;
    controller = new AbortController();
    const signal = controller.signal;
    status.value = "loading";
    errorPhase.value = "locations";
    try {
      const actualNow = Date.now();
      if (simulationTime.value) errorPhase.value = "simulation";
      let start = resolveOptimizerStart(simulationTime.value, actualNow);
      now.value = start;
      errorPhase.value = "locations";
      const originText = originQuery.value.trim();
      const destinationText = destinationQuery.value.trim();
      if (!originText || !destinationText)
        throw new Error("optimizer-location-required");
      const [origin, destination] = await Promise.all([
        originPoint.value ?? (resolveOriginAsStation
          ? resolveDestination(originText, signal)
          : geocoder.geocode(originText, signal).then((points) => matchingAddress(originText, points))),
        destinationPoint.value ?? resolveDestination(destinationText, signal),
      ]);
      signal.throwIfAborted();
      if (!origin || !destination) throw new Error("optimizer-location-unresolved");
      if (token !== generation) return;
      originPoint.value = origin;
      destinationPoint.value = destination;
      errorPhase.value = "journeys";
      if (!simulationTime.value) start = now.value = Date.now();
      const next = await provider.analyze({
        config: corridor.value,
        origin,
        destination,
        settings: { ...settings.value },
        start,
        signal,
      });
      signal.throwIfAborted();
      if (token !== generation) return;
      now.value = simulationTime.value ? start : Date.now();
      result.value = next;
      status.value = !candidates.value.length ? "empty" : next.complete ? "ready" : "partial";
    } catch {
      if (token !== generation || signal.aborted) return;
      status.value = "error";
    } finally {
      if (token === generation && active && enabled && !document.hidden) {
        // Errors wait for an explicit retry, including upstream quota failures.
        if (status.value !== "error" && !simulationTime.value) refreshTimer = setTimeout(() => void refresh(), 30_000);
      }
    }
  }
  function visibilityChanged() {
    if (document.hidden) {
      stop();
      if (status.value === "loading") status.value = "idle";
    } else if (active && enabled && (!simulationTime.value || status.value === "idle")) void refresh();
  }
  onMounted(() => {
    active = true;
    document.addEventListener("visibilitychange", visibilityChanged);
    clockTimer = setInterval(() => {
      if (!simulationTime.value) now.value = Date.now();
    }, 1000);
    if (!document.hidden) void refresh();
  });
  onBeforeUnmount(() => {
    active = false;
    stop();
    clearInterval(clockTimer);
    document.removeEventListener("visibilitychange", visibilityChanged);
  });
  return {
    originQuery,
    destinationQuery,
    originPoint,
    destinationPoint,
    reversed,
    settings,
    result,
    status,
    errorPhase,
    simulationTime,
    candidates,
    winner,
    now,
    selectAddress,
    selectPoint,
    swapEndpoints,
    refresh,
  };
}
