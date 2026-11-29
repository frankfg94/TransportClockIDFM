import { computed, onMounted, ref, shallowRef, watch } from "vue";
import { beginVerdictDebugTask } from "../../services/verdictDebugTimeline";
import type { GeocoderPoint } from "../transport-map/contracts/geocoder";
import type { TravelRoutesProvider } from "./nearbyHeavyTransports";
import { isNearbyJourneyTransitSection } from "./nearbyJourneyTiming";
import type { NeighborhoodInformationalCriterion } from "./neighborhood/criterionRegistry";
import {
  fetchLeisureCatalogue, leisureCoverage, measureLeisureWalks, probeLeisureTransit, selectLeisureHubs,
  type LeisureCatalogue, type LeisureTransit, type LeisureWalk, type SelectedLeisureHub,
} from "./neighborhood/criteria/leisureHubs";

const CRITERION_ID = "leisure-hubs";
const ADDITIONAL_BATCH_SIZE = 8;

interface LeisureRun {
  catalogue: "loading" | "ready" | "missing" | "error";
  candidates: SelectedLeisureHub[];
  additional: SelectedLeisureHub[];
  requested: ReadonlySet<string>;
  transit: ReadonlyMap<string, LeisureTransit>;
  walks: ReadonlyMap<string, LeisureWalk>;
  sources?: LeisureCatalogue["sources"];
  detected?: { local: number; parks: number };
  durationMs?: number;
  catalogueMs?: number;
  error?: string;
}

function startRun(): LeisureRun {
  return { catalogue: "loading", candidates: [], additional: [], requested: new Set(), transit: new Map(), walks: new Map() };
}

export function useVerdictLeisureHubs(options: {
  origin: { readonly value: GeocoderPoint | undefined };
  datetime: { readonly value: string };
  gtfsVersion: { readonly value: string };
  calendarReady: { readonly value: boolean };
  historical: { readonly value: boolean };
  provider: TravelRoutesProvider;
  createServerProvider?: () => TravelRoutesProvider;
}) {
  const mounted = ref(false);
  onMounted(() => { mounted.value = true; });
  const run = shallowRef<LeisureRun>(startRun());
  let catalogue: LeisureCatalogue | undefined;
  const additionalOpen = ref(false);
  let calculateAdditional: (() => Promise<void>) | undefined;
  function setAdditionalOpen(open: boolean) {
    additionalOpen.value = open;
    if (open) void calculateAdditional?.();
  }
  const measuredRow = (candidate: SelectedLeisureHub) => ({
    ...candidate,
    transit: run.value.transit.get(candidate.hub.id) ?? { status: candidate.accesses.length ? "loading" : "noAccess" } as LeisureTransit,
    walk: candidate.walkTo ? run.value.walks.get(candidate.hub.id) ?? { status: "loading" } as LeisureWalk : undefined,
  });
  const rows = computed(() => run.value.candidates.map(measuredRow));
  const additionalRows = computed(() => run.value.additional.map(candidate => {
    const row = measuredRow(candidate);
    return !run.value.requested.has(row.hub.id) && row.accesses.length
      ? { ...row, transit: { status: "unmeasured" as const }, walk: undefined }
      : row;
  }));
  const progress = computed(() => {
    const candidates = rows.value;
    return { done: candidates.filter(row => row.transit.status !== "loading" && row.walk?.status !== "loading").length,
      total: candidates.length };
  });
  const loading = computed(() => !!options.origin.value
    && (run.value.catalogue === "loading" || (run.value.candidates.length > 0 && run.value.durationMs === undefined)));
  const outcome = computed(() => {
    if (!options.origin.value) return "idle";
    if (loading.value) return "loading";
    if (run.value.catalogue === "error") return "error";
    if (run.value.catalogue === "missing") return "insufficient";
    if (!rows.value.length) return additionalRows.value.length ? "ready" : "empty";
    const documented = rows.value.filter(row => row.transit.status === "ready" || row.walk?.status === "ready");
    const errors = rows.value.some(row => row.transit.status === "error" || row.walk?.status === "error");
    if (!documented.length) return errors ? "error" : "insufficient";
    if (errors || options.historical.value || documented.length < rows.value.length
      || rows.value.some(row => row.transit.status !== "ready" || row.transit.estimated || row.walk?.status === "insufficient")) return "partial";
    return "ready";
  });
  const criterion = computed<NeighborhoodInformationalCriterion>(() => {
    const data = run.value;
    const status = outcome.value === "empty" ? "ready" : outcome.value === "insufficient" ? "unavailable"
      : outcome.value === "partial" ? "degraded" : outcome.value;
    const transitError = rows.value.find(row => row.transit.status === "error")?.transit;
    const transitReady = rows.value.some(row => row.transit.status === "ready");
    return {
      id: CRITERION_ID, labelKey: "nearbyStations.neighborhoodScore.leisureHubs.title", status, durationMs: data.durationMs,
      datasets: [
        { id: "leisure-catalogue", required: false, status: data.catalogue, durationMs: data.catalogueMs,
          source: "https://www.openstreetmap.org/copyright", error: data.error },
        { id: "leisure-journeys", required: false,
          status: loading.value ? "loading" : transitError ? "error" : !transitReady ? "missing" : options.historical.value ? "stale" : "ready",
          durationMs: data.durationMs === undefined ? undefined : data.durationMs - (data.catalogueMs ?? 0),
          error: transitError?.status === "error" ? transitError.error : undefined },
      ],
    };
  });

  watch(() => [mounted.value, options.origin.value?.lon, options.origin.value?.lat, options.datetime.value,
    options.gtfsVersion.value, options.calendarReady.value], async (_, __, cleanup) => {
    calculateAdditional = undefined;
    const origin = options.origin.value;
    if (!origin || !mounted.value) {
      run.value = startRun();
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const datetime = options.datetime.value;
    const finish = beginVerdictDebugTask(CRITERION_ID, "catalogue-and-access", { datetime });
    cleanup(() => { controller.abort(); finish("cancelled"); });
    run.value = startRun();
    try {
      const loaded = catalogue ?? await fetchLeisureCatalogue(signal);
      signal.throwIfAborted();
      catalogue = loaded;
      const covered = leisureCoverage(origin, loaded);
      const selection = covered ? selectLeisureHubs(origin, loaded) : undefined;
      run.value = { ...run.value, catalogue: covered ? "ready" : "missing", candidates: selection?.candidates ?? [],
        additional: selection?.additional ?? [],
        sources: loaded.sources, catalogueMs: elapsed(), detected: selection?.detected };
    } catch (cause) {
      if (signal.aborted) return;
      run.value = { ...run.value, catalogue: "error", error: cause instanceof Error ? cause.message : "leisure-catalogue-unavailable",
        catalogueMs: elapsed() };
    }
    const candidates = run.value.candidates;
    const additional = run.value.additional;
    if ((candidates.length > 0 || additional.length > 0) && !options.calendarReady.value) return;
    const setTransit = (id: string, result: LeisureTransit) => {
      if (!signal.aborted) run.value = { ...run.value, transit: new Map(run.value.transit).set(id, result) };
    };
    const setWalk = (id: string, result: LeisureWalk) => {
      if (!signal.aborted) run.value = { ...run.value, walks: new Map(run.value.walks).set(id, result) };
    };
    const serverProvider = options.createServerProvider?.();
    const calculate = (candidates: SelectedLeisureHub[], preferServer = false) => Promise.all([
      probeLeisureTransit({ origin, datetime, provider: options.provider, serverProvider,
        preferServer, candidates, signal, onResult: setTransit }),
      measureLeisureWalks(origin, candidates, signal, setWalk).catch(() => {
        for (const { hub, walkTo } of candidates) if (walkTo) setWalk(hub.id, { status: "error" });
      }),
    ]);
    const initial = calculate(candidates);
    let calculating = false;
    let preferServer = false;
    calculateAdditional = async () => {
      if (calculating || signal.aborted) return;
      calculating = true;
      try {
        while (additionalOpen.value && !signal.aborted) {
          const batch = additional.filter(({ hub, accesses }) => accesses.length && !run.value.requested.has(hub.id))
            .slice(0, ADDITIONAL_BATCH_SIZE);
          if (!batch.length) return;
          const ids = batch.map(({ hub }) => hub.id);
          run.value = { ...run.value, requested: new Set([...run.value.requested, ...ids]) };
          const finishBatch = beginVerdictDebugTask(CRITERION_ID, "additional-access", { ids, datetime });
          await calculate(batch, preferServer).finally(() => finishBatch(signal.aborted ? "cancelled"
            : ids.every(id => run.value.transit.get(id)?.status === "error") ? "error" : "ready"));
          if (!signal.aborted) preferServer ||= ids.some(id => {
            const transit = run.value.transit.get(id);
            return transit?.status === "ready" && transit.serverFallback;
          });
        }
      } finally {
        calculating = false;
      }
    };
    if (additionalOpen.value) void calculateAdditional();
    await initial;
    if (signal.aborted) return;
    run.value = { ...run.value, durationMs: elapsed() };
    finish(outcome.value === "error" ? "error" : "ready", { status: outcome.value, ...progress.value });
  }, { immediate: true });

  const debug = computed(() => ({
    ...criterion.value, outcome: outcome.value, datetime: options.datetime.value, version: options.gtfsVersion.value,
    sources: run.value.sources, detected: run.value.detected, progress: progress.value,
    hubs: [...rows.value, ...additionalRows.value.filter(row => run.value.requested.has(row.hub.id))]
      .map(({ hub, distanceMeters, accesses, transit, walk }) => ({
      ...hub, distanceMeters: Math.round(distanceMeters), accesses, walk,
      transit: transit.status !== "ready" ? transit : { status: transit.status, access: transit.access, estimated: transit.estimated,
        elapsedSeconds: transit.elapsedSeconds, serverFallback: transit.serverFallback, arrivalDateTime: transit.journey.arrivalDateTime, journeyId: transit.journey.id,
        lines: transit.journey.sections.filter(isNearbyJourneyTransitSection).map(
          ({ lineId, lineCode, lineMode, fromName, toName }) => ({ lineId, lineCode, lineMode, fromName, toName }),
        ),
      },
    })),
  }));
  return { rows, additionalRows, additionalOpen, setAdditionalOpen,
    outcome, criterion, loading, progress, debug };
}

export type VerdictLeisureHubs = ReturnType<typeof useVerdictLeisureHubs>;
