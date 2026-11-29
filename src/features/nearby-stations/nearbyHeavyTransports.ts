import type { GeocoderPoint } from "../transport-map/contracts/geocoder";
import type { GlobalMapLine, GlobalMapMode, GlobalMapStation } from "../transport-map/contracts/manifest";
import type { NearbyStationEntry } from "./nearbyStations";
import type { PublicFutureGpeStation } from "./neighborhoodVerdictApi";
import {
  DEFAULT_NEIGHBORHOOD_DAY_DEPARTURE_TIME,
  DEFAULT_NEIGHBORHOOD_NIGHT_DEPARTURE_TIME,
} from "./neighborhood/departureTimes";
import {
  getNearbyHeavyAccessTravelSeconds,
  NEARBY_HEAVY_TRANSPORT_MODES,
} from "./nearbyHeavyTransportRules";
export {
  chooseBestNearbyHeavyJourney,
  evaluateNearbyHeavyJourney,
  getNearbyHeavyAccessTravelSeconds,
  getNearbyHeavyAccessPresentation,
  listNearbyHeavyJourneyAlternatives,
  NEARBY_HEAVY_BUS_ACCESS_MAX_SECONDS,
  NEARBY_HEAVY_BUS_MODES,
  NEARBY_HEAVY_DIRECT_WALK_MAX_METERS,
  NEARBY_HEAVY_FEEDER_WALK_MAX_SECONDS,
  NEARBY_HEAVY_LONG_WALK_HIDE_SECONDS,
  NEARBY_HEAVY_RELIABLE_FEEDER_MODES,
  NEARBY_HEAVY_SEARCH_MAX_METERS,
  NEARBY_HEAVY_TOTAL_MAX_SECONDS,
  NEARBY_HEAVY_TRANSPORT_MODES,
  selectNearbyHeavyTargetCandidates,
} from "./nearbyHeavyTransportRules";

const NEARBY_HEAVY_LINE_MODE_ORDER: readonly GlobalMapMode[] = [
  "METRO",
  "RER",
  "TRAIN",
  "TRANSILIEN",
];
export const NEARBY_HEAVY_CARDINAL_AXIS_RATIO = 2;

export type NearbyHeavyCardinalDirection = "N" | "E" | "S" | "W";

export interface NearbyJourneyRequest {
  /** Scheduling only; never changes routing limits or returned journeys. */
  purpose?: "transport" | "transport-benchmark" | "night-transport" | "places";
  /** Deliver this destination independently of other probes for the same origin. */
  independentDestination?: boolean;
  origin: Pick<GeocoderPoint, "lon" | "lat">;
  destination: Pick<GeocoderPoint, "id" | "lon" | "lat">;
  /** Optional Navitia stop-area URI used instead of the map centroid. */
  destinationRef?: string;
  /** Verdict station benchmarks end at the arrival platform, without a street egress. */
  arrivalAtPlatform?: boolean;
  /** End at a stop served by this current line, including its final station transfer. */
  destinationLineId?: string;
  /** Verdict feeder eligibility, when searching for a physical access to a line. */
  nearbyAccessFeeders?: { lineIds: string[]; lineCodes: string[] };
  /** Optional departure probe used to discover scheduled daytime feeders. */
  datetime?: string;
  count?: number;
  includeDisruptions?: boolean;
  includeGeoJson?: boolean;
  /** Timetable routing stays the default; departure optimization requests live routing. */
  dataFreshness?: "base_schedule" | "realtime";
  /** Optional transport-mode constraint forwarded to the journey provider. */
  allowedModes?: readonly GlobalMapMode[];
  /** Maximum number of transfers between public transport vehicles. */
  maxTransfers?: number;
}

/**
 * Return a stable Navitia departure datetime for a typical work commute.
 *
 * The nearby-stations page can be opened at night, when a live journey query
 * quite legitimately returns night buses instead of the daytime rail/tram
 * network. Keeping the helper here makes the exact local-time policy
 * reusable by the map and the neighborhood verdict.
 */
export function getNearbyWorkdayJourneyDateTime(now = new Date()): string {
  const target = new Date(now);
  target.setHours(9, 0, 0, 0);
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);

  while (target.getDay() === 0 || target.getDay() === 6) {
    target.setDate(target.getDate() + 1);
  }

  const pad = (value: number) => String(value).padStart(2, "0");
  return `${target.getFullYear()}${pad(target.getMonth() + 1)}${pad(target.getDate())}` +
    `T${pad(target.getHours())}${pad(target.getMinutes())}${pad(target.getSeconds())}`;
}

/**
 * Return the next local 03:00 departure probe used for Noctilien discovery.
 * Unlike the workday probe, weekends are intentionally kept because the
 * night network is a separate service window.
 */
export function getNearbyNightJourneyDateTime(now = new Date()): string {
  const target = new Date(now);
  target.setHours(3, 0, 0, 0);
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);

  const pad = (value: number) => String(value).padStart(2, "0");
  return `${target.getFullYear()}${pad(target.getMonth() + 1)}${pad(target.getDate())}` +
    `T${pad(target.getHours())}${pad(target.getMinutes())}${pad(target.getSeconds())}`;
}

/** Fixed Paris civil-time probes for the standalone offline verdict, on any device timezone. */
export type NearbyJourneyDateTimeSource = string | { readonly value: string };

export function resolveNearbyJourneyDateTime(source?: NearbyJourneyDateTimeSource): string | undefined {
  const value = typeof source === "string" ? source : source?.value;
  return value?.trim() || undefined;
}

export function getNearbyParisJourneyDateTimeAtTime(
  time: string,
  serviceWindow: "workday" | "any-day",
  now = new Date(),
): string {
  const match = /^(\d{2}):(\d{2})$/u.exec(time);
  const requestedHour = Number(match?.[1]);
  const requestedMinute = Number(match?.[2]);
  const validTime = Boolean(match)
    && requestedHour >= 0 && requestedHour <= 23
    && requestedMinute >= 0 && requestedMinute <= 59;
  const fallbackTime = serviceWindow === "workday"
    ? DEFAULT_NEIGHBORHOOD_DAY_DEPARTURE_TIME
    : DEFAULT_NEIGHBORHOOD_NIGHT_DEPARTURE_TIME;
  const [hour, minute] = (validTime ? time : fallbackTime).split(":").map(Number);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(now).map(part => [part.type, part.value]));
  const civilNow = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  const target = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), hour, minute));
  if (target.getTime() <= civilNow) target.setUTCDate(target.getUTCDate() + 1);
  if (serviceWindow === "workday") while ([0, 6].includes(target.getUTCDay())) target.setUTCDate(target.getUTCDate() + 1);
  return target.toISOString().slice(0, 19).replace(/[-:]/gu, "");
}

/** Preserve the existing fixed-hour API used by other neighborhood routes. */
export function getNearbyParisJourneyDateTime(hour: 3 | 9, now = new Date()): string {
  return getNearbyParisJourneyDateTimeAtTime(
    hour === 9 ? DEFAULT_NEIGHBORHOOD_DAY_DEPARTURE_TIME : DEFAULT_NEIGHBORHOOD_NIGHT_DEPARTURE_TIME,
    hour === 9 ? "workday" : "any-day",
    now,
  );
}

export interface NearbyJourneyPoint {
  lon: number;
  lat: number;
}

export type NearbyJourneyServiceType = "semi-direct" | "omnibus";

/** A reliable station exit that can be shown at the end of a transit leg. */
export interface RouteExit {
  id: string;
  stationId: string;
  name: string;
  code?: string;
  lon: number;
  lat: number;
}

export interface NearbyJourneySection {
  /** Only the final access to destinationLineId; unrelated to intermediate changes. */
  finalLineAccess?: {
    status: "documented" | "estimated" | "incomplete";
    entranceIds?: string[];
    pathwayIds?: string[];
  };
  fromStopPointId?: string;
  toStopPointId?: string;
  fromStopAreaId?: string;
  toStopAreaId?: string;
  vehicleJourneyId?: string;
  mission?: string;
  baseDepartureDateTime?: string;
  baseArrivalDateTime?: string;
  timingSource?: "realtime" | "estimated" | "schedule";
  /** A GTFS minimum change time may include a margin; it is not a measured walk. */
  transferDurationSource?: "gtfs-minimum";
  timingObservedAt?: string;
  walkingProvider?: string;
  walkingDatasetVersion?: string;
  walkingUnavailabilityReason?: string;
  type?: string;
  mode?: string;
  durationSeconds: number;
  departureDateTime?: string;
  arrivalDateTime?: string;
  distanceMeters?: number;
  lineId?: string;
  lineCode?: string;
  /** Other display references returned by Navitia for the same line. */
  lineAliases?: string[];
  lineMode?: GlobalMapMode;
  lineColor?: string;
  lineTextColor?: string;
  direction?: string;
  fromName?: string;
  toName?: string;
  /** WGS84 endpoints exposed by Navitia for map access/egress rendering. */
  fromPoint?: NearbyJourneyPoint;
  toPoint?: NearbyJourneyPoint;
  /** Ordered street-network geometry when the journey provider exposes it. */
  geometry?: NearbyJourneyPoint[];
  /** Optional ordered stop names when a journey provider can expose them. */
  stopNames?: string[];
  /** Stops reached after boarding, including the alighting stop. */
  stopCount?: number;
  /** Data-derived service pattern when the provider/network can identify it. */
  serviceType?: NearbyJourneyServiceType;
}

export interface NearbyJourney {
  source?: "gtfs";
  datasetVersion?: string;
  id?: string;
  durationSeconds: number;
  departureDateTime?: string;
  arrivalDateTime?: string;
  transferCount?: number;
  status?: string;
  sections: NearbyJourneySection[];
}

export function isNearbyJourneyWalkingSection(section: NearbyJourneySection): boolean {
  const value = `${section.type ?? ""} ${section.mode ?? ""}`.toLocaleLowerCase("fr-FR");
  return value.includes("walking") || value.includes("walk") || value.includes("transfer") || value.includes("foot");
}

/** Stable application port used by both nearby heavy transport and travel routes. */
export interface TravelRoutesProvider {
  findJourneys(request: NearbyJourneyRequest, signal?: AbortSignal): Promise<NearbyJourney[]>;
}

/** Provider used for a real pedestrian route to a transport station. */
export interface NearbyWalkingRouteResult {
  durationSeconds: number;
  distanceMeters: number;
  provider?: string;
  fallback?: boolean;
}

export type NearbyWalkingRouteProvider = (
  origin: Pick<NearbyJourneyPoint, "lon" | "lat">,
  destination: Pick<NearbyJourneyPoint, "lon" | "lat">,
  signal?: AbortSignal,
) => Promise<NearbyWalkingRouteResult | undefined>;

/** @deprecated Use TravelRoutesProvider in new integrations. */
export type JourneyProvider = TravelRoutesProvider;

export interface NearbyHeavyTransportAccess {
  kind: "direct" | "connection";
  walkingSeconds: number;
  totalWalkingSeconds?: number;
  /** Full elapsed duration returned by the journey provider. */
  totalSeconds: number;
  /** Movement time, excluding explicit waiting/boarding sections. */
  movementSeconds?: number;
  /** Initial wait removed from the duration shown by the score. */
  initialWaitSeconds?: number;
  /** Duration used for labels and eligibility after the initial wait policy. */
  scoreSeconds?: number;
  /** Backward-compatible alias for scoreSeconds in persisted/test data. */
  travelSeconds?: number;
  feederLineId?: string;
  feederLineCode?: string;
  feederMode?: GlobalMapMode;
  feederRideSeconds?: number;
  /** Normalized provider journey used by compact neighborhood tooltips. */
  journey?: NearbyJourney;
}

export interface NearbyHeavyAccessPresentation {
  kind: "walking" | "connection" | "feeder";
  minutes: number;
  mode?: GlobalMapMode;
}

export interface NearbyHeavyTransportCandidate {
  id: string;
  entry: NearbyStationEntry;
  station: GlobalMapStation;
  lines: GlobalMapLine[];
  distanceMeters: number;
  access: NearbyHeavyTransportAccess;
  accessByLine: Readonly<Record<string, NearbyHeavyTransportAccess>>;
  /** All valid access routes, ordered with the recommended route first. */
  accessAlternatives?: readonly NearbyHeavyTransportAccess[];
  /** All valid access routes for each target heavy line. */
  accessAlternativesByLine?: Readonly<Record<string, readonly NearbyHeavyTransportAccess[]>>;
  /** Physical feeder lines found around a projected heavy station. */
  correspondenceLines?: readonly GlobalMapLine[];
  /** Current heavy lines physically colocated with a projected target such as a future GPE station. */
  coLocatedHeavyLines?: readonly GlobalMapLine[];
  /** Future GPE projects whose line access was resolved by the heavy resolver. */
  futureProjectsByLine?: Readonly<Record<string, PublicFutureGpeStation>>;
  projected: boolean;
}

/**
 * Return the broad cardinal sector of a heavy station from the origin.
 * The map only exposes four edge sectors, so diagonal positions are assigned
 * deterministically without pretending to know a transit direction from
 * station order. A diagonal is kept in the north/south sector unless its east/west
 * displacement is at least twice as large. This matches the map's broad edge
 * sectors and prevents two nearby stations on the same upper/lower edge from
 * producing duplicate projected badges.
 */
export function getNearbyHeavyCardinalDirection(
  origin: Pick<GeocoderPoint, "lon" | "lat">,
  station: Pick<GlobalMapStation, "lon" | "lat">,
): NearbyHeavyCardinalDirection {
  const northMeters = (station.lat - origin.lat) * 111_320;
  const eastMeters = (station.lon - origin.lon) * 111_320 * Math.cos((origin.lat * Math.PI) / 180);

  if (Math.abs(eastMeters) >= Math.abs(northMeters) * NEARBY_HEAVY_CARDINAL_AXIS_RATIO) {
    return eastMeters >= 0 ? "E" : "W";
  }
  return northMeters >= 0 ? "N" : "S";
}

/**
 * Limit only projected heavy stations to one physical station per line and
 * cardinal sector. In-radius stations are never removed. A hub that serves
 * several heavy lines is kept when it wins at least one of those line/sector
 * groups, because the station is a single physical target on the map. Within
 * a group, the fastest access for that heavy line wins; walking time and then
 * geographic distance are only tie-breakers.
 */
export function limitNearbyHeavyProjectedStations(
  candidates: readonly NearbyHeavyTransportCandidate[],
  origin: Pick<GeocoderPoint, "lon" | "lat">,
): NearbyHeavyTransportCandidate[] {
  const winners = new Map<string, NearbyHeavyTransportCandidate>();

  for (const candidate of candidates) {
    if (!candidate.projected) continue;
    const direction = getNearbyHeavyCardinalDirection(origin, candidate.station);
    for (const line of candidate.lines) {
      const key = `${nearbyHeavyLineKey(line)}:${direction}`;
      const current = winners.get(key);
      const candidateAccess = getNearbyHeavyLineAccess(candidate, line);
      const currentAccess = current ? getNearbyHeavyLineAccess(current, line) : undefined;
      if (!current || compareNearbyHeavyCandidates(candidate, current, candidateAccess, currentAccess) < 0) {
        winners.set(key, candidate);
      }
    }
  }

  const winnerIds = new Set([...winners.values()].map((candidate) => candidate.id));
  return candidates.filter((candidate) => !candidate.projected || winnerIds.has(candidate.id));
}

/**
 * Return the unique heavy lines served by one candidate in a stable display
 * order. Candidate lines are already grouped by the nearby resolver, so this
 * is deliberately a presentation-only filter: it never performs another
 * network or station lookup and excludes local feeder modes such as bus/tram.
 */
export function selectNearbyHeavyCandidateLines(
  candidate: Pick<NearbyHeavyTransportCandidate, "lines">,
): GlobalMapLine[] {
  const seen = new Set<string>();
  return candidate.lines
    .filter((line) => NEARBY_HEAVY_TRANSPORT_MODES.includes(line.mode))
    .filter((line) => {
      const key = nearbyHeavyLineKey(line);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => {
      const modeOrder = NEARBY_HEAVY_LINE_MODE_ORDER.indexOf(left.mode) -
        NEARBY_HEAVY_LINE_MODE_ORDER.indexOf(right.mode);
      if (modeOrder !== 0) return modeOrder;

      return (left.code || left.label).localeCompare(right.code || right.label, "fr", { numeric: true }) ||
        left.label.localeCompare(right.label, "fr") ||
        left.id.localeCompare(right.id, "fr");
    });
}

function nearbyHeavyLineKey(line: Pick<GlobalMapLine, "id" | "code">): string {
  const code = line.code.trim();
  return code ? `code:${code.toLocaleLowerCase("fr-FR")}` : `id:${line.id}`;
}

function getNearbyHeavyLineAccess(
  candidate: NearbyHeavyTransportCandidate,
  line: Pick<GlobalMapLine, "id" | "code">,
): NearbyHeavyTransportAccess {
  const exactAccess = candidate.accessByLine[line.id];
  if (exactAccess) return exactAccess;

  const matchingLine = candidate.lines.find((candidateLine) =>
    nearbyHeavyLineKey(candidateLine) === nearbyHeavyLineKey(line),
  );
  return (matchingLine && candidate.accessByLine[matchingLine.id]) ?? candidate.access;
}

function compareNearbyHeavyCandidates(
  left: NearbyHeavyTransportCandidate,
  right: NearbyHeavyTransportCandidate,
  leftAccess: NearbyHeavyTransportAccess = left.access,
  rightAccess: NearbyHeavyTransportAccess = right.access,
): number {
  return getNearbyHeavyAccessTravelSeconds(leftAccess) - getNearbyHeavyAccessTravelSeconds(rightAccess) ||
    leftAccess.totalSeconds - rightAccess.totalSeconds ||
    leftAccess.walkingSeconds - rightAccess.walkingSeconds ||
    left.distanceMeters - right.distanceMeters ||
    left.station.name.localeCompare(right.station.name, "fr");
}

export interface HeavyJourneyEvaluationInput {
  journey: NearbyJourney;
  /** Future hubs may be retained as context outside the proximity threshold. */
  maxTravelSeconds?: number;
  stationDistanceMeters: number;
  localLineIds?: ReadonlySet<string>;
  localLineCodes?: ReadonlySet<string>;
  onRejected?: (reason: string) => void;
}

export interface HeavyJourneyEvaluation {
  kind: "direct" | "connection";
  walkingSeconds: number;
  totalWalkingSeconds: number;
  movementSeconds: number;
  initialWaitSeconds: number;
  scoreSeconds: number;
  travelSeconds: number;
  totalSeconds: number;
  feederLineId?: string;
  feederLineCode?: string;
  feederMode?: GlobalMapMode;
  feederRideSeconds?: number;
  journey?: NearbyJourney;
}
