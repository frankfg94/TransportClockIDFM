import { computed, ref, shallowRef, watch } from "vue";
import { beginVerdictDebugTask } from "../../services/verdictDebugTimeline";
import type { GeocoderPoint } from "../transport-map/contracts/geocoder";
import { isNearbyJourneyTransitSection } from "./nearbyJourneyTiming";
import type { TravelRoutesProvider } from "./nearbyHeavyTransports";
import type { NeighborhoodInformationalCriterion } from "./neighborhood/criterionRegistry";
import { AIRPORT_CATALOGUE, selectRegionalAirports } from "./neighborhood/criteria/transport/airportCatalogue";
import { buildAirportAccessFacts, describeAirport, probeAirportAccesses, type AirportAccessResult } from "./neighborhood/criteria/transport/airports";

export function useVerdictAirports(options: {
  origin: { readonly value: GeocoderPoint | undefined };
  datetime: { readonly value: string };
  gtfsVersion: { readonly value: string };
  calendarReady: { readonly value: boolean };
  historical: { readonly value: boolean };
  provider: TravelRoutesProvider;
}) {
  const airports = selectRegionalAirports();
  const accesses = airports.flatMap(airport => airport.accesses);
  const results = shallowRef<ReadonlyMap<string, AirportAccessResult>>(new Map());
  const durationMs = ref<number>();

  const rows = computed(() => options.origin.value ? airports.map(airport => describeAirport(airport,
    airport.accesses.map(access => results.value.get(access.id) ?? { access, status: "loading" }))) : []);
  const facts = computed(() => buildAirportAccessFacts(rows.value));
  const loading = computed(() => Boolean(options.origin.value) && accesses.length > results.value.size);
  const progress = computed(() => ({ done: results.value.size, total: accesses.length }));
  const waitingForTimetable = computed(() => loading.value && !options.calendarReady.value);
  const criterion = computed<NeighborhoodInformationalCriterion>(() => {
    const ready = rows.value.filter(row => row.status === "ready").length;
    const failures = [...results.value.values()].filter(result => result.status === "error").length;
    const limited = failures > 0 || rows.value.some(row => row.estimated) || options.historical.value;
    const status = !options.origin.value ? "idle" : loading.value ? "loading"
      : ready ? ready === airports.length && !limited ? "ready" : "degraded"
      : failures ? "error" : "unavailable";
    return {
      id: "airport-access", labelKey: "nearbyStations.neighborhoodScore.airports.title", status,
      durationMs: durationMs.value,
      datasets: [
        { id: "airport-catalogue", required: false, status: airports.length ? "ready" : "missing", source: AIRPORT_CATALOGUE.trafficSource },
        { id: "airport-journeys", required: false, durationMs: durationMs.value,
          status: loading.value ? "loading" : failures ? "error" : ready < airports.length || !ready ? "missing"
            : options.historical.value ? "stale" : "ready" },
      ],
    };
  });

  watch(() => [options.origin.value?.lon, options.origin.value?.lat, options.datetime.value,
    options.gtfsVersion.value, options.calendarReady.value], async (_, __, onCleanup) => {
    results.value = new Map();
    durationMs.value = undefined;
    const origin = options.origin.value;
    if (!origin || !options.calendarReady.value || !accesses.length) return;
    const controller = new AbortController();
    const datetime = options.datetime.value;
    const started = performance.now();
    const finish = beginVerdictDebugTask("airport-access", "journeys", {
      datetime, destinations: accesses.length, catalogue: AIRPORT_CATALOGUE.reviewedOn,
    });
    onCleanup(() => { controller.abort(); finish("cancelled"); });
    await probeAirportAccesses({
      airports, origin, datetime, provider: options.provider, signal: controller.signal,
      onResult(result) { results.value = new Map(results.value).set(result.access.id, result); },
    });
    if (controller.signal.aborted) return;
    durationMs.value = Math.round(performance.now() - started);
    finish(criterion.value.status === "error" ? "error" : "ready", { status: criterion.value.status });
  }, { immediate: true });

  const debug = computed(() => ({
    ...criterion.value,
    catalogue: AIRPORT_CATALOGUE,
    datetime: options.datetime.value,
    gtfsVersion: options.gtfsVersion.value,
    progress: progress.value,
    airports: rows.value.map(({ airport, journey, ...row }) => ({
      ...airport, ...row,
      results: airport.accesses.map(access => {
        const result = results.value.get(access.id);
        if (result?.status !== "ready") return result ?? { access, status: "loading" };
        return {
          access, status: result.status, durationMs: result.durationMs,
          journeyId: result.journey.id, datasetVersion: result.journey.datasetVersion,
          durationSeconds: result.journey.durationSeconds,
        };
      }),
      lines: journey?.sections.filter(isNearbyJourneyTransitSection).map(
        ({ lineId, lineCode, lineMode, fromName, toName }) => ({ lineId, lineCode, lineMode, fromName, toName }),
      ),
    })),
  }));
  return { rows, facts, loading, waitingForTimetable, progress, criterion, debug };
}

export type VerdictAirports = ReturnType<typeof useVerdictAirports>;
