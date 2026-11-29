import type { NearbyWalkingRoute, NearbyWalkingMatrixDestination } from "../../src/features/nearby-stations/nearbyWalkingRoutes";
import { gunzipSync } from "fflate";
import type { NearbyJourney, NearbyJourneyPoint, NearbyJourneySection } from "../../src/features/nearby-stations/nearbyHeavyTransports";
import type { NeighborhoodJourneysRequest, NeighborhoodJourneysResponse } from "../../src/features/nearby-stations/neighborhoodJourneys";
import { haversineMeters, createStraightLineWalkingRoute } from "../../src/features/nearby-stations/nearbyWalkingRoutes";
import { isGtfsServiceActive, shiftGtfsDate } from "./timetableCalendar";
import type { GtfsManifest } from "../../server/services/gtfs/types";
import { CONNECTION_COLUMNS, type GtfsRoutingIndex, type GtfsRoutingShard } from "./routingTypes";
import { scanConnections, routingSections, type RoutingConnection, type RoutingConnectionBatch, type RoutingNode, type RoutingFootpath, type ConnectionScanResult, type TransitArrival } from "./connectionScan";
import { gtfsServiceEpoch, parisCivilEpoch, parisDateTime } from "./routingTime";
import { prefetchGtfsConnectionBatch } from "./connectionPrefetch";
import { NEARBY_HEAVY_FEEDER_WALK_MAX_SECONDS } from "../../src/features/nearby-stations/nearbyHeavyTransportRules";
import { createFinalLineAccessResolver } from "./finalLineAccess";

export const NEIGHBORHOOD_ROUTING_HORIZON_SECONDS = 4 * 3600;
const WALK_RADIUS_METERS = 1200;
const CONNECTION_BATCH_SIZE = 1024;
const SHARD_PREFETCH_COUNT = 3;
export interface NeighborhoodGtfsRuntime<Context> {
  getManifest(context: Context): Promise<GtfsManifest | undefined>;
  isEnabled(context: Context): boolean;
  /** Cancels only this subscriber; shared origin trees keep loading. */
  isCancelled?(context: Context): boolean;
  cacheEpoch(): number;
  readJson<T>(context: Context, path: string): Promise<T | undefined>;
  matrix(context: Context, origin: NearbyJourneyPoint, destinations: NearbyWalkingMatrixDestination[], options?: { reverse?: boolean; phase?: "initial-access" }): Promise<NearbyWalkingRoute[]>;
}
export function createNeighborhoodGtfsRouter<Context>(runtime: NeighborhoodGtfsRuntime<Context>) {
let indexCache: { key: string; promise: Promise<GtfsRoutingIndex | undefined> } | undefined;
const trees = new Map<string, { expires: number; promise: Promise<ConnectionScanResult> }>();
function assertCurrent(context: Context): void {
  if (runtime.isCancelled?.(context)) throw new DOMException("GTFS route subscriber cancelled", "AbortError");
}

function coordinate(stop: GtfsRoutingIndex["stops"][number]): NearbyJourneyPoint | undefined {
  return Number.isFinite(stop.lon) && Number.isFinite(stop.lat) ? { lon: stop.lon!, lat: stop.lat! } : undefined;
}
function walkingSection(from: NearbyJourneyPoint, to: NearbyJourneyPoint, seconds: number, estimated = false, route?: NearbyWalkingRoute): NearbyJourneySection {
  const name = (point: NearbyJourneyPoint) => {
    const metadata = point as NearbyJourneyPoint & { name?: string; label?: string };
    return metadata.name ?? metadata.label;
  };
  return { type: "walking", mode: "walking", durationSeconds: seconds, timingSource: estimated ? "estimated" : "schedule",
    fromPoint: { lon: from.lon, lat: from.lat }, toPoint: { lon: to.lon, lat: to.lat },
    ...(name(from) ? { fromName: name(from) } : {}), ...(name(to) ? { toName: name(to) } : {}),
    ...(route ? { distanceMeters: route.distanceMeters, walkingProvider: route.provider, walkingDatasetVersion: route.datasetVersion,
      walkingUnavailabilityReason: route.unavailabilityReason,
      ...(!route.fallback && route.coordinates.length >= 2 ? { geometry: route.coordinates } : {}) } : {}) };
}
const transferGraphs = new WeakMap<GtfsRoutingIndex, ReturnType<typeof buildFootpaths>>();
function buildFootpaths(index: GtfsRoutingIndex) {
  const offsets = new Uint32Array(index.stops.length + 1);
  for (const [from] of index.transfers) offsets[from + 1]!++;
  for (let i = 1; i < offsets.length; i++) offsets[i]! += offsets[i - 1]!;
  const edges = new Int32Array(index.transfers.length * 2), pathwayEdges = new Uint8Array(index.transfers.length);
  const pathwayIndices = new Set(index.pathwayTransferIndices ?? []), cursor = offsets.slice(), margins = new Map<number, number>();
  const restrictedOrigins = new Set<number>();
  for (const [ordinal, [from, to, seconds]] of index.transfers.entries()) {
    const position = cursor[from]!++ * 2; edges[position] = to; edges[position + 1] = seconds;
    pathwayEdges[position / 2] = Number(pathwayIndices.has(ordinal));
    if (from === to) margins.set(from, seconds);
    if (seconds < 0) restrictedOrigins.add(from);
  }
  const parents = new Map<string, number[]>();
  for (const i of index.boardingStops) {
    const stop = index.stops[i]!;
    if (!stop.parentId) continue;
    const group = parents.get(stop.parentId) ?? []; group.push(i); parents.set(stop.parentId, group);
  }
  const byStop = new Map<number, typeof index.scopedTransfers>();
  for (const rule of index.scopedTransfers) { const list = byStop.get(rule.from) ?? []; list.push(rule); byStop.set(rule.from, list); }
  const scopedTrips = new Set(index.scopedTransfers.flatMap(rule => rule.fromTrip ? [rule.fromTrip] : []));
  const scopedRoutes = new Set(index.scopedTransfers.flatMap(rule => rule.fromRoute ? [rule.fromRoute] : []));
  const paths = { get(from: number): Iterable<RoutingFootpath> {
    return (function* () {
      const a = coordinate(index.stops[from]!); if (!a) return;
      const seen = new Set<number>();
      const path = (to: number, seconds: number, estimated: boolean, minimum = !estimated): RoutingFootpath => ({
        to, seconds, allowsInitialAccess: !estimated && !minimum, get section() { return {
          ...walkingSection(a, coordinate(index.stops[to]!)!, seconds, estimated),
          fromStopPointId: index.stops[from]!.id, toStopPointId: index.stops[to]!.id,
          fromStopAreaId: index.stops[from]!.parentId, toStopAreaId: index.stops[to]!.parentId,
          ...(minimum ? { transferDurationSource: "gtfs-minimum" as const } : {}),
        }; },
      });
      for (let i = offsets[from]!; i < offsets[from + 1]!; i++) {
        const to = edges[i * 2]!, seconds = edges[i * 2 + 1]!;
        seen.add(to);
        if (to === from || !coordinate(index.stops[to]!)) continue;
        // A route/trip-specific permission can override a generic prohibition.
        // Boarding still checks the matching rule against the actual two trips.
        const permitted = (byStop.get(from) ?? []).filter(rule => rule.to === to && rule.seconds >= 0);
        const duration = seconds >= 0 ? seconds : permitted.length ? Math.min(...permitted.map(rule => rule.seconds)) : -1;
        if (duration >= 0) yield path(to, duration, false, !pathwayEdges[i]);
      }
      for (const rule of byStop.get(from) ?? []) if (rule.to !== from && rule.seconds >= 0 && !seen.has(rule.to) && coordinate(index.stops[rule.to]!)) {
        seen.add(rule.to); yield path(rule.to, rule.seconds, false);
      }
      for (const to of parents.get(index.stops[from]!.parentId ?? "") ?? []) {
        if (to === from || seen.has(to)) continue;
        const b = coordinate(index.stops[to]!);
        if (b) yield path(to, Math.ceil(haversineMeters(a, b) / (80 / 60)) + 120, true);
      }
    })();
  } };
  const context = (from: TransitArrival) => byStop.has(from.stop) || restrictedOrigins.has(from.stop)
    ? `${from.stop}:${scopedRoutes.has(from.routeId ?? "") ? from.routeId : ""}:${scopedTrips.has(from.tripId ?? "") ? from.tripId : ""}` : "transfer";
  const transferRule = (from: TransitArrival, to: Pick<RoutingConnection, "from" | "routeId" | "tripId">) => {
    let selected: number | undefined, specificity = -1;
    for (const rule of byStop.get(from.stop) ?? []) {
      if (rule.to !== to.from || rule.fromRoute && rule.fromRoute !== from.routeId || rule.toRoute && rule.toRoute !== to.routeId || rule.fromTrip && rule.fromTrip !== from.tripId || rule.toTrip && rule.toTrip !== to.tripId) continue;
      const rank = (rule.fromTrip || rule.toTrip ? 4 : 0) + (rule.fromRoute ? 1 : 0) + (rule.toRoute ? 1 : 0);
      if (rank > specificity || rank === specificity && rule.seconds === -1) { specificity = rank; selected = rule.seconds; }
    }
    if (selected !== undefined) return selected;
    // Reuse the compact directed graph instead of retaining another map with
    // one string key for every transfer in the complete regional catalogue.
    let generic: number | undefined;
    for (let i = offsets[from.stop]!; i < offsets[from.stop + 1]!; i++) {
      if (edges[i * 2] === to.from && !pathwayEdges[i]) generic = edges[i * 2 + 1];
    }
    return generic;
  };
  return { paths, margins, transferRule, context, finalLineAccess: createFinalLineAccessResolver(index) };
}

function lineAccessNodes(index: GtfsRoutingIndex, tree: ConnectionScanResult, stationStops: readonly number[], lineId: string, end: number): RoutingNode[] {
  const servingStops = tree.stopsByLine.get(lineId);
  const targets = new Set(stationStops.filter(stop => servingStops?.has(stop)));
  const result = new Set<RoutingNode>();
  const add = (node: RoutingNode | undefined) => {
    if (!node || node.arrival > end) return;
    // Access ends where the line is joined, before boarding that line.
    for (let previous: RoutingNode | undefined = node; previous; previous = previous.previous) {
      if (previous.section.lineId === lineId) return;
    }
    result.add(node);
  };
  for (const stop of targets) {
    add(tree.accessLabels.get(stop));
    const walkingAccess = tree.labels.get(stop);
    if (walkingAccess && !walkingAccess.transferOrigin) add(walkingAccess);
    for (const node of [tree.platformLabels.get(stop), ...(tree.tramPlatformLabels.get(stop)?.values() ?? []),
      ...(tree.feederLabels.get(stop)?.values() ?? []), ...(tree.nightLabels.get(stop)?.values() ?? [])]) {
      if (node?.section.type === "public_transport") add(node);
    }
  }
  const graph = transferGraphs.get(index)!;
  for (const stop of stationStops) {
    const arrivals = new Set([tree.platformLabels.get(stop), ...(tree.tramPlatformLabels.get(stop)?.values() ?? []),
      ...(tree.feederLabels.get(stop)?.values() ?? []), ...(tree.nightLabels.get(stop)?.values() ?? [])]);
    // Preserve the final platform transfer even if the scan's earliest label
    // at the target was reached by riding the target line from another stop.
    for (const path of graph.paths.get(stop)) {
      if (!targets.has(path.to) || path.seconds < 0) continue;
      for (const node of arrivals) {
        if (!node || node.section.type !== "public_transport") continue;
        const minimum = node.transferOrigin ? graph.transferRule(node.transferOrigin, { from: path.to, routeId: lineId }) : undefined;
        if (minimum !== undefined && minimum < 0) continue;
        const seconds = Math.max(path.seconds, minimum ?? 0);
        if ((node.walkingSeconds ?? 0) + seconds > 1200) continue;
        add({ previous: node, arrival: node.arrival + seconds, walkingSeconds: (node.walkingSeconds ?? 0) + seconds,
          transferOrigin: node.transferOrigin, tramFeederLineId: node.tramFeederLineId, tramBoardingWalkingSeconds: node.tramBoardingWalkingSeconds,
          section: { ...path.section, durationSeconds: seconds,
            ...(seconds > path.seconds ? { transferDurationSource: "gtfs-minimum" as const } : {}),
            fromName: index.stops[stop]!.name, toName: index.stops[path.to]!.name } });
      }
    }
  }
  return [...result];
}

function nearbyStops(index: GtfsRoutingIndex, point: NearbyJourneyPoint, limit: number) {
  const candidates: Array<{ id: number; point: NearbyJourneyPoint; distance: number }> = [];
  for (const id of index.boardingStops) {
    const stop = index.stops[id]!;
    if (stop.lat === undefined || stop.lon === undefined || Math.abs(stop.lat - point.lat) > .012 || Math.abs(stop.lon - point.lon) > .02) continue;
    const position = coordinate(stop)!;
    const distance = haversineMeters(point, position);
    if (distance <= WALK_RADIUS_METERS) candidates.push({ id, point: position, distance });
  }
  return candidates.sort((a, b) => a.distance - b.distance || a.id - b.id).slice(0, limit);
}

async function* dayConnections(event: Context, manifest: GtfsManifest, index: GtfsRoutingIndex, day: string, start: number, end: number, modes: NeighborhoodJourneysRequest["allowedModes"]): AsyncGenerator<RoutingConnectionBatch> {
  const anchor = gtfsServiceEpoch(day);
  const active = index.services.map(service => isGtfsServiceActive(service, day));
  if (!active.some(Boolean)) return;
  const hours = Object.keys(index.hours).map(Number).filter(hour => anchor + (hour + 1) * 3600 > start && anchor + hour * 3600 <= end).sort((a, b) => a - b);
  const files = hours.flatMap(hour => index.hours[String(hour)]!);
  const prefetched = new Map<number, Promise<GtfsRoutingShard | undefined>>();
  for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
    for (let next = fileIndex; next < Math.min(files.length, fileIndex + SHARD_PREFETCH_COUNT); next++) {
      if (prefetched.has(next)) continue;
      const filename = files[next]!;
      if (!/^\d+-\d+\.json$/u.test(filename)) throw new Error("Invalid GTFS routing shard path");
      const promise = runtime.readJson<GtfsRoutingShard>(event, `${manifest.routing!.path}/${filename}`);
      void promise.catch(() => {});
      prefetched.set(next, promise);
    }
    const shard = await prefetched.get(fileIndex)!;
    prefetched.delete(fileIndex);
    if (!shard || shard.schemaVersion !== 1 || shard.encoding !== "gzip-base64-u32le" || shard.count > 65_536 || shard.count < 0) throw new Error("GTFS routing shard unavailable");
    const encoded = atob(shard.data);
    const compressed = new Uint8Array(encoded.length);
    for (let i = 0; i < encoded.length; i++) compressed[i] = encoded.charCodeAt(i);
    const binary = gunzipSync(compressed);
    if (binary.length !== shard.count * CONNECTION_COLUMNS * 4) throw new Error("Invalid GTFS routing shard length");
    const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
    const tripNames = new Map(shard.trips.map(([id, name, headsign]) => [id, { name, headsign, key: `${day}:${id}` }]));
    let batch: RoutingConnection[] = [];
    for (let i = 0; i < shard.count; i++) {
      const offset = i * CONNECTION_COLUMNS * 4;
      if (!active[view.getUint32(offset + 20, true)]) continue;
      const line = index.lines[view.getUint32(offset + 24, true)];
      if (!line || modes?.length && !modes.includes(line.mode)) continue;
      const departure = anchor + view.getUint32(offset + 8, true), arrival = anchor + view.getUint32(offset + 12, true);
      if (departure < start || departure > end) continue;
      const from = view.getUint32(offset, true), to = view.getUint32(offset + 4, true), flags = view.getUint32(offset + 28, true), trip = tripNames.get(view.getUint32(offset + 16, true));
      if (!index.stops[from] || !index.stops[to] || !trip || arrival < departure) throw new Error("Invalid GTFS connection");
      let section: NearbyJourneySection | undefined;
      batch.push({ from, to, departure, arrival, routeId: line.id, tripId: trip.name, tripKey: trip.key, pickup: flags & 3, dropOff: (flags >> 2) & 3, last: Boolean(flags & 16),
        get section() { return section ??= { type: "public_transport", stopCount: 1, timingSource: "schedule", mode: line.mode.toLowerCase(), lineMode: line.mode, lineId: line.id, lineCode: line.code, lineColor: line.color,
          durationSeconds: arrival - departure,
          vehicleJourneyId: `${day}:${trip.name}`, direction: trip.headsign, mission: trip.headsign, fromStopPointId: index.stops[from]!.id, toStopPointId: index.stops[to]!.id,
          fromStopAreaId: index.stops[from]!.parentId, toStopAreaId: index.stops[to]!.parentId,
          fromName: index.stops[from]!.name, toName: index.stops[to]!.name, fromPoint: coordinate(index.stops[from]!), toPoint: coordinate(index.stops[to]!) }; } });
      if (batch.length === CONNECTION_BATCH_SIZE) { yield batch; batch = []; }
    }
    if (batch.length) yield batch;
  }
}

async function* connections(event: Context, manifest: GtfsManifest, index: GtfsRoutingIndex, serviceDate: string, start: number, modes: NeighborhoodJourneysRequest["allowedModes"]) {
  const iterators: AsyncGenerator<RoutingConnectionBatch>[] = [];
  const lookback = Math.floor(index.maxTimeSeconds / 86400);
  for (let delta = -lookback; delta <= 1; delta++) {
    const day = shiftGtfsDate(serviceDate, delta);
    if (day < manifest.routing!.startDate || day > manifest.routing!.endDate) continue;
    iterators.push(dayConnections(event, manifest, index, day, start, start + NEIGHBORHOOD_ROUTING_HORIZON_SECONDS, modes));
  }
  const heads = await Promise.all(iterators.map(it => it.next()));
  const positions = iterators.map(() => 0);
  let batch: RoutingConnection[] = [];
  while (true) {
    let best = -1;
    for (let i = 0; i < heads.length; i++) if (!heads[i]!.done && (best < 0 || heads[i]!.value[positions[i]!]!.departure < heads[best]!.value[positions[best]!]!.departure)) best = i;
    if (best < 0) break;
    batch.push(heads[best]!.value[positions[best]!]!);
    positions[best]!++;
    if (positions[best] === heads[best]!.value.length) { heads[best] = await iterators[best]!.next(); positions[best] = 0; }
    if (batch.length === CONNECTION_BATCH_SIZE) { yield batch; batch = []; }
  }
  if (batch.length) yield batch;
}

async function routeNeighborhoodJourneys(event: Context, request: NeighborhoodJourneysRequest): Promise<NeighborhoodJourneysResponse> {
  const epoch = parisCivilEpoch(request.datetime), start = epoch / 1000, serviceDate = request.datetime.slice(0, 8);
  const manifest = await runtime.getManifest(event);
  const base: NeighborhoodJourneysResponse = { source: "gtfs", serviceDate, searchHorizonSeconds: NEIGHBORHOOD_ROUTING_HORIZON_SECONDS, datasetVersion: manifest?.datasetVersion, routingPath: manifest?.routing?.path, destinations: [] };
  const unavailable = (status: "missing" | "out-of-coverage") => ({ ...base, destinations: request.destinations.map(d => ({ id: d.id, status, journeys: [] })) });
  if (!runtime.isEnabled(event) || !manifest?.routing || manifest.routing.schemaVersion !== 1 || !/^routing\/v1\/[a-f0-9]{64}\/[a-zA-Z0-9-]+$/u.test(manifest.routing.path)) return unavailable("missing");
  const versionKey = `${runtime.cacheEpoch()}:${manifest.routing.path}:${manifest.cacheGeneration}`;
  if (indexCache?.key !== versionKey) {
    trees.clear();
    const promise = runtime.readJson<GtfsRoutingIndex>(event, `${manifest.routing.path}/index.json`);
    indexCache = { key: versionKey, promise };
    void promise.catch(() => {
      if (indexCache?.promise === promise) indexCache = undefined;
    });
  }
  const indexPromise = indexCache.promise;
  const index = await indexPromise;
  assertCurrent(event);
  if (!index || index.schemaVersion !== 1 || !index.stops.length || !index.lines.length) {
    if (indexCache?.promise === indexPromise) indexCache = undefined;
    return unavailable("missing");
  }
  if (serviceDate < manifest.routing.startDate || (serviceDate > manifest.routing.endDate
    && start > gtfsServiceEpoch(manifest.routing.endDate) + index.maxTimeSeconds)) return unavailable("out-of-coverage");
  const key = JSON.stringify([versionKey, request.origin.lon, request.origin.lat, request.datetime, [...(request.allowedModes ?? [])].sort(), request.directOnly === true]);
  for (const [k, value] of trees) if (value.expires <= Date.now()) trees.delete(k);
  let entry = trees.get(key);
  const cacheHit = Boolean(entry), calculationStart = performance.now();
  if (!entry) {
    const promise = (async () => {
      const stream = prefetchGtfsConnectionBatch(connections(event, manifest, index, serviceDate, start, request.allowedModes));
      const nearby = nearbyStops(index, request.origin, 64);
      const routes = await runtime.matrix(event, request.origin, nearby.map(s => ({ ...s.point, id: String(s.id) })), { phase: "initial-access" });
      const access = new Map<number, RoutingNode>();
      for (const route of routes) {
        if (route.durationSeconds > 20 * 60) continue;
        const id = Number(route.id), point = coordinate(index.stops[id]!);
        if (!point) continue;
        access.set(id, { arrival: start + route.durationSeconds, walkingSeconds: route.durationSeconds, section: {
          ...walkingSection(request.origin, { ...point, name: index.stops[id]!.name } as NearbyJourneyPoint, route.durationSeconds, route.fallback, route),
          toStopPointId: index.stops[id]!.id, toStopAreaId: index.stops[id]!.parentId,
        } });
      }
      let graph = transferGraphs.get(index);
      if (!graph) { graph = buildFootpaths(index); transferGraphs.set(index, graph); index.transfers = []; }
      const { paths, margins, transferRule, context } = graph;
      return scanConnections(stream, access, paths, margins, transferRule, context,
        { arrival: start + NEIGHBORHOOD_ROUTING_HORIZON_SECONDS, walkingSeconds: 1200,
          feederWalkingSeconds: NEARBY_HEAVY_FEEDER_WALK_MAX_SECONDS, feederTravelSeconds: NEIGHBORHOOD_ROUTING_HORIZON_SECONDS,
          directOnly: request.directOnly });
    })();
    entry = { expires: Date.now() + 10 * 60_000, promise };
    trees.set(key, entry);
    while (trees.size > 2) trees.delete(trees.keys().next().value!);
    promise.catch(() => { if (trees.get(key)?.promise === promise) trees.delete(key); });
  }
  const tree = await entry.promise;
  // An obsolete page probe can join a useful tree, then release its queue slot
  // without issuing dozens of destination-specific pedestrian matrices.
  assertCurrent(event);
  base.diagnostics = { scannedConnections: tree.scannedConnections, calculationMs: Math.round(performance.now() - calculationStart), cacheHit,
    excludedFeederAccesses: tree.excludedFeederAccesses };
  base.destinations = await Promise.all(request.destinations.map(async destination => {
    const officialRef = destination.destinationRef?.replace(/^(stop_area|stop_point):/u, "");
    const officialStops = officialRef ? index.boardingStops.filter(id => index.stops[id]!.id === officialRef || index.stops[id]!.parentId === officialRef) : [];
    const lineAccess = destination.destinationLineId !== undefined;
    const targetLineId = lineAccess ? index.lines.find(line => line.id === destination.destinationLineId
      || line.id === destination.destinationLineId!.replace(/^line:/u, ""))?.id : undefined;
    const platformArrival = destination.arrivalAtPlatform === true && officialStops.length > 0;
    const stationCandidates = officialStops.length ? officialStops.map(id => ({ id, point: coordinate(index.stops[id]!)! })).filter(s => Boolean(s.point)) : nearbyStops(index, destination, 32);
    const arrivals = platformArrival ? tree.platformLabels : request.directOnly ? tree.transitLabels : tree.labels;
    const arrivalWithWalk = (stop: typeof stationCandidates[number]) => arrivals.get(stop.id)!.arrival
      + (request.directOnly && !platformArrival ? createStraightLineWalkingRoute(stop.point, destination).durationSeconds : 0);
    const candidates = stationCandidates.filter(s => arrivals.has(s.id))
      .map(stop => ({ stop, rank: arrivalWithWalk(stop) }))
      .sort((a, b) => a.rank - b.rank).slice(0, 16).map(({ stop }) => stop);
    // Matrix is directed: egress walks from each stop towards the destination.
    const egress = platformArrival || lineAccess ? [] : await runtime.matrix(event, destination, candidates.map(c => ({ ...c.point, id: String(c.id) })), { reverse: true });
    assertCurrent(event);
    // FINAL ACCESS ONLY: physical walking below must never alter the shared
    // scan's intermediate transfer constraints or complete destination routes.
    const physical = transferGraphs.get(index)!;
    const routes: RoutingNode[] = lineAccess
      ? targetLineId ? physical.finalLineAccess
        ? await physical.finalLineAccess({ tree, stationStops: stationCandidates.map(stop => stop.id), lineId: targetLineId,
          origin: request.origin, start, end: start + NEIGHBORHOOD_ROUTING_HORIZON_SECONDS, nearbyAccessFeeders: destination.nearbyAccessFeeders,
          matrix: (origin, targets, options) => runtime.matrix(event, origin, targets, options),
          assertCurrent: () => assertCurrent(event), transferRule: physical.transferRule })
        : lineAccessNodes(index, tree, stationCandidates.map(stop => stop.id), targetLineId, start + NEIGHBORHOOD_ROUTING_HORIZON_SECONDS) : []
      : candidates.flatMap((candidate, i) => {
      if (platformArrival) {
        // For the same arrival/line, retain its shortest direct access path
        // before the general earliest-arrival path is deduplicated.
        const walk = tree.labels.get(candidate.id);
        return [...(tree.feederLabels.get(candidate.id)?.values() ?? []), tree.platformLabels.get(candidate.id), ...(tree.tramPlatformLabels.get(candidate.id)?.values() ?? []), ...(tree.nightLabels.get(candidate.id)?.values() ?? []),
          walk && !walk.transferOrigin ? walk : undefined]
          .filter((node): node is RoutingNode => Boolean(node));
      }
      const route = egress[i]!;
      if (route.durationSeconds > 20 * 60) return [];
      const alternatives = [tree.labels.get(candidate.id), tree.transitLabels.get(candidate.id), ...(tree.tramLabels.get(candidate.id)?.values() ?? []), ...(tree.nightLabels.get(candidate.id)?.values() ?? [])].filter((node): node is RoutingNode => Boolean(node));
      return alternatives.map(previous => ({ previous, arrival: previous.arrival + route.durationSeconds,
        section: { ...walkingSection(candidate.point, destination, route.durationSeconds, route.fallback, route),
          fromStopPointId: index.stops[candidate.id]!.id, fromStopAreaId: index.stops[candidate.id]!.parentId } } satisfies RoutingNode));
    });
    const direct = createStraightLineWalkingRoute(request.origin, destination);
    // A direct walk is only offered for a genuinely nearby target, and is explicitly estimated.
    if (!lineAccess && !request.directOnly && direct.distanceMeters <= WALK_RADIUS_METERS) {
      const route = (await runtime.matrix(event, request.origin, [{ ...destination, id: destination.id }]))[0]!;
      if (route.durationSeconds <= 20 * 60) routes.push({ arrival: start + route.durationSeconds, section: walkingSection(request.origin, destination, route.durationSeconds, route.fallback, route) });
    }
    const unverifiedFinal = (node: RoutingNode) => {
      for (let n: RoutingNode | undefined = node; n; n = n.previous) if (n.section.finalLineAccess && n.section.finalLineAccess.status !== "documented") return 1;
      return 0;
    };
    const sorted = routes.filter(node => node.arrival <= start + NEIGHBORHOOD_ROUTING_HORIZON_SECONDS)
      .sort((a, b) => (lineAccess ? unverifiedFinal(a) - unverifiedFinal(b) : 0) || a.arrival - b.arrival);
    const signatures = new Set<string>(), journeys: NearbyJourney[] = [];
    for (const node of sorted) {
      const sections = routingSections(node);
      // Only the reference preview needs street polylines for ordinary access
      // walks. Keep bulk station/venue results and final-line access as before.
      if (request.purpose !== "transport-benchmark" && !request.directOnly) {
        for (const section of sections) if (section.type === "walking" && !section.finalLineAccess) delete section.geometry;
      }
      const transit = sections.filter(s => s.type === "public_transport");
      if (request.directOnly && transit.length !== 1) continue;
      // Different boarding stops on the same lines can have very different
      // access walks. Preserve them until the nearest-access rule is applied.
      const first = transit[0], tramBoarding = first?.lineMode === "TRAM" || first?.lineMode === "CABLE";
      const signature = transit.map(s => s.lineId).join(":") + (tramBoarding ? `@${first.fromStopPointId ?? ""}` : "");
      if (signatures.has(signature)) continue;
      signatures.add(signature);
      let time = start;
      for (const section of sections) { section.departureDateTime = parisDateTime(time * 1000); time += section.durationSeconds; section.arrivalDateTime = parisDateTime(time * 1000); }
      const partial = Boolean(officialRef && !officialStops.length) || index.hasConditionalService || sections.some(s => s.timingSource === "estimated");
      // Provider batch ordinals depend on which independent task starts first.
      // Journey identity belongs to its actual destination/time, not that order.
      journeys.push({ id: `gtfs:${manifest.routing!.path}:${request.datetime}:${destination.lon},${destination.lat}:${destination.destinationRef ?? ""}${lineAccess ? `:line:${targetLineId ?? ""}` : ""}:${node.arrival}:${signature}`, status: partial ? "partial" : "theoretical", source: "gtfs", datasetVersion: manifest.datasetVersion, durationSeconds: node.arrival - start, departureDateTime: request.datetime, arrivalDateTime: parisDateTime(node.arrival * 1000), transferCount: Math.max(0, sections.filter(s => s.type === "public_transport").length - 1), sections });
    }
    return { id: destination.id, status: !journeys.length ? "outside-search-window" as const : journeys.some(j => j.status === "partial") ? "partial" as const : "ready" as const, journeys };
  }));
  return base;
}

return routeNeighborhoodJourneys;
}
