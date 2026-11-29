/// <reference lib="webworker" />
import { createNeighborhoodGtfsRouter } from "../../../shared/gtfs/routing";
import { NEIGHBORHOOD_TRANSPORT_TIMEOUT_MS } from "../../../shared/gtfs/neighborhoodTimeout";
import { createGtfsTimetableLoader } from "../../../shared/gtfs/timetableRuntime";
import { computeGtfsLineFrequency, getGtfsFrequencyServiceDate } from "../../../shared/gtfs/frequencyComputation";
import { mapFrequencyStops } from "../../../shared/gtfs/frequencyTopology";
import { findGtfsLastDeparture, findGtfsLastService } from "../../../shared/gtfs/lastService";
import { eveningServiceDates, loadEveningService } from "../../../shared/gtfs/eveningService";
import type { GtfsManifest } from "../../../server/services/gtfs/types";
import type { LineTopology } from "../../../server/services/topology/types";
import type { GtfsLineFrequencyResponse } from "../../types/lineFrequency";
import { assertNeighborhoodTimetableAvailable, NeighborhoodGtfsCoverageError, type NeighborhoodJourneysResponse } from "../../features/nearby-stations/neighborhoodJourneys";
import type { NeighborhoodGtfsWorkerDiagnostics, NeighborhoodGtfsWorkerRequest, NeighborhoodGtfsWorkerResponse } from "./neighborhoodGtfsWorkerProtocol";
import { createNeighborhoodGtfsSchedulingQueues } from "./neighborhoodGtfsTaskQueue";
import { createNeighborhoodGtfsWalkingMatrix, type DiagnosticWalkingRoute, type WalkingMatrixObservation } from "./neighborhoodGtfsWalkingMatrix";
import { createNeighborhoodGtfsAssetReader } from "./neighborhoodGtfsAssets";
import { createNetworkScheduler } from "../networkScheduler";
import { createNeighborhoodTimetableCache, selectNeighborhoodCivilTimetable, selectNeighborhoodServiceTimetable } from "./neighborhoodTimetableCache";
import { resolveNightAccess } from "../../../shared/gtfs/nightAccess";

const scope = self as unknown as DedicatedWorkerGlobalScope;
let manifest: { baseUrl: string; expires: number; promise: Promise<GtfsManifest | undefined> } | undefined;
let activeDiagnostics: NeighborhoodGtfsWorkerDiagnostics | undefined;
let coldStart = false;
let measureSharedWalks = false;
const assets = createNeighborhoodGtfsAssetReader();
async function readAsset<T>(baseUrl: string, path: string, diagnostics = activeDiagnostics): Promise<T | undefined> {
  if (diagnostics) diagnostics.assetReads++;
  return observeWorkerStep(diagnostics, "asset", { path }, () => assets<T>(baseUrl, path, coldStart));
}
async function observeWorkerStep<T>(diagnostics: NeighborhoodGtfsWorkerDiagnostics | undefined, task: string, details: Record<string, unknown>, work: () => Promise<T>): Promise<T> {
  if (!diagnostics?.steps) return work();
  const startEpochMs = performance.timeOrigin + performance.now();
  let status: "ready" | "error" = "ready";
  try { return await work(); } catch (error) {
    status = "error";
    details.failure = { cause: error instanceof Error && error.name === "TimeoutError" ? "timeout"
      : error instanceof Error && error.name === "AbortError" ? "cancelled" : "exception" };
    throw error;
  }
  finally {
    const endEpochMs = performance.timeOrigin + performance.now();
    diagnostics.steps.push({ task, startEpochMs, endEpochMs, durationMs: Math.round(endEpochMs - startEpochMs), status, details });
  }
}
const runtime = {
  getManifest: async (baseUrl: string, diagnostics = activeDiagnostics) => {
    if (!manifest || manifest.baseUrl !== baseUrl || manifest.expires <= Date.now()) {
      const promise = readAsset<GtfsManifest>(baseUrl, "current.json", diagnostics);
      manifest = { baseUrl, expires: Date.now() + 60_000, promise };
      void promise.catch(() => { if (manifest?.promise === promise) manifest = undefined; });
    }
    return manifest.promise;
  },
  isEnabled: () => true, cacheEpoch: () => 0, readJson: readAsset,
};
const timetable = createGtfsTimetableLoader<string>(runtime);
const loadTimetable = createNeighborhoodTimetableCache(timetable.loadForDate);
const matrix = createNeighborhoodGtfsWalkingMatrix();
// One central station can generate hundreds of independent pedestrian matrices.
// Limit their disk reads and HTTP submissions before they enter Chrome's queues.
const backgroundWalking = createNetworkScheduler(3, NEIGHBORHOOD_TRANSPORT_TIMEOUT_MS);
const referenceWalking = createNetworkScheduler(2, NEIGHBORHOOD_TRANSPORT_TIMEOUT_MS);
const walkingPairIds = new Map<string, string>();
const walkingWorkerId = crypto.randomUUID();
let nextWalkingPair = 0;
async function observedMatrix(baseUrl: string, diagnostics: NeighborhoodGtfsWorkerDiagnostics,
  origin: Parameters<typeof matrix>[1], destinations: Parameters<typeof matrix>[2],
  options: { reverse?: boolean; phase?: WalkingMatrixObservation["phase"] } = {}) {
  const phase = options.phase ?? (destinations.some(to => (to as typeof to & { walkingPhase?: string }).walkingPhase === "final-line-access")
    ? "final-line-access" : options.reverse ? "egress" : "initial-access");
  const pairIds = diagnostics.steps ? destinations.map(to => {
    const from = options.reverse ? to : origin, end = options.reverse ? origin : to;
    const key = JSON.stringify([baseUrl, from.lon, from.lat, end.lon, end.lat]);
    if (!walkingPairIds.has(key)) walkingPairIds.set(key, `${walkingWorkerId}:${++nextWalkingPair}`);
    return walkingPairIds.get(key)!;
  }) : [];
  const requests: WalkingMatrixObservation[] = [];
  const details: Record<string, unknown> = { phase, destinations: destinations.length, reverse: options.reverse === true,
    pairIds: [...new Set(pairIds)], proxyRequests: requests };
  return observeWorkerStep(diagnostics, "walking-matrix", details, async () => {
    const schedule = diagnostics.purpose === "transport-benchmark" || options.phase === "initial-access"
      ? referenceWalking : backgroundWalking;
    const routes = await schedule(signal => matrix(baseUrl, origin, destinations, { ...options, phase, coldStart, measureSharedWalks, signal,
      observeRequest: request => requests.push(request),
      observeStorage: available => { details.persistentStorageAvailable = available; },
      observe: (cached, reused, examined) => {
        diagnostics.matrixCalls++;
        if (cached) diagnostics.matrixCacheHits++;
        diagnostics.walkingPairsReused += reused;
        diagnostics.walkingPairsExamined = (diagnostics.walkingPairsExamined ?? 0) + examined;
        diagnostics.walkingPairsRequested += examined - reused;
        details.reusedPairs = reused; details.requestedPairs = examined - reused;
      } }));
    details.verified = routes.filter(route => !route.fallback).length;
    details.estimated = routes.filter(route => route.fallback).length;
    details.providers = [...new Set(routes.map(route => route.provider))];
    details.datasetVersions = [...new Set(routes.map(route => route.datasetVersion).filter(Boolean))];
    details.unavailabilityReasons = [...new Set(routes.filter(route => route.fallback).map(route => route.unavailabilityReason ?? "unavailable"))];
    const upstream = new Map<string, NonNullable<DiagnosticWalkingRoute["walkingDiagnostic"]>>();
    for (const route of routes) {
      const d = route.walkingDiagnostic;
      // Only the explicitly safe schema crosses the diagnostic boundary.
      if (d) upstream.set(`${d.requestId}:${d.cacheState}:${d.cause}`, { source: d.source, phase: d.phase, cause: d.cause,
        requestId: d.requestId, httpStatus: d.httpStatus, observedAt: d.observedAt, queuedMs: d.queuedMs,
        durationMs: d.durationMs, retryAfterMs: d.retryAfterMs, cacheState: d.cacheState });
    }
    details.providerResponses = [...upstream.values()];
    if (details.estimated) details.estimatedPairs = routes.flatMap((route, i) => route.fallback ? [{ destination: destinations[i],
      pairId: pairIds[i], durationSeconds: route.durationSeconds, provider: route.provider, reason: route.unavailabilityReason ?? "unavailable",
      diagnostic: route.walkingDiagnostic && upstream.get(`${route.walkingDiagnostic.requestId}:${route.walkingDiagnostic.cacheState}:${route.walkingDiagnostic.cause}`) }] : []);
    return routes;
  });
}
type RoutingContext = { baseUrl: string; diagnostics: NeighborhoodGtfsWorkerDiagnostics; isCancelled: () => boolean };
const route = createNeighborhoodGtfsRouter<RoutingContext>({
  ...runtime,
  isCancelled: context => context.isCancelled(),
  getManifest: context => runtime.getManifest(context.baseUrl, context.diagnostics),
  readJson: <T>(context: RoutingContext, path: string) => readAsset<T>(context.baseUrl, path, context.diagnostics),
  matrix: (context, origin, destinations, options) => observedMatrix(context.baseUrl, context.diagnostics, origin, destinations, options),
});

const topologies = new Map<string, Promise<LineTopology | undefined>>();
async function topology(baseUrl: string, lineId: string, version: string): Promise<LineTopology | undefined> {
  const key = `${baseUrl}:${lineId}:${version}`;
  if (!topologies.has(key)) {
    const request = (async () => {
      try {
        const url = new URL(`/api/lines/${encodeURIComponent(lineId)}/topology`, baseUrl);
        url.searchParams.set("gtfsVersion", version);
        const response = await fetch(url, { signal: AbortSignal.timeout(NEIGHBORHOOD_TRANSPORT_TIMEOUT_MS) });
        if (!response.ok) return undefined;
        const value = await response.json() as LineTopology;
        return Array.isArray(value.stations) && Array.isArray(value.segments) && Array.isArray(value.patterns) ? value : undefined;
      } catch { return undefined; }
    })();
    topologies.set(key, request);
    void request.then(value => {
      if (!value && topologies.get(key) === request) topologies.delete(key);
    });
    while (topologies.size > 8) topologies.delete(topologies.keys().next().value!);
  }
  return topologies.get(key)!;
}
const frequencies = new Map<string, GtfsLineFrequencyResponse>();
async function frequency(baseUrl: string, lineId: string, serviceDate = getGtfsFrequencyServiceDate()): Promise<GtfsLineFrequencyResponse> {
  const current = await runtime.getManifest(baseUrl);
  const version = `${current?.timetable?.path}:${current?.cacheGeneration}`;
  const key = `${baseUrl}:${lineId}:${serviceDate}:${version}`;
  if (frequencies.has(key)) return frequencies.get(key)!;
  const [timetableData, lineTopology] = await Promise.all([
    loadTimetable(baseUrl, lineId, serviceDate, version),
    observeWorkerStep(activeDiagnostics, "topology", { lineId }, () => topology(baseUrl, lineId, version)),
  ]);
  const loaded = selectNeighborhoodCivilTimetable(timetableData);
  const profile = computeGtfsLineFrequency({ lineId, serviceDate, timetable: loaded, topology: lineTopology });
  if (profile.status === "ready" && profile.topologyAvailable) frequencies.set(key, profile);
  while (frequencies.size > 16) frequencies.delete(frequencies.keys().next().value!);
  return profile;
}
async function lastService(baseUrl: string, request: Extract<NeighborhoodGtfsWorkerRequest, { kind: "last-service" }>) {
  const serviceDate = request.serviceDate ?? getGtfsFrequencyServiceDate();
  const current = await runtime.getManifest(baseUrl), version = `${current?.timetable?.path}:${current?.cacheGeneration}`;
  const loaded = selectNeighborhoodServiceTimetable(await loadTimetable(baseUrl, request.lineId, serviceDate, version), serviceDate);
  assertNeighborhoodTimetableAvailable(loaded.status, serviceDate);
  const stopIds = loaded.index && loaded.status === "ready" ? mapFrequencyStops(loaded.index.stops, await topology(baseUrl, request.lineId, version)) : new Map<string,string>();
  const data = { status: loaded.status,
    stops: (loaded.index?.stops ?? []).map(stop => ({ id: stop.id, parentId: stop.parentId, name: stop.name, topologyId: stopIds.get(stop.id) })),
    trips: loaded.trips,
  };
  return request.departure && request.stationId
    ? findGtfsLastDeparture(data, request.stationId, request.departure.destinationId, request.departure.arriveBy)
    : findGtfsLastService(data, request.stationId);
}

async function eveningService(baseUrl: string, request: Extract<NeighborhoodGtfsWorkerRequest, { kind: "evening-service" }>, isCancelled: () => boolean) {
  const date = request.serviceDate ?? getGtfsFrequencyServiceDate();
  const current = await runtime.getManifest(baseUrl);
  const coverage = current?.timetable;
  const version = coverage && `${coverage.path}:${current.cacheGeneration}`;
  const lineTopology = version ? await topology(baseUrl, request.lineId, version) : undefined;
  let mappedStops: Map<string, string> | undefined;
  return loadEveningService({
    dates: coverage ? eveningServiceDates(date, coverage) : [date],
    station: request.station,
    topology: lineTopology,
    assertCurrent: () => { if (isCancelled()) throw new DOMException("Obsolete evening service", "AbortError"); },
    loadDay: async serviceDate => {
      const loaded = await timetable.loadForDate(baseUrl, request.lineId, serviceDate, { serviceDayOnly: true });
      const stops = loaded.index?.stops ?? [];
      if (loaded.status === "ready") mappedStops ??= mapFrequencyStops(stops, lineTopology);
      return { status: loaded.status, datasetVersion: loaded.manifest?.datasetVersion,
        stops: stops.map(stop => ({ ...stop, topologyId: mappedStops?.get(stop.id) })), trips: loaded.trips };
    },
  });
}

// Route batches overlap their street-network waits, sharing the same routing
// trees and in-flight assets. Timetables still retain one normalized line.
const queues = createNeighborhoodGtfsSchedulingQueues();
scope.addEventListener("message", (event: MessageEvent<NeighborhoodGtfsWorkerRequest>) => {
  const message = event.data;
  if (message.kind === "cancel") { queues.cancel(message.id); return; }
  if (message.kind === "refresh-manifest") { manifest = undefined; return; }
  coldStart = message.coldStart === true;
  measureSharedWalks = message.measureSharedWalks === true;
  const { id, baseUrl } = message, enqueued = performance.now();
  // Parks/shops/hospitals keep one slot; their egress HTTP matrices cannot
  // occupy all the transport slots. All destinations are still computed.
  const queue = queues.select(message.kind, message.kind === "routes" ? message.request.purpose : undefined);
  queue.enqueue(id, async isCancelled => {
    const started = performance.now();
    const diagnostics: NeighborhoodGtfsWorkerDiagnostics = { kind: message.kind, queueMs: Math.round(started - enqueued), taskMs: 0, assetReads: 0, matrixCalls: 0, matrixCacheHits: 0, walkingPairsReused: 0, walkingPairsRequested: 0 };
    if (message.debug) { diagnostics.enqueuedEpochMs = performance.timeOrigin + enqueued; diagnostics.startedEpochMs = performance.timeOrigin + started; diagnostics.steps = []; }
    if (message.kind === "routes") { diagnostics.purpose = message.request.purpose; diagnostics.destinations = message.request.destinations.length; }
    if (message.kind === "night-access") diagnostics.purpose = "night-transport";
    if (message.kind !== "routes") activeDiagnostics = diagnostics;
    try {
      const payload = message.kind === "night-access" ? await resolveNightAccess(message.request, {
        loadLine: async (lineId, date) => {
          const current = await runtime.getManifest(baseUrl);
          return selectNeighborhoodCivilTimetable(await loadTimetable(baseUrl, lineId, date, `${current?.timetable?.path}:${current?.cacheGeneration}`));
        },
        matrix: (origin, destinations) => observedMatrix(baseUrl, diagnostics, origin, destinations, { phase: "night-access" }),
        assertCurrent: () => { if (isCancelled()) throw new DOMException("Obsolete night access", "AbortError"); },
      }) : message.kind === "frequency" ? await frequency(baseUrl, message.lineId, message.serviceDate)
        : message.kind === "last-service" ? await lastService(baseUrl, message)
        : message.kind === "evening-service" ? await eveningService(baseUrl, message, isCancelled)
        : await route({ baseUrl, diagnostics, isCancelled }, message.request);
      if (message.kind === "routes") {
        const routing = (payload as NeighborhoodJourneysResponse).diagnostics;
        diagnostics.cacheHit = routing?.cacheHit;
        diagnostics.scannedConnections = routing?.scannedConnections;
        if (message.debug) diagnostics.excludedFeederAccesses = routing?.excludedFeederAccesses;
      }
      diagnostics.taskMs = Math.round(performance.now() - started);
      if (message.debug) diagnostics.endedEpochMs = performance.timeOrigin + performance.now();
      if (!isCancelled()) scope.postMessage({ id, payload, diagnostics } satisfies NeighborhoodGtfsWorkerResponse);
      else if (message.debug) scope.postMessage({ id, cancelled: true, diagnostics } satisfies NeighborhoodGtfsWorkerResponse);
    }
    catch (error) {
      diagnostics.taskMs = Math.round(performance.now() - started);
      if (message.debug) diagnostics.endedEpochMs = performance.timeOrigin + performance.now();
      if (!isCancelled()) scope.postMessage({ id, error: error instanceof Error ? error.message : "GTFS routing failed",
        uncoveredServiceDate: error instanceof NeighborhoodGtfsCoverageError ? error.serviceDate : undefined, diagnostics } satisfies NeighborhoodGtfsWorkerResponse);
      else if (message.debug) scope.postMessage({ id, cancelled: true, diagnostics } satisfies NeighborhoodGtfsWorkerResponse);
    } finally { if (activeDiagnostics === diagnostics) activeDiagnostics = undefined; }
  });
});
