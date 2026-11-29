import { getNearbyWalkingRouteMatrix } from "../../../../services/nearbyWalkingRoutes";
import { placeDistanceMeters } from "../../../../services/places/compiledPlaces";
import type { GeocoderPoint } from "../../../transport-map/contracts/geocoder";
import { NeighborhoodGtfsCoverageError } from "../../neighborhoodJourneys";
import {
  analyzeNearbyJourneyTiming, hasEstimatedNearbyJourney, isNearbyJourneyTransitSection,
} from "../../nearbyJourneyTiming";
import type { NearbyJourney, NearbyJourneyRequest, TravelRoutesProvider } from "../../nearbyHeavyTransports";

export const LEISURE_CATALOGUE_URL = "/data/leisure-hubs.json";
export const LEISURE_SCOPE = {
  localMetres: 12_000,
  regionalMetres: 65_000,
  additionalMetres: 20_000,
  walkingMetres: 2_500,
  localLimit: 6,
  parkLimit: 8,
} as const;
// The regional list is informational. Distance bounds the number of probes and
// never determines proximity advantages, scores or site size.
export const LEISURE_CATEGORIES = ["arcade", "indoor", "multi-activity", "theme-park"] as const;
const CATALOGUE_TIMEOUT_MS = 8_000;
const ROUTE_TIMEOUT_MS = 60_000;
const BROWSER_ROUTING_GRACE_MS = 15_000;
const LEISURE_PROBE_BUDGET_MS = 150_000;
const ROUTE_CONCURRENCY = 2;

type Category = typeof LEISURE_CATEGORIES[number];
export type LeisureActivity = "arcade" | "bowling" | "indoor-play" | "karting" | "laser-tag" | "trampoline";
export type LeisureCoordinates = Pick<GeocoderPoint, "lon" | "lat">;
export interface LeisureAccessPoint extends LeisureCoordinates {
  id: string;
  kind: "venue" | "entrance" | "ticket";
  name?: string;
}
export type LeisureArea =
  | { kind: "indoor-reported"; m2: number; basis: "reported" | "at-least"; sourceUrl: string; reviewedOn: string }
  | { kind: "indoor-footprint" | "park-footprint" | "park-group-footprint"; m2: number; sourceIds?: string[] };

export interface LeisureHub extends LeisureCoordinates {
  id: string;
  name: string;
  category: Category;
  city?: string;
  website?: string;
  accesses: LeisureAccessPoint[];
  activities?: LeisureActivity[];
  subsites?: string[];
  area?: LeisureArea;
}

export interface LeisureCatalogue {
  schemaVersion: 1;
  sources: { region: "idf" | "picardie"; osmTimestamp: string }[];
  hubs: LeisureHub[];
}

export interface SelectedLeisureHub {
  hub: LeisureHub;
  distanceMeters: number;
  accesses: LeisureAccessPoint[];
  walkTo?: LeisureAccessPoint;
}

export type LeisureMeasurementStatus = "loading" | "ready" | "noRoute" | "noAccess" | "insufficient" | "error";
export type LeisureTransit =
  | { status: "ready"; journey: NearbyJourney; elapsedSeconds: number; access: LeisureAccessPoint; estimated: boolean; serverFallback?: true }
  | { status: Exclude<LeisureMeasurementStatus, "ready">; error?: string };
export type LeisureWalk =
  | { status: "ready"; seconds: number; access: LeisureAccessPoint; provider: string }
  | { status: Exclude<LeisureMeasurementStatus, "ready" | "noRoute"> };

function validPoint(point: LeisureCoordinates): boolean {
  return Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 && Number.isFinite(point.lon) && Math.abs(point.lon) <= 180;
}

export async function fetchLeisureCatalogue(signal: AbortSignal): Promise<LeisureCatalogue> {
  const response = await fetch(LEISURE_CATALOGUE_URL, { signal: AbortSignal.any([signal, AbortSignal.timeout(CATALOGUE_TIMEOUT_MS)]) });
  if (!response.ok) throw new Error("leisure-catalogue-http-" + response.status);
  const catalogue = await response.json() as LeisureCatalogue;
  if (catalogue?.schemaVersion !== 1 || !Array.isArray(catalogue.hubs) || !Array.isArray(catalogue.sources)
    || catalogue.sources.some(source => !Number.isFinite(Date.parse(source.osmTimestamp)))
    || !catalogue.hubs.every(hub => hub && typeof hub.id === "string" && typeof hub.name === "string" && validPoint(hub)
      && LEISURE_CATEGORIES.includes(hub.category) && Array.isArray(hub.accesses)
      && hub.accesses.every(access => access && typeof access.id === "string" && validPoint(access)))) {
    throw new Error("leisure-catalogue-invalid");
  }
  return catalogue;
}

export function leisureCoverage(origin: LeisureCoordinates, catalogue: LeisureCatalogue): boolean {
  return origin.lat >= 48.1 && origin.lat <= 49.3 && origin.lon >= 1.4 && origin.lon <= 3.6
    && catalogue.sources.some(source => source.region === "idf") && catalogue.sources.some(source => source.region === "picardie");
}

export function selectLeisureHubs(origin: LeisureCoordinates, catalogue: LeisureCatalogue) {
  const candidates = catalogue.hubs.map(hub => {
    const accesses = [...hub.accesses].sort((a, b) => placeDistanceMeters(origin, a) - placeDistanceMeters(origin, b));
    const distanceMeters = placeDistanceMeters(origin, accesses[0] ?? hub);
    const walkTo = distanceMeters <= LEISURE_SCOPE.walkingMetres ? accesses[0] : undefined;
    return { hub, distanceMeters, accesses, walkTo };
  }).sort((a, b) => a.distanceMeters - b.distanceMeters || a.hub.id.localeCompare(b.hub.id));
  const local = candidates.filter(item => item.hub.category !== "theme-park" && item.distanceMeters <= LEISURE_SCOPE.localMetres);
  const parks = candidates.filter(item => item.hub.category === "theme-park" && item.distanceMeters <= LEISURE_SCOPE.regionalMetres);
  const regionalRank = (item: SelectedLeisureHub) => !item.hub.area ? 2 : item.accesses.length ? 0 : 1;
  parks.sort((a, b) => regionalRank(a) - regionalRank(b));
  const initial = [...local.slice(0, LEISURE_SCOPE.localLimit), ...parks.slice(0, LEISURE_SCOPE.parkLimit)];
  const initialIds = new Set(initial.map(({ hub }) => hub.id));
  return {
    candidates: initial,
    additional: candidates.filter(({ hub, distanceMeters }) =>
      distanceMeters <= LEISURE_SCOPE.additionalMetres && !initialIds.has(hub.id)),
    detected: { local: local.length, parks: parks.length },
  };
}

export function leisureJourneyRequest(origin: LeisureCoordinates, access: LeisureAccessPoint, datetime: string): NearbyJourneyRequest {
  return { origin, destination: { lon: access.lon, lat: access.lat, id: access.id }, datetime,
    purpose: "places", independentDestination: true };
}

export function sortLeisureByJourney<T extends {
  distanceMeters: number;
  transit: { elapsedSeconds?: number } | { status: string };
  walk?: { seconds?: number } | { status: string };
}>(rows: readonly T[]): T[] {
  const seconds = ({ transit, walk }: T) => Math.min(
    "elapsedSeconds" in transit ? transit.elapsedSeconds ?? Infinity : Infinity,
    walk && "seconds" in walk ? walk.seconds ?? Infinity : Infinity,
  );
  return [...rows].sort((a, b) => seconds(a) - seconds(b) || a.distanceMeters - b.distanceMeters);
}

export function fastestLeisureTransit(journeys: readonly NearbyJourney[], access: LeisureAccessPoint):
  Extract<LeisureTransit, { status: "ready" }> | undefined {
  return journeys.flatMap(journey => {
    const elapsedSeconds = analyzeNearbyJourneyTiming(journey).elapsedSeconds;
    if (!Number.isFinite(elapsedSeconds) || elapsedSeconds <= 0 || !journey.sections.some(isNearbyJourneyTransitSection)) return [];
    return [{ status: "ready" as const, journey, access, elapsedSeconds,
      estimated: journey.status === "partial" || hasEstimatedNearbyJourney(journey) }];
  }).sort((a, b) => a.elapsedSeconds - b.elapsedSeconds)[0];
}

export async function probeLeisureTransit(input: {
  origin: LeisureCoordinates;
  datetime: string;
  provider: TravelRoutesProvider;
  serverProvider?: TravelRoutesProvider;
  preferServer?: boolean;
  candidates: readonly SelectedLeisureHub[];
  signal: AbortSignal;
  onResult: (id: string, result: LeisureTransit) => void;
}): Promise<void> {
  const deadline = AbortSignal.timeout(LEISURE_PROBE_BUDGET_MS);
  const serverProvider = input.serverProvider;
  let preferServer = input.preferServer === true;
  let next = 0;

  async function measure(access: LeisureAccessPoint) {
    const signal = AbortSignal.any([input.signal, deadline, AbortSignal.timeout(ROUTE_TIMEOUT_MS)]);
    signal.throwIfAborted();
    const request = leisureJourneyRequest(input.origin, access, input.datetime);
    if (!serverProvider) return fastestLeisureTransit(await input.provider.findJourneys(request, signal), access);
    if (!preferServer) {
      try {
        const browserSignal = AbortSignal.any([signal, AbortSignal.timeout(BROWSER_ROUTING_GRACE_MS)]);
        return fastestLeisureTransit(await input.provider.findJourneys(request, browserSignal), access);
      } catch (cause) {
        signal.throwIfAborted();
        if (cause instanceof NeighborhoodGtfsCoverageError) throw cause;
        // Once the browser worker is busy or unavailable, use the same GTFS
        // calculator over HTTP for the remaining destinations in this run.
        preferServer = true;
      }
    }
    const journeys = await serverProvider.findJourneys({ ...request, independentDestination: false }, signal);
    const result = fastestLeisureTransit(journeys, access);
    return result && { ...result, serverFallback: true as const };
  }
  async function worker() {
    while (!input.signal.aborted && next < input.candidates.length) {
      const { hub, accesses } = input.candidates[next++]!;
      let best: Extract<LeisureTransit, { status: "ready" }> | undefined;
      let completed = false;
      let insufficient = false;
      let error: string | undefined;
      for (const access of accesses) {
        if (input.signal.aborted) return;
        try {
          const route = await measure(access);
          completed = true;
          if (route && (!best || route.elapsedSeconds < best.elapsedSeconds)) {
            best = route;
            if (!input.signal.aborted) input.onResult(hub.id, best);
          }
        } catch (cause) {
          if (cause instanceof NeighborhoodGtfsCoverageError) insufficient = true;
          else error = cause instanceof Error ? cause.message : "leisure-journey-unavailable";
        }
      }
      if (input.signal.aborted) return;
      if (!best) input.onResult(hub.id, error ? { status: "error", error }
        : completed ? { status: "noRoute" } : { status: insufficient ? "insufficient" : "noAccess" });
    }
  }
  await Promise.all(Array.from({ length: ROUTE_CONCURRENCY }, worker));
}

export async function measureLeisureWalks(origin: LeisureCoordinates, candidates: readonly SelectedLeisureHub[],
  signal: AbortSignal, onResult: (id: string, result: LeisureWalk) => void): Promise<void> {
  const requests = candidates.flatMap(({ hub, walkTo }) => walkTo ? [{ id: hub.id, lon: walkTo.lon, lat: walkTo.lat }] : []);
  const routes = await getNearbyWalkingRouteMatrix(origin, requests, AbortSignal.any([signal, AbortSignal.timeout(30_000)]), "gtfs-access");
  const byId = new Map(routes.map(route => [route.id, route]));
  if (signal.aborted) return;
  for (const { hub, walkTo } of candidates) {
    if (!walkTo) continue;
    const route = byId.get(hub.id);
    onResult(hub.id, route && !route.fallback && route.provider !== "straight-line" && route.durationSeconds >= 0
      ? { status: "ready", seconds: route.durationSeconds, access: walkTo, provider: route.provider }
      : { status: "insufficient" });
  }
}
