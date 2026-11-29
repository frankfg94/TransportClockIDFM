import { createNetworkScheduler, runNetworkTask } from "./networkScheduler";
import { assertNavitiaAvailable, getIdfmRequestScope, recordNavitiaRateLimit } from "./navitiaRateLimit";
﻿import type {
  BoardDeparturesResult,
  Departure,
  DepartureCall,
  DepartureCallingPattern,
  DirectionDepartureGroup,
  DirectionGroupConfig,
  LastDeparture,
  LineFrequencyProfile,
  LineRouteSequence,
  LineRouteStop,
  LineSearchOption,
  MonitoringPointConfig,
  StationSearchOption,
  TransferLineOption,
  TransitFamily,
  TransitFamilyOption,
  TransitBoardConfig,
} from "../types/transit";
import {
  monitoringRefToNavitiaStopPointRef,
  navitiaStopPointToMonitoringRef,
} from "./idfmStopReferences";
import { createFallbackDirectionGroup } from "./boardBuilder";
import { selectDirectionalStopSequencePatterns, selectMaximalStopSequencePatterns } from "../features/line-map/topologyPatterns";
import {
  createLinePresentation,
} from "./linePresentation";
import { toServerApiUrl } from "./serverApi";
import {
  createTransferLineOption,
  dedupeTransferLineOptions,
  normalizeTransferLineId,
} from "./transferLineOptions";
import type {
  NearbyJourney,
  NearbyJourneyRequest,
  NearbyJourneySection,
} from "../features/nearby-stations/nearbyHeavyTransports";
import type { GeocoderPoint } from "../features/transport-map/contracts/geocoder";
import type { GlobalMapMode } from "../features/transport-map/contracts/manifest";
import type { TurboObservation } from "../features/nearby-stations/travelTurbo";
import { fuzzyMatches } from "./fuzzySearch";
import { classifyRemainingStops, inferSkippedStopSection } from "../features/service-pattern/serviceClassification";

type SiriTextValue =
  | string
  | {
  value?: string;
};

interface SiriMonitoredCall {
  StopPointName?: SiriTextValue[];
  DestinationDisplay?: SiriTextValue[];
  Order?: number;
  ExpectedDepartureTime?: string;
  ExpectedArrivalTime?: string;
  AimedDepartureTime?: string;
  AimedArrivalTime?: string;
  ArrivalStatus?: string;
  DepartureStatus?: string;
  VehicleAtStop?: boolean;
  DeparturePlatformName?: SiriTextValue;
  ArrivalPlatformName?: SiriTextValue;
}

interface SiriFramedVehicleJourneyRef {
  DatedVehicleJourneyRef?: string;
}

interface SiriTrainNumbers {
  TrainNumberRef?: SiriTextValue[] | SiriTextValue;
}

interface SiriVehicleJourney {
  LineRef?: SiriTextValue;
  FramedVehicleJourneyRef?: SiriFramedVehicleJourneyRef;
  DirectionName?: SiriTextValue[];
  DestinationName?: SiriTextValue[];
  VehicleJourneyName?: SiriTextValue[];
  JourneyNote?: SiriTextValue[];
  TrainNumbers?: SiriTrainNumbers;
  MonitoredCall?: SiriMonitoredCall;
}

interface SiriVisit {
  RecordedAtTime?: string;
  ItemIdentifier?: string;
  MonitoringRef?: SiriTextValue;
  MonitoredVehicleJourney?: SiriVehicleJourney;
}

interface SiriDelivery {
  MonitoredStopVisit?: SiriVisit[] | SiriVisit;
}

interface SiriStopMonitoringResponse {
  Siri?: {
    ServiceDelivery?: {
      StopMonitoringDelivery?: SiriDelivery[] | SiriDelivery;
    };
  };
}

interface NavitiaDateTime {
  date_time?: string;
  base_date_time?: string;
  data_freshness?: string;
  links?: NavitiaLink[];
}

interface NavitiaLink {
  id?: string;
  value?: string;
  type?: string;
  rel?: string;
}

interface NavitiaStopSchedule {
  stop_point?: {
    id?: string;
  };
  display_informations?: {
    direction?: string;
    headsign?: string;
  };
  date_times?: NavitiaDateTime[] | NavitiaDateTime;
  last_datetime?: NavitiaDateTime;
}

interface NavitiaStopScheduleResponse {
  stop_schedules?: NavitiaStopSchedule[];
}

interface UpcomingNavitiaTime {
  time: string;
  rawTime: string;
}

interface NavitiaCommercialMode {
  id: string;
  name: string;
}

interface NavitiaCommercialModesResponse {
  commercial_modes?: NavitiaCommercialMode[];
}

interface NavitiaLine {
  id: string;
  name?: string;
  code?: string;
  color?: string;
  text_color?: string;
  physical_modes?: Array<{
    id?: string;
    name?: string;
  }>;
  commercial_mode?: {
    id?: string;
    name?: string;
  };
}

interface NavitiaLinesResponse {
  lines?: NavitiaLine[];
  pagination?: NavitiaPagination;
}

interface NavitiaPtObject {
  embedded_type?: string;
  line?: NavitiaLine;
  stop_area?: NavitiaStopArea;
}

interface NavitiaPtObjectsResponse {
  pt_objects?: NavitiaPtObject[];
}

interface NavitiaCode {
  type?: string;
  value?: string;
}

interface NavitiaAdministrativeRegion {
  name?: string;
}

interface NavitiaStopArea {
  id: string;
  name?: string;
  label?: string;
  codes?: NavitiaCode[];
  coord?: NavitiaCoord;
  administrative_regions?: NavitiaAdministrativeRegion[];
}

interface NavitiaStopAreasResponse {
  stop_areas?: NavitiaStopArea[];
  pagination?: NavitiaPagination;
}

interface NavitiaNearbyPlace {
  id?: string;
  name?: string;
  embedded_type?: string;
  distance?: string | number;
  stop_area?: NavitiaStopArea;
}

interface NavitiaPlacesNearbyResponse {
  places_nearby?: NavitiaNearbyPlace[];
  pagination?: NavitiaPagination;
}

interface NavitiaPlaceSearchEntry {
  id?: string;
  name?: string;
  label?: string;
  embedded_type?: string;
  type?: string;
  kind?: string;
  category?: string;
  poi_type?: unknown;
  coord?: NavitiaCoord;
  administrative_regions?: NavitiaAdministrativeRegion[];
  stop_area?: NavitiaStopArea;
  address?: {
    id?: string;
    name?: string;
    label?: string;
    coord?: NavitiaCoord;
    administrative_regions?: NavitiaAdministrativeRegion[];
    type?: string;
    kind?: string;
    category?: string;
    poi_type?: unknown;
  };
  poi?: {
    id?: string;
    name?: string;
    label?: string;
    coord?: NavitiaCoord;
    administrative_regions?: NavitiaAdministrativeRegion[];
    type?: string;
    kind?: string;
    category?: string;
    poi_type?: unknown;
  };
}

interface NavitiaPlaceSearchResponse {
  places?: NavitiaPlaceSearchEntry[];
  pagination?: NavitiaPagination;
}

interface NavitiaConnectionStopPoint {
  id?: string;
  name?: string;
  label?: string;
}

interface NavitiaConnection {
  origin?: NavitiaConnectionStopPoint;
  destination?: NavitiaConnectionStopPoint;
  duration?: number;
  display_duration?: number;
}

interface NavitiaConnectionsResponse {
  connections?: NavitiaConnection[];
  pagination?: NavitiaPagination;
}

interface NavitiaCoord {
  lon?: string;
  lat?: string;
}

interface NavitiaRoute {
  id: string;
  name?: string;
  direction?: {
    name?: string;
    stop_area?: NavitiaStopArea;
  };
}

interface NavitiaRoutesResponse {
  routes?: NavitiaRoute[];
  pagination?: NavitiaPagination;
}

interface NavitiaJourneyLine {
  id?: string;
  code?: string;
  label?: string;
  name?: string;
  commercial_mode?: { id?: string; name?: string } | string;
  physical_mode?: { id?: string; name?: string } | string;
  physical_modes?: Array<{ id?: string; name?: string }>;
}

interface NavitiaJourneyLocation {
  id?: string;
  name?: string;
  coord?: NavitiaCoord;
  address?: { coord?: NavitiaCoord };
  stop_point?: { id?: string; coord?: NavitiaCoord; stop_area?: { id?: string } };
  stop_area?: { id?: string; coord?: NavitiaCoord };
}

interface NavitiaJourneySection {
  data_freshness?: string;
  base_departure_date_time?: string;
  base_arrival_date_time?: string;
  id?: string;
  links?: Array<{ type?: string; id?: string }>;
  type?: string;
  mode?: string;
  duration?: number;
  length?: number;
  departure_date_time?: string;
  arrival_date_time?: string;
  from?: NavitiaJourneyLocation;
  to?: NavitiaJourneyLocation;
  geojson?: {
    type?: string;
    coordinates?: unknown;
    geometry?: { coordinates?: unknown };
  };
  path?: unknown[];
  stop_date_times?: Array<{
    stop_point?: {
      id?: string;
      name?: string;
      label?: string;
      stop_area?: { name?: string; label?: string };
    };
    stop_area?: { name?: string; label?: string };
  }>;
  display_informations?: NavitiaJourneyLine & {
    headsign?: string;
    line?: NavitiaJourneyLine;
    direction?: string;
    color?: string;
    text_color?: string;
  };
}

interface NavitiaJourney {
  id?: string;
  duration?: number;
  departure_date_time?: string;
  arrival_date_time?: string;
  nb_transfers?: number;
  status?: string;
  sections?: NavitiaJourneySection[];
}

interface NavitiaJourneysResponse {
  journeys?: NavitiaJourney[];
}

interface NavitiaStopPoint {
  id: string;
  name?: string;
  label?: string;
  coord?: NavitiaCoord;
  codes?: NavitiaCode[];
  administrative_regions?: NavitiaAdministrativeRegion[];
  stop_area?: NavitiaStopArea;
}

interface NavitiaRouteScheduleRow {
  stop_point?: NavitiaStopPoint;
  date_times?: NavitiaDateTime[] | NavitiaDateTime;
}

interface NavitiaRouteSchedule {
  display_informations?: {
    direction?: string;
  };
  table?: {
    rows?: NavitiaRouteScheduleRow[];
  };
}

interface NavitiaRouteSchedulesResponse {
  route_schedules?: NavitiaRouteSchedule[];
}

interface NavitiaStopPointsResponse {
  stop_points?: NavitiaStopPoint[];
}

interface NavitiaPagination {
  start_page?: number;
  items_on_page?: number;
  items_per_page?: number;
  total_result?: number;
}

interface NavitiaServiceDayWindow {
  fromParam: string;
  cutoffParam: string;
}

interface BoardScheduleInfo {
  lastDepartures: LastDeparture[];
  scheduledDepartures: Departure[];
}

export interface NavitiaRequestOptions {
  apiBase?: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
  siriApiBase?: string;
  transferScope?: "connected" | "direct";
}

export interface NavitiaDestinationSearchOptions {
  includeStations?: boolean;
  includePlaces?: boolean;
  /** Kept in the shared search contract; street addresses are resolved by IGN. */
  includeAddresses?: boolean;
  count?: number;
}

const API_BASE = toServerApiUrl("/api/idfm");
const NAVITIA_API_BASE = toServerApiUrl("/api/idfm/v2/navitia");
const MINUTES_PER_HOUR = 60;
const SECONDS_PER_MINUTE = 60;
const MILLISECONDS_PER_SECOND = 1_000;
const MILLISECONDS_PER_MINUTE =
  SECONDS_PER_MINUTE * MILLISECONDS_PER_SECOND;
const FREQUENCY_SCHEDULE_DURATION_HOURS = 30;
const FREQUENCY_SCHEDULE_DURATION_SECONDS =
  FREQUENCY_SCHEDULE_DURATION_HOURS *
  MINUTES_PER_HOUR *
  SECONDS_PER_MINUTE;
const FREQUENCY_ITEMS_PER_SCHEDULE = 200;
const MAX_FREQUENCY_INTERVAL_HOURS = 3;
const MAX_FREQUENCY_INTERVAL_MINUTES =
  MAX_FREQUENCY_INTERVAL_HOURS * MINUTES_PER_HOUR;
const PEAK_FREQUENCY_WINDOWS: Array<[number, number]> = [
  [timeToMinutes(7), timeToMinutes(9, 30)],
  [timeToMinutes(17, 30), timeToMinutes(19)],
];
const OFF_PEAK_FREQUENCY_WINDOWS: Array<[number, number]> = [
  [timeToMinutes(5), timeToMinutes(7)],
  [timeToMinutes(9, 30), timeToMinutes(17, 30)],
  [timeToMinutes(19), timeToMinutes(23, 30)],
];
const lineFrequencyProfileCache = new Map<
  string,
  Promise<LineFrequencyProfile>
>();
const familyMatchers: Record<TransitFamily, string[]> = {
  METRO: ["metro", "métro"],
  RER: ["rer"],
  BUS: ["bus"],
  TRAM: ["tram", "tramway"],
  NOCTILIEN: ["noctilien"],
  TRANSILIEN: ["transilien", "train"],
  CABLE: ["cable", "telepherique", "téléphérique", "funiculaire"],
};

const familyOrder: TransitFamily[] = [
  "METRO",
  "RER",
  "TRANSILIEN",
  "TRAM",
  "BUS",
  "NOCTILIEN",
  "CABLE",
];

const MAX_LINE_RESULTS = 1500;
const MAX_STATION_RESULTS = 500;
const MAX_DIRECTION_SCHEDULES = 500;
const MAX_MAP_ROUTES = 80;
const MAX_ROUTE_STOPS = 260;
const MAX_PATTERN_TRANSFER_STATIONS = 64;
const PATTERN_TRANSFER_BATCH_SIZE = 2;
const MAX_TRANSFER_CONNECTIONS = 140;
const MAX_TRANSFER_NEARBY_STOP_AREAS = 32;
const MAX_TRANSFER_STOP_AREA_LINE_LOOKUPS = 14;
const TRANSFER_NEARBY_DISTANCE_METERS = 650;
const TRANSFER_CONNECTION_MAX_DISPLAY_DURATION_SECONDS = 430;
const TRANSFER_CONNECTION_MAX_DURATION_SECONDS = 560;

const structuralTransferCache = new Map<string, Promise<TransferLineOption[]>>();
const transferStopAreaRefsCache = new Map<string, Promise<string[]>>();
const stopAreaLinesCache = new Map<string, Promise<NavitiaLine[]>>();

function navitiaApiBase(options: NavitiaRequestOptions): string {
  return options.apiBase ?? NAVITIA_API_BASE;
}

function siriApiBase(options: NavitiaRequestOptions): string {
  return options.siriApiBase ?? API_BASE;
}

function createNavitiaCacheKey(
  options: NavitiaRequestOptions,
  key: string,
): string {
  return `${navitiaApiBase(options)}:${key}`;
}

function navitiaFetch(
  input: RequestInfo | URL,
  options: NavitiaRequestOptions,
  init?: RequestInit,
): Promise<Response> {
  return (options.fetcher ?? fetch)(input, {
    ...init,
    signal: init?.signal ?? options.signal,
  });
}

async function navitiaFetchWithRetry(
  input: RequestInfo | URL,
  options: NavitiaRequestOptions,
  init?: RequestInit,
): Promise<Response> {
  // The same-origin server proxy owns pacing and Retry-After handling. A
  // second retry loop here multiplied every upstream 429 into as many as
  // sixteen PRIM requests (four browser attempts x four server attempts).
  const scope = getIdfmRequestScope(input);
  assertNavitiaAvailable(scope);
  const response = await navitiaFetch(input, options, init);
  if (response.status === 429) throw recordNavitiaRateLimit(response, scope);
  return response;
}

/**
 * Small Navitia adapter used by nearby heavy-transport resolution. Keeping
 * this request behind the existing same-origin proxy means the API key never
 * reaches the browser. The normalized result is deliberately independent of
 * the raw Navitia response so eligibility stays unit-testable.
 */
export async function fetchNavitiaJourneys(
  request: NearbyJourneyRequest,
  options: NavitiaRequestOptions = {},
): Promise<NearbyJourney[]> {
  const destinationRef = request.destinationRef?.trim()
    || normalizeNavitiaStopAreaReference(request.destination.id);
  const params = new URLSearchParams({
    // Keep enough distinct journey variants for projected heavy stations:
    // several local buses can serve the same heavy stop through different
    // physical quays, and the resolver deduplicates them by feeder line.
    count: String(Math.max(1, Math.min(20, Math.round(request.count ?? 16)))),
    data_freshness: request.dataFreshness ?? "base_schedule",
    disable_disruption: request.includeDisruptions ? "false" : "true",
    disable_geojson: request.includeGeoJson ? "false" : "true",
    from: `${request.origin.lon};${request.origin.lat}`,
    to: destinationRef ?? `${request.destination.lon};${request.destination.lat}`,
  });
  if (request.datetime) {
    params.set("datetime", request.datetime);
    params.set("datetime_represents", "departure");
  }
  if (request.maxTransfers !== undefined && Number.isInteger(request.maxTransfers) && request.maxTransfers >= 0) {
    params.set("max_nb_transfers", String(request.maxTransfers));
  }
  const allowedIds = navitiaAllowedModeIds(request.allowedModes);
  if (allowedIds?.length) {
    for (const id of allowedIds) params.append("allowed_id[]", id);
  } else if (allowedIds) {
    for (const id of NAVITIA_NEARBY_TRANSIT_FILTER_IDS) params.append("forbidden_uris[]", id);
  }
  return runNetworkTask(async (signal) => {
    const response = await navitiaFetchWithRetry(
      `${navitiaApiBase(options)}/journeys?${params.toString()}`,
      { ...options, signal },
    );

    if (!response.ok) {
      throw new Error(`navitia-journeys-${response.status}`);
    }

    const payload = (await response.json()) as NavitiaJourneysResponse;
    return (payload.journeys ?? []).map((journey) => normalizeNavitiaJourney(journey, new Date().toISOString()));
  }, options.signal);
}

function normalizeNavitiaStopAreaReference(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized?.startsWith("stop_area:") ? normalized : undefined;
}

/**
 * Search the Navitia place index for itinerary destinations. Unlike the
 * marketplace `/places` endpoint, this response already exposes WGS84
 * coordinates for stop areas, so station destinations can be sent directly
 * back to the journey endpoint.
 */
export async function searchNavitiaDestinationPoints(
  query: string,
  searchOptions: NavitiaDestinationSearchOptions = {},
  requestOptions: NavitiaRequestOptions = {},
): Promise<GeocoderPoint[]> {
  const normalizedQuery = query.trim();
  if (normalizedQuery.length < 2) return [];

  const includeStations = searchOptions.includeStations !== false;
  const includePlaces = searchOptions.includePlaces === true;
  const params = new URLSearchParams({
    q: normalizedQuery,
    count: String(Math.max(1, Math.min(20, Math.round(searchOptions.count ?? 8)))),
  });
  if (includeStations) params.append("type[]", "stop_area");
  if (includePlaces) params.append("type[]", "poi");
  const response = await navitiaFetchWithRetry(
    `${navitiaApiBase(requestOptions)}/places?${params.toString()}`,
    requestOptions,
  );
  if (!response.ok) throw new Error(`navitia-place-search-${response.status}`);

  const payload = (await response.json()) as NavitiaPlaceSearchResponse;
  const results: GeocoderPoint[] = [];

  for (const place of payload.places ?? []) {
    const station = includeStations && place.stop_area
      ? mapNavitiaDestinationStopArea(place.stop_area)
      : undefined;
    if (station) {
      results.push(station);
      continue;
    }
    if (!includePlaces || place.embedded_type === "stop_area") continue;

    // A Navitia POI may also carry an embedded address. Prefer the POI so its
    // name and `poi_type` survive the provider boundary; plain addresses are
    // intentionally left to the IGN geocoder and are not POI destinations.
    const embedded = place.poi ?? (place.embedded_type === "poi" ? place.address : undefined);
    if (!embedded) continue;
    const point = mapNavitiaDestinationPlace(place, embedded);
    if (point) results.push(point);
  }

  const seen = new Set<string>();
  return results.filter((point) => {
    const key = point.id ?? `${point.label ?? ""}:${point.lon}:${point.lat}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mapNavitiaDestinationStopArea(stopArea: NavitiaStopArea): GeocoderPoint | undefined {
  const lon = Number(stopArea.coord?.lon);
  const lat = Number(stopArea.coord?.lat);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return undefined;
  const label = stopArea.label?.trim() || stopArea.name?.trim();
  if (!label) return undefined;
  return {
    id: stopArea.id,
    lon,
    lat,
    label,
    provider: "idfm-navitia",
    city: getStopAreaCity(stopArea, label),
    type: "station",
  };
}

function mapNavitiaDestinationPlace(
  place: NavitiaPlaceSearchEntry,
  embedded?: NavitiaPlaceSearchEntry["address"] | NavitiaPlaceSearchEntry["poi"],
): GeocoderPoint | undefined {
  const lon = Number(embedded?.coord?.lon ?? place.coord?.lon);
  const lat = Number(embedded?.coord?.lat ?? place.coord?.lat);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return undefined;
  const label = embedded?.label?.trim()
    || embedded?.name?.trim()
    || place.label?.trim()
    || place.name?.trim();
  if (!label) return undefined;
  const kind = resolveNavitiaPlaceKind(place, embedded);
  const category = resolveNavitiaPlaceCategory(kind)
    ?? resolveNavitiaPlaceCategory(embedded?.category ?? place.category)
    ?? (kind ? "service" : undefined);
  const placeFields = kind || category ? {
    ...(kind ? { kind } : {}),
    ...(category ? { category } : {}),
  } : undefined;
  return {
    id: embedded?.id ?? place.id,
    lon,
    lat,
    label,
    provider: "idfm-navitia",
    city: embedded?.administrative_regions?.[0]?.name
      ?? place.administrative_regions?.[0]?.name,
    type: "place",
    ...placeFields,
  };
}

function resolveNavitiaPlaceKind(
  place: NavitiaPlaceSearchEntry,
  embedded?: NavitiaPlaceSearchEntry["address"] | NavitiaPlaceSearchEntry["poi"],
): string | undefined {
  const candidates = [
    embedded?.poi_type,
    embedded?.kind,
    embedded?.type,
    place.poi_type,
    place.kind,
    place.type,
  ];
  for (const candidate of candidates) {
    const kind = readNavitiaPlaceKind(candidate);
    if (kind) return kind;
  }
  return undefined;
}

function readNavitiaPlaceKind(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (!value || typeof value !== "object") return undefined;

  const record = value as Record<string, unknown>;
  const identifier = firstNonEmptyString(record.id, record.code);
  if (identifier) {
    const normalizedIdentifier = identifier.split(/[:/]/u).at(-1)?.trim();
    if (normalizedIdentifier) return normalizedIdentifier;
  }
  return firstNonEmptyString(record.name, record.label, record.kind);
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.trim().length > 0)?.trim();
}

function resolveNavitiaPlaceCategory(kind: string | undefined): GeocoderPoint["category"] {
  const normalized = kind
    ?.normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  if (!normalized) return undefined;

  if (new Set([
    "shop", "supermarket", "convenience", "department_store", "book", "books", "book_store", "bookshop",
    "clothes", "clothing", "shoe_store", "shoes", "florist", "mall", "marketplace", "electronics",
  ]).has(normalized)) return "shop";
  if (new Set([
    "restaurant", "cafe", "bar", "pub", "fast_food", "food_court", "bakery", "butcher", "ice_cream",
  ]).has(normalized)) return "food";
  if (new Set(["cinema", "theatre", "library", "museum", "gallery", "antiques"]).has(normalized)) return "culture";
  if (new Set(["attraction", "viewpoint", "artwork", "amusement_park", "theme_park", "zoo"]).has(normalized)) return "attraction";
  return undefined;
}

function normalizeNavitiaJourney(journey: NavitiaJourney, observedAt?: string): NearbyJourney {
  const sections: NearbyJourneySection[] = (journey.sections ?? []).map((section) => {
    const fromPoint = normalizeNavitiaJourneyPoint(section.from);
    const toPoint = normalizeNavitiaJourneyPoint(section.to);
    return ({
    // Navitia has returned both display_informations.line and the line fields
    // directly on display_informations over time. Keep both shapes so feeder
    // resolution does not silently lose the T10/N62 line identity.
    ...(() => {
      const display = section.display_informations;
      const line = display?.line ?? display;
      return {
        lineId: line?.id ?? section.links?.find((link) => link.type === "line")?.id,
        lineCode: line?.code ?? line?.name,
        lineAliases: [...new Set([
          line?.code,
          line?.label,
          line?.name,
        ].filter((value): value is string => Boolean(value?.trim())))],
        lineMode: normalizeJourneyLineMode(line),
        lineColor: normalizeNavitiaJourneyColor(display?.color),
        lineTextColor: normalizeNavitiaJourneyColor(display?.text_color),
        direction: display?.direction,
      };
    })(),
    type: section.type,
    mode: section.mode,
    durationSeconds: Number.isFinite(section.duration) ? Math.max(0, section.duration ?? 0) : 0,
    departureDateTime: section.departure_date_time,
    arrivalDateTime: section.arrival_date_time,
    distanceMeters: Number.isFinite(section.length) ? Math.max(0, section.length ?? 0) : undefined,
    fromName: section.from?.name,
    toName: section.to?.name,
    fromStopPointId: section.from?.stop_point?.id ?? (section.from?.id?.startsWith("stop_point:") ? section.from.id : undefined),
    toStopPointId: section.to?.stop_point?.id ?? (section.to?.id?.startsWith("stop_point:") ? section.to.id : undefined),
    fromStopAreaId: section.from?.stop_area?.id ?? section.from?.stop_point?.stop_area?.id,
    toStopAreaId: section.to?.stop_area?.id ?? section.to?.stop_point?.stop_area?.id,
    vehicleJourneyId: section.links?.find((link) => link.type === "vehicle_journey")?.id,
    mission: section.display_informations?.headsign,
    baseDepartureDateTime: section.base_departure_date_time ?? section.departure_date_time,
    baseArrivalDateTime: section.base_arrival_date_time ?? section.arrival_date_time,
    timingSource: section.data_freshness === "realtime" ? "realtime" : section.data_freshness === "adapted_schedule" ? "estimated" : "schedule",
    timingObservedAt: section.data_freshness === "realtime" || section.data_freshness === "adapted_schedule" ? observedAt : undefined,
    fromPoint,
    toPoint,
    geometry: normalizeNavitiaJourneyGeometry(section),
    stopNames: normalizeNavitiaJourneyStopNames(section),
    stopCount: section.stop_date_times && section.stop_date_times.length >= 2 ? section.stop_date_times.length - 1 : undefined,
    });
  });

  return {
    id: journey.id,
    durationSeconds: Number.isFinite(journey.duration)
      ? Math.max(0, journey.duration ?? 0)
      : sections.reduce((sum, section) => sum + section.durationSeconds, 0),
    departureDateTime: journey.departure_date_time,
    arrivalDateTime: journey.arrival_date_time,
    transferCount: Number.isFinite(journey.nb_transfers) ? Math.max(0, journey.nb_transfers ?? 0) : undefined,
    status: journey.status,
    sections,
  };
}

function normalizeNavitiaJourneyGeometry(section: NavitiaJourneySection): { lon: number; lat: number }[] | undefined {
  const candidates: unknown[] = [
    section.geojson?.coordinates,
    section.geojson?.geometry?.coordinates,
    section.path,
  ];
  for (const candidate of candidates) {
    const points = extractJourneyPoints(candidate);
    if (points.length >= 2) return points;
  }
  return undefined;
}

function extractJourneyPoints(value: unknown): { lon: number; lat: number }[] {
  if (Array.isArray(value)) {
    const lon = Number(value[0]);
    const lat = Number(value[1]);
    if (Number.isFinite(lon) && Number.isFinite(lat) && typeof value[0] !== "object" && typeof value[1] !== "object") {
      return [{ lon, lat }];
    }
    return value.flatMap((entry) => extractJourneyPoints(entry));
  }
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const lon = Number(record.lon ?? record.longitude);
  const lat = Number(record.lat ?? record.latitude);
  if (Number.isFinite(lon) && Number.isFinite(lat)) return [{ lon, lat }];
  if (record.coord) return extractJourneyPoints(record.coord);
  if (record.coordinates) return extractJourneyPoints(record.coordinates);
  return [];
}

function normalizeNavitiaJourneyPoint(
  point?: NavitiaJourneyLocation,
): { lon: number; lat: number } | undefined {
  const candidates = [
    point?.coord,
    point?.address?.coord,
    point?.stop_point?.coord,
    point?.stop_area?.coord,
  ];
  for (const candidate of candidates) {
    const lon = typeof candidate?.lon === "string" ? Number(candidate.lon) : candidate?.lon;
    const lat = typeof candidate?.lat === "string" ? Number(candidate.lat) : candidate?.lat;
    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      return { lon: lon as number, lat: lat as number };
    }
  }
  return undefined;
}

function normalizeNavitiaJourneyStopNames(section: NavitiaJourneySection): string[] | undefined {
  const candidates = [
    section.from?.name,
    ...(section.stop_date_times ?? []).map((stopDateTime) =>
      stopDateTime.stop_point?.label
      ?? stopDateTime.stop_point?.name
      ?? stopDateTime.stop_point?.stop_area?.label
      ?? stopDateTime.stop_point?.stop_area?.name
      ?? stopDateTime.stop_area?.label
      ?? stopDateTime.stop_area?.name),
    section.to?.name,
  ];
  const seen = new Set<string>();
  const names = candidates
    .map((name) => name?.trim())
    .filter((name): name is string => Boolean(name))
    .filter((name) => {
      const key = name
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLocaleLowerCase("fr-FR")
        .replace(/\s*\([^)]*\)\s*$/u, "")
        .replace(/\s+/gu, " ")
        .trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return names.length > 0 ? names : undefined;
}

function normalizeNavitiaJourneyColor(value?: string): string | undefined {
  const normalized = value?.trim().replace(/^#/u, "");
  return normalized && /^[0-9a-f]{6}$/iu.test(normalized) ? `#${normalized}` : undefined;
}

function normalizeJourneyLineMode(
  line?: NavitiaJourneyLine,
): NearbyJourneySection["lineMode"] {
  const lineCode = line?.code?.trim() ?? line?.name?.trim() ?? "";
  const commercialMode = typeof line?.commercial_mode === "string"
    ? line.commercial_mode
    : line?.commercial_mode?.name;
  const physicalMode = typeof line?.physical_mode === "string"
    ? line.physical_mode
    : line?.physical_mode?.name;
  const names = [
    ...(commercialMode ? [commercialMode] : []),
    ...(physicalMode ? [physicalMode] : []),
    ...(line?.physical_modes ?? []).flatMap((mode) => [mode.id, mode.name]),
  ]
    .filter((value): value is string => Boolean(value))
    .join(" ")
    .toLocaleLowerCase("fr-FR");
  if (/^N\d{1,3}$/iu.test(lineCode)) return "NOCTILIEN";
  if (names.includes("metro") || names.includes("métro")) return "METRO";
  if (names.includes("rer")) return "RER";
  if (names.includes("transilien") || names.includes("train")) return "TRANSILIEN";
  if (names.includes("tram")) return "TRAM";
  if (names.includes("noctilien")) return "NOCTILIEN";
  if (names.includes("cable") || names.includes("téléphérique")) return "CABLE";
  if (names.includes("bus")) return "BUS";
  return undefined;
}

export async function fetchTransitFamilyOptions(
  options: NavitiaRequestOptions = {},
): Promise<TransitFamilyOption[]> {
  const searchParams = new URLSearchParams({
    count: "100",
    disable_disruption: "true",
  });
  const response = await navitiaFetchWithRetry(
    `${navitiaApiBase(options)}/commercial_modes?${searchParams}`,
    options,
  );

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const payload = (await response.json()) as NavitiaCommercialModesResponse;
  const familyOptions = (payload.commercial_modes ?? [])
    .map((mode) => mapCommercialModeToFamily(mode))
    .filter((option): option is TransitFamilyOption => option !== null);
  const dedupedOptions = new Map<TransitFamily, TransitFamilyOption>();

  familyOptions.forEach((option) => {
    const existing = dedupedOptions.get(option.family);

    if (!existing) {
      dedupedOptions.set(option.family, option);
      return;
    }

    const commercialModeIds = Array.from(
      new Set([
        ...(existing.commercialModeIds ?? [existing.id]),
        ...(option.commercialModeIds ?? [option.id]),
      ]),
    );

    dedupedOptions.set(option.family, {
      ...existing,
      commercialModeIds: commercialModeIds.length > 1 ? commercialModeIds : undefined,
    });
  });

  return Array.from(dedupedOptions.values()).sort((left, right) =>
    familyOrder.indexOf(left.family) - familyOrder.indexOf(right.family),
  );
}

export async function searchTransitLines(
  network: TransitFamilyOption,
  query: string,
  options: NavitiaRequestOptions = {},
): Promise<LineSearchOption[]> {
  const trimmedQuery = query.trim();
  const normalizedQuery = normalizeText(trimmedQuery);
  const primaryLines = trimmedQuery
    ? await searchLinesWithPtObjects(network, trimmedQuery, options)
    : await fetchLinesForCommercialModes(network, options);
  const primaryResults = mapSearchLines(primaryLines, network, normalizedQuery);

  if (primaryResults.length > 0 || !trimmedQuery) {
    return primaryResults;
  }

  const modeLines = await fetchLinesForCommercialModes(network, options);

  return mapSearchLines(modeLines, network, normalizedQuery);
}

function mapSearchLines(
  lines: NavitiaLine[],
  network: TransitFamilyOption,
  normalizedQuery: string,
): LineSearchOption[] {
  return dedupeLines(lines)
    .filter((line) => lineMatchesTransitFamily(line, network.family))
    .filter((line) => {
      if (!normalizedQuery) {
        return true;
      }

      return fuzzyMatches(normalizedQuery, [line.code, line.name]);
    })
    .sort(compareLines)
    .map((line) => mapLineToSearchOption(line, network));
}

export async function searchLineStations(
  line: LineSearchOption,
  query: string,
  options: NavitiaRequestOptions = {},
): Promise<StationSearchOption[]> {
  const stations = await fetchLineStationsByLineId(line.navitiaId, options);
  const normalizedQuery = normalizeText(query.trim());

  return stations
    .filter((station) => {
      if (!normalizedQuery) {
        return true;
      }

      return fuzzyMatches(normalizedQuery, [station.label, station.city]);
    })
    .sort((left, right) => left.label.localeCompare(right.label, "fr"));
}

async function fetchLineStationsByLineId(
  lineId: string,
  options: NavitiaRequestOptions = {},
): Promise<StationSearchOption[]> {
  const searchParams = new URLSearchParams({
    count: "100",
    disable_disruption: "true",
    disable_geojson: "true",
  });
  const stopAreas = await fetchPaginatedCollection<
    NavitiaStopAreasResponse,
    NavitiaStopArea
  >(
    `${navitiaApiBase(options)}/lines/${encodeURIComponent(lineId)}/stop_areas`,
    searchParams,
    "stop_areas",
    MAX_STATION_RESULTS,
    options,
  );

  return dedupeStations(stopAreas.map(mapStopAreaToStation));
}

export async function fetchLineRouteSequences(
  line: LineSearchOption,
  preferCompletePatterns = false,
): Promise<LineRouteSequence[]> {
  const sequences = await fetchLineRouteSequencesByLineId(
    line.navitiaId,
    line.label,
    preferCompletePatterns,
  );

  if (sequences.length > 0) {
    return sequences;
  }

  const fallbackStations = await searchLineStations(line, "");

  if (fallbackStations.length > 1) {
    return [
      {
        id: `${line.id}:fallback`,
        label: line.label,
        direction: line.label,
        stops: fallbackStations.map((station) => ({
          id: createTopologyStationId(station.label),
          label: station.label,
          city: station.city,
          lon: undefined,
          lat: undefined,
          station: {
            ...station,
            id: createTopologyStationId(station.label),
          },
        })),
      },
    ];
  }

  return [];
}

/**
 * Reads the cache-backed server topology without falling back to Navitia.
 * Nearby realtime boards use this path so an exhausted Navitia quota cannot
 * prevent calls to the separately-quotad SIRI next-departures API.
 */
export function fetchCachedLineRouteSequences(
  line: LineSearchOption,
  preferCompletePatterns = false,
  signal?: AbortSignal,
): Promise<LineRouteSequence[]> {
  return fetchLineRouteSequencesByLineId(
    line.navitiaId,
    line.label,
    preferCompletePatterns,
    signal,
  );
}

export async function fetchLineRouteSummaries(
  lineId: string,
): Promise<Array<{ id: string; label: string; direction?: string }>> {
  const routes = await fetchLineRoutesById(lineId);

  return routes.map((route) => ({
    id: route.id,
    label: route.name ?? route.direction?.name ?? route.id,
    direction: cleanNavitiaDirection(route.direction?.name ?? route.name ?? ""),
  }));
}

export async function fetchLineStationTransferSummaries(
  line: LineSearchOption,
  limit = 18,
): Promise<Record<string, TransferLineOption[]>> {
  const stations = await searchLineStations(line, "");
  const entries = await Promise.all(
    stations.slice(0, limit).map(async (station) => [
      station.id,
      await fetchStationTransfers(station, line.id),
    ] as const),
  );

  return Object.fromEntries(entries);
}

export async function fetchStationTransfers(
  station: StationSearchOption,
  currentLineId?: string,
  options: NavitiaRequestOptions = {},
): Promise<TransferLineOption[]> {
  const normalizedCurrentLineId = normalizeTransferLineId(currentLineId);
  const stopAreaRef = station.scheduleStopAreaRef ?? station.id;
  const stopAreaRefs = await resolveTransferStopAreaRefs(
    station,
    stopAreaRef,
    options,
  );
  const lines: NavitiaLine[] = [];

  for (const ref of stopAreaRefs) {
    const stopAreaLines = await fetchLinesForStopArea(ref, options).catch(
      (): NavitiaLine[] => [],
    );

    lines.push(...stopAreaLines);
  }

  return dedupeTransferOptions(
    dedupeLines(lines)
      .filter(
        (line) =>
          !normalizedCurrentLineId ||
          normalizeTransferLineId(line.id) !== normalizedCurrentLineId,
      )
      .map(mapLineToTransferOption),
  ).sort(compareTransferLines);
}

async function resolveTransferStopAreaRefs(
  station: StationSearchOption,
  stopAreaRef: string,
  options: NavitiaRequestOptions,
): Promise<string[]> {
  if (options.transferScope === "direct") {
    // Dense line diagrams need stable interchange badges quickly; the wider
    // walking-radius search is reserved for station-selection surfaces.
    return [stopAreaRef];
  }

  const cacheKey = createNavitiaCacheKey(
    options,
    `transfer-stop-areas:${stopAreaRef}:${station.label}`,
  );
  const cached = transferStopAreaRefsCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  const request = fetchTransferStopAreaRefs(station, stopAreaRef, options).catch(
    () => [stopAreaRef],
  );

  transferStopAreaRefsCache.set(cacheKey, request);

  return request;
}

async function fetchTransferStopAreaRefs(
  station: StationSearchOption,
  stopAreaRef: string,
  options: NavitiaRequestOptions,
): Promise<string[]> {
  if (!isResolvableNavitiaStopAreaRef(stopAreaRef)) {
    return [stopAreaRef];
  }

  const refs = new Map<string, number>();

  refs.set(stopAreaRef, 0);

  const [connections, nearbyPlaces] = await Promise.all([
    fetchTransferConnections(stopAreaRef, options).catch(
      (): NavitiaConnection[] => [],
    ),
    fetchNearbyStopAreas(stopAreaRef, options).catch(
      (): NavitiaNearbyPlace[] => [],
    ),
  ]);
  const connectedNames = createConnectedTransferNames(connections);

  nearbyPlaces.forEach((place) => {
    const stopArea = place.stop_area;

    if (!stopArea?.id) {
      return;
    }

    if (
      stopArea.id === stopAreaRef ||
      stopAreaMatchesConnectedTransferNames(stopArea, connectedNames)
    ) {
      refs.set(
        stopArea.id,
        Math.min(refs.get(stopArea.id) ?? Number.POSITIVE_INFINITY, parseDistance(place.distance)),
      );
    }
  });

  if (nearbyPlaces.length > 0) {
    // Large interchanges can already expose a few connected stop areas through
    // Navitia while still omitting same-pole stop areas from another mode. Run
    // the station-name pass every time so "Chatelet - Les Halles" also pulls
    // nearby "Chatelet" / "Les Halles" metro stop areas instead of stopping at
    // the directly connected RER stop areas.
    addSameNamedNearbyStopAreas(station, nearbyPlaces, refs);
  }

  return Array.from(refs.entries())
    .sort((left, right) => left[1] - right[1])
    .map(([ref]) => ref)
    .slice(0, MAX_TRANSFER_STOP_AREA_LINE_LOOKUPS);
}

async function fetchLinesForStopArea(
  stopAreaRef: string,
  options: NavitiaRequestOptions = {},
): Promise<NavitiaLine[]> {
  const cacheKey = createNavitiaCacheKey(options, `stop-area-lines:${stopAreaRef}`);
  const cached = stopAreaLinesCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  const searchParams = new URLSearchParams({
    count: "80",
    disable_disruption: "true",
    disable_geojson: "true",
  });
  const request = fetchPaginatedCollection<NavitiaLinesResponse, NavitiaLine>(
    `${navitiaApiBase(options)}/stop_areas/${encodeURIComponent(stopAreaRef)}/lines`,
    searchParams,
    "lines",
    120,
    options,
  ).catch((error) => {
    stopAreaLinesCache.delete(cacheKey);
    throw error;
  });

  stopAreaLinesCache.set(cacheKey, request);

  return request;
}

function fetchTransferConnections(
  stopAreaRef: string,
  options: NavitiaRequestOptions,
): Promise<NavitiaConnection[]> {
  const searchParams = new URLSearchParams({
    count: String(MAX_TRANSFER_CONNECTIONS),
    disable_disruption: "true",
    disable_geojson: "true",
  });

  return fetchPaginatedCollection<NavitiaConnectionsResponse, NavitiaConnection>(
    `${navitiaApiBase(options)}/stop_areas/${encodeURIComponent(stopAreaRef)}/connections`,
    searchParams,
    "connections",
    MAX_TRANSFER_CONNECTIONS,
    options,
  );
}

function fetchNearbyStopAreas(
  stopAreaRef: string,
  options: NavitiaRequestOptions,
): Promise<NavitiaNearbyPlace[]> {
  const searchParams = new URLSearchParams({
    count: String(MAX_TRANSFER_NEARBY_STOP_AREAS),
    disable_disruption: "true",
    disable_geojson: "true",
    distance: String(TRANSFER_NEARBY_DISTANCE_METERS),
  });

  searchParams.append("type[]", "stop_area");

  return fetchPaginatedCollection<NavitiaPlacesNearbyResponse, NavitiaNearbyPlace>(
    `${navitiaApiBase(options)}/stop_areas/${encodeURIComponent(stopAreaRef)}/places_nearby`,
    searchParams,
    "places_nearby",
    MAX_TRANSFER_NEARBY_STOP_AREAS,
    options,
  );
}

function createConnectedTransferNames(
  connections: NavitiaConnection[],
): Set<string> {
  const names = new Set<string>();

  connections
    .filter(connectionHasTransferDuration)
    .forEach((connection) => {
      [connection.origin, connection.destination].forEach((stopPoint) => {
        addTransferNameVariants(names, stopPoint?.name);
        addTransferNameVariants(names, stopPoint?.label);
      });
    });

  return names;
}

function connectionHasTransferDuration(connection: NavitiaConnection): boolean {
  const displayDuration = Number(connection.display_duration);
  const duration = Number(connection.duration);

  return (
    (Number.isFinite(displayDuration) &&
      displayDuration <= TRANSFER_CONNECTION_MAX_DISPLAY_DURATION_SECONDS) ||
    (Number.isFinite(duration) &&
      duration <= TRANSFER_CONNECTION_MAX_DURATION_SECONDS)
  );
}

function stopAreaMatchesConnectedTransferNames(
  stopArea: NavitiaStopArea,
  connectedNames: Set<string>,
): boolean {
  const candidates = createTransferNameVariants(stopArea.name)
    .concat(createTransferNameVariants(stopArea.label));

  return candidates.some((candidate) =>
    Array.from(connectedNames).some((connectedName) =>
      transferNamesAreCompatible(candidate, connectedName),
    ),
  );
}

function addSameNamedNearbyStopAreas(
  station: StationSearchOption,
  nearbyPlaces: NavitiaNearbyPlace[],
  refs: Map<string, number>,
): void {
  const stationNames = createTransferNameVariants(station.label);

  nearbyPlaces.forEach((place) => {
    const stopArea = place.stop_area;

    if (!stopArea?.id) {
      return;
    }

    const stopAreaNames = createTransferNameVariants(stopArea.name)
      .concat(createTransferNameVariants(stopArea.label));
    const matchesStationName = stopAreaNames.some((stopAreaName) =>
      stationNames.some((stationName) =>
        transferNamesAreCompatible(stopAreaName, stationName),
      ),
    );

    if (matchesStationName) {
      refs.set(
        stopArea.id,
        Math.min(refs.get(stopArea.id) ?? Number.POSITIVE_INFINITY, parseDistance(place.distance)),
      );
    }
  });
}

function addTransferNameVariants(
  names: Set<string>,
  value: string | undefined,
): void {
  createTransferNameVariants(value).forEach((name) => names.add(name));
}

function createTransferNameVariants(value: string | undefined): string[] {
  const normalized = normalizeTransferName(value);

  if (!normalized) {
    return [];
  }

  const compacted = normalized.replace(/\s+/g, "");

  return Array.from(new Set([normalized, compacted])).filter(
    (variant) => variant.length >= 3,
  );
}

function transferNamesAreCompatible(left: string, right: string): boolean {
  if (!left || !right) {
    return false;
  }

  if (left === right) {
    return true;
  }

  if (
    !left.includes(" ") &&
    !right.includes(" ") &&
    (left.includes(right) || right.includes(left))
  ) {
    return Math.min(left.length, right.length) >= 8;
  }

  const leftTokens = createTransferNameTokens(left);
  const rightTokens = createTransferNameTokens(right);
  const shortestTokenCount = Math.min(leftTokens.size, rightTokens.size);

  if (shortestTokenCount === 0) {
    return false;
  }

  const sharedTokenCount = Array.from(leftTokens).filter((token) =>
    rightTokens.has(token),
  ).length;

  return sharedTokenCount >= Math.min(shortestTokenCount, 2);
}

function createTransferNameTokens(value: string): Set<string> {
  return new Set(
    value
      .split(/\s+/u)
      .filter((token) => token.length >= 3)
      .filter((token) => !["gare", "station", "metro", "rer"].includes(token)),
  );
}

function normalizeTransferName(value: string | undefined): string {
  return normalizeText(cleanStationLabel(value ?? ""))
    .replace(/[’']/gu, " ")
    .replace(/[^a-z0-9]+/gu, " ")
    .replace(/\b(paris|metro|metropolitain)\b/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseDistance(value: string | number | undefined): number {
  const distance = Number(value);

  return Number.isFinite(distance) ? distance : Number.POSITIVE_INFINITY;
}

function isResolvableNavitiaStopAreaRef(value: string): boolean {
  return /^stop_area:IDFM:\d+$/u.test(value);
}

interface DeparturePatternOptions {
  lineTopology?: LineRouteSequence[];
  hydrateTransfers?: boolean;
  signal?: AbortSignal;
}

const callingPatternRequests = new Map<string, { expiresAt: number; request: Promise<unknown> }>();

/** Share route tables between consecutive trains, while refreshing realtime changes. */
function cacheCallingPatternRequest<T>(key: string, load: () => Promise<T>): Promise<T> {
  const cached = callingPatternRequests.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.request as Promise<T>;
  if (callingPatternRequests.size >= 128) {
    callingPatternRequests.delete(callingPatternRequests.keys().next().value!);
  }
  const request = load();
  callingPatternRequests.set(key, { expiresAt: Date.now() + 30_000, request });
  void request.catch(() => {
    if (callingPatternRequests.get(key)?.request === request) callingPatternRequests.delete(key);
  });
  return request;
}

export async function fetchDepartureCallingPattern(
  board: TransitBoardConfig,
  departure: Departure,
  options: DeparturePatternOptions = {},
): Promise<DepartureCallingPattern> {
  const patternDeparture: Departure = {
    ...departure,
    stopName: board.title || departure.stopName,
  };
  const lineId = board.schedule?.lineRef ?? navitiaLineIdFromSiriRef(board.line.ref);
  options.signal?.throwIfAborted();
  const routes = await cacheCallingPatternRequest(`routes:${lineId}`, () =>
    fetchLineRoutesById(lineId, { signal: AbortSignal.timeout(10_000) }),
  );
  const lineTopologyPromise = options.lineTopology ? Promise.resolve(options.lineTopology) : fetchLineRouteSequencesByLineId(
    lineId,
    board.line.shortName || board.line.longName,
  )
    .then((sequences) => options.hydrateTransfers === false ? sequences : hydrateLineTopologyTransfers(sequences, lineId))
    .catch(() =>
      fetchLineTopologyFromRoutes(routes, board.line.shortName || board.line.longName)
        .then((sequences) => hydrateLineTopologyTransfers(sequences, lineId)),
    );
  const candidateRoutes = sortRoutesForDeparture(routes, patternDeparture);

  for (const route of candidateRoutes) {
    options.signal?.throwIfAborted();
    const schedules = await fetchRouteSchedulesForDeparture(route, patternDeparture, options.signal).catch(
      () => [],
    );

    for (const schedule of schedules) {
      const pattern = mapRouteScheduleToCallingPattern(schedule, patternDeparture);

      if (pattern && patternMatchesDepartureDestination(pattern, patternDeparture)) {
        const hydratedPattern = options.hydrateTransfers === false ? pattern : await hydrateCallingPatternTransfers(
          pattern,
          lineId,
        );
        const lineTopology = await lineTopologyPromise;

        const mergedPattern = mergePatternWithTopologyTransfers(
          hydratedPattern,
          lineTopology,
        );

        return {
          ...classifyPatternOnwardStops(
            mergedPattern,
            lineTopology,
            patternDeparture,
          ),
          lineTopology,
        };
      }
    }
  }

  options.signal?.throwIfAborted();
  // The caller already has a NeTEx diagram. Do not invent calls from another route.
  if (options.lineTopology) {
    return {
      departureId: departure.id,
      destination: departure.destination,
      serviceType: "inconnu",
      calls: [],
      lineTopology: options.lineTopology,
    };
  }

  const fallbackRoute = candidateRoutes[0] ?? routes[0];

  if (fallbackRoute) {
    const stops = await fetchOrderedRouteStops(fallbackRoute).catch(() => []);

    if (stops.length > 0) {
      const rawFallback: DepartureCallingPattern = {
        departureId: departure.id,
        destination: departure.destination,
        serviceType: "inconnu",
        calls: mapFallbackRouteStopsToCalls(stops, patternDeparture),
      };
      const fallbackPattern = options.hydrateTransfers === false ? rawFallback : await hydrateCallingPatternTransfers(rawFallback, lineId);
      const lineTopology = await lineTopologyPromise;

      const mergedPattern = mergePatternWithTopologyTransfers(
        fallbackPattern,
        lineTopology,
      );

      return {
        ...classifyPatternOnwardStops(
          mergedPattern,
          lineTopology,
          patternDeparture,
        ),
        lineTopology,
      };
    }
  }

  return {
    departureId: departure.id,
    destination: departure.destination,
    serviceType: "inconnu",
    calls: [],
    lineTopology: await lineTopologyPromise,
    error: "Desserte indisponible pour ce passage.",
  };
}

function classifyPatternOnwardStops(
  pattern: DepartureCallingPattern,
  lineTopology: LineRouteSequence[],
  departure: Departure,
): DepartureCallingPattern {
  // A line's theoretical stops are no evidence of what an unmatched train serves.
  if (pattern.serviceType === "inconnu") return pattern;
  const servedCalls = pattern.calls.filter((call) => call.served);
  const currentCall = pattern.calls.find((call) => call.current);
  const currentMatchesDeparture = currentCall !== undefined &&
    createTopologyTransferStationKey(currentCall.label) === createTopologyTransferStationKey(departure.stopName);
  const servedDestination = servedCalls[servedCalls.length - 1];

  if (
    currentMatchesDeparture &&
    servedDestination &&
    servedCalls.length > 1
  ) {
    const corridor = findTopologyCorridorStops(lineTopology, currentCall!, servedDestination, servedCalls);
    if (!corridor?.length) return { ...pattern, serviceType: "inconnu" };
    const matches = (call: DepartureCall, stop: LineRouteStop) =>
      call.stopAreaRef === stop.id || call.id === stop.id ||
      createTopologyTransferStationKey(call.label) === createTopologyTransferStationKey(stop.label);
    if (!servedCalls.every((call) => corridor.some((stop) => matches(call, stop)))) {
      return { ...pattern, serviceType: "inconnu" };
    }
    const skippedStops = corridor.filter((stop) => !servedCalls.some((call) => matches(call, stop)));
    const serviceType = classifyRemainingStops(corridor.length - skippedStops.length, corridor.length);
    return {
      ...pattern,
      serviceType,
      serviceSection: serviceType === "semi-direct" ? inferSkippedStopSection(skippedStops, lineTopology) : undefined,
    };
  }

  return { ...pattern, serviceType: "inconnu" };
}

function findTopologyCorridorStops(
  lineTopology: LineRouteSequence[],
  current: DepartureCall,
  destination: DepartureCall,
  served: DepartureCall[],
): LineRouteStop[] | undefined {
  const matches = (stop: LineRouteStop, call: DepartureCall) =>
    [stop.id, stop.station.id, stop.station.scheduleStopAreaRef].some((id) =>
      id && (id === call.id || id === call.stopAreaRef),
    ) || createTopologyTransferStationKey(stop.label) === createTopologyTransferStationKey(call.label);
  const candidates = lineTopology
    .map((sequence) => dedupeStopSequence(sequence.stops))
    .flatMap((stops) => {
      const startIndex = stops.findIndex((stop) =>
        matches(stop, current),
      );
      const destinationIndex = stops.findIndex((stop) =>
        matches(stop, destination),
      );

      if (startIndex < 0 || destinationIndex < 0 || startIndex === destinationIndex) {
        return [];
      }

      const minIndex = Math.min(startIndex, destinationIndex);
      const maxIndex = Math.max(startIndex, destinationIndex);
      const corridor = stops.slice(minIndex, maxIndex + 1);
      if (!served.every((call) => corridor.some((stop) => matches(stop, call)))) return [];

      return [
        {
          stops: startIndex <= destinationIndex ? corridor : corridor.reverse(),
          distance: Math.abs(destinationIndex - startIndex),
        },
      ];
    })
    .sort((left, right) => right.distance - left.distance);

  if (candidates[0]) return candidates[0].stops;

  // NeTEx also exposes a line as adjacent segments plus branches, rather than
  // one end-to-end sequence. Stitch only the corridor between the two calls.
  const stopsById = new Map(lineTopology.flatMap((sequence) => sequence.stops).map((stop) => [stop.id, stop]));
  const first = [...stopsById.values()].find((stop) => matches(stop, current));
  const last = [...stopsById.values()].find((stop) => matches(stop, destination));
  if (!first || !last) return undefined;
  const neighbors = new Map<string, Set<string>>();
  for (const sequence of lineTopology) {
    sequence.stops.slice(1).forEach((stop, index) => {
      const previous = sequence.stops[index];
      if (!neighbors.has(previous.id)) neighbors.set(previous.id, new Set());
      if (!neighbors.has(stop.id)) neighbors.set(stop.id, new Set());
      neighbors.get(previous.id)!.add(stop.id);
      neighbors.get(stop.id)!.add(previous.id);
    });
  }
  const queue = [first.id];
  const parent = new Map<string, string | undefined>([[first.id, undefined]]);
  for (let index = 0; index < queue.length && !parent.has(last.id); index++) {
    for (const neighbor of neighbors.get(queue[index]) ?? []) {
      if (parent.has(neighbor)) continue;
      parent.set(neighbor, queue[index]);
      queue.push(neighbor);
    }
  }
  if (!parent.has(last.id)) return undefined;
  const corridor: LineRouteStop[] = [];
  for (let id: string | undefined = last.id; id; id = parent.get(id)) corridor.push(stopsById.get(id)!);
  corridor.reverse();
  return served.every((call) => corridor.some((stop) => matches(stop, call))) ? corridor : undefined;
}

export function lineStopMatchesDepartureStation(
  stop: LineRouteStop,
  departure: Departure,
): boolean {
  const lineRefs = [
    stop.id,
    stop.station.id,
    stop.station.monitoringRef,
    stop.station.scheduleStopAreaRef,
  ].filter((ref): ref is string => Boolean(ref));
  const departureRefs = [
    departure.monitoringRef,
    departure.navitiaStopPointRef,
  ].filter((ref): ref is string => Boolean(ref));

  if (lineRefs.some((ref) => departureRefs.includes(ref))) {
    return true;
  }

  return labelsMatchStation(stop.label, departure.stopName);
}

function labelsMatchStation(left: string | undefined, right: string | undefined): boolean {
  const leftKey = normalizeText(left);
  const rightKey = normalizeText(right);

  return Boolean(
    leftKey &&
      rightKey &&
      (leftKey.includes(rightKey) || rightKey.includes(leftKey)),
  );
}

function mergePatternWithTopologyTransfers(
  pattern: DepartureCallingPattern,
  lineTopology: LineRouteSequence[],
): DepartureCallingPattern {
  const transfersByStationKey = new Map<string, TransferLineOption[]>();

  lineTopology.forEach((sequence) => {
    sequence.stops.forEach((stop) => {
      if (!stop.transferLines || stop.transferLines.length === 0) {
        return;
      }

      const key = createTopologyTransferStationKey(stop.label);
      transfersByStationKey.set(
        key,
        dedupeTransferOptions([
          ...(transfersByStationKey.get(key) ?? []),
          ...stop.transferLines,
        ]),
      );
    });
  });

  return {
    ...pattern,
    calls: pattern.calls.map((call) => ({
      ...call,
      transferLines: dedupeTransferOptions([
        ...(call.transferLines ?? []),
        ...(transfersByStationKey.get(createTopologyTransferStationKey(call.label)) ?? []),
      ]),
    })),
  };
}

function createTopologyTransferStationKey(label: string): string {
  return normalizeText(cleanTopologyStationLabel(label));
}

async function hydrateLineTopologyTransfers(
  sequences: LineRouteSequence[],
  currentLineId: string,
): Promise<LineRouteSequence[]> {
  const selectableStations = await fetchLineStationsByLineId(currentLineId).catch(
    () => [],
  );
  const stopsByKey = new Map<string, LineRouteStop>();

  sequences.forEach((sequence) => {
    sequence.stops.forEach((stop) => {
      const key = stop.station.scheduleStopAreaRef ?? stop.id;

      if (!stopsByKey.has(key)) {
        stopsByKey.set(key, stop);
      }
    });
  });

  const transferEntries = new Map<string, TransferLineOption[]>();
  const stops = Array.from(stopsByKey.entries()).slice(0, MAX_PATTERN_TRANSFER_STATIONS);

  for (let index = 0; index < stops.length; index += PATTERN_TRANSFER_BATCH_SIZE) {
    const batch = stops.slice(index, index + PATTERN_TRANSFER_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async ([key, stop]) => [
        key,
        await fetchTransfersForStationSelection(
          findMatchingSelectableStation(stop, selectableStations) ?? stop.station,
          currentLineId,
        ).catch(() => []),
      ] as const),
    );

    results.forEach(([key, transfers]) => {
      transferEntries.set(key, transfers);
    });
  }

  return sequences.map((sequence) => ({
    ...sequence,
    stops: sequence.stops.map((stop) => ({
      ...stop,
      transferLines:
        transferEntries.get(stop.station.scheduleStopAreaRef ?? stop.id) ??
        stop.transferLines,
    })),
  }));
}

function findMatchingSelectableStation(
  stop: LineRouteStop,
  stations: StationSearchOption[],
): StationSearchOption | undefined {
  const stopLabelKey = normalizeText(stop.label);
  const stopCityKey = normalizeText(stop.city);

  return stations.find((station) => {
    const stationLabelKey = normalizeText(station.label);
    const stationCityKey = normalizeText(station.city);

    return (
      stationLabelKey === stopLabelKey &&
      (!stopCityKey || !stationCityKey || stationCityKey === stopCityKey)
    );
  });
}

async function hydrateCallingPatternTransfers(
  pattern: DepartureCallingPattern,
  currentLineId: string,
): Promise<DepartureCallingPattern> {
  const transferTargets = dedupeDepartureCallsForTransfers(pattern.calls)
    .map(createStationFromDepartureCall)
    .filter((station): station is StationSearchOption => Boolean(station))
    .slice(0, MAX_PATTERN_TRANSFER_STATIONS);

  if (transferTargets.length === 0) {
    return pattern;
  }

  const transferEntries = new Map<string, TransferLineOption[]>();

  for (
    let index = 0;
    index < transferTargets.length;
    index += PATTERN_TRANSFER_BATCH_SIZE
  ) {
    const batch = transferTargets.slice(index, index + PATTERN_TRANSFER_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (station) => [
        createStationTransferKey(station),
        await fetchTransfersForStationSelection(station, currentLineId).catch(
          () => [],
        ),
      ] as const),
    );

    results.forEach(([stopAreaRef, transfers]) => {
      transferEntries.set(stopAreaRef, transfers);
    });
  }

  return {
    ...pattern,
    calls: pattern.calls.map((call) => ({
      ...call,
      transferLines: call.stopAreaRef
        ? transferEntries.get(call.stopAreaRef) ?? call.transferLines
        : call.transferLines,
    })),
  };
}

function dedupeDepartureCallsForTransfers(calls: DepartureCall[]): DepartureCall[] {
  const deduped = new Map<string, DepartureCall>();

  calls.forEach((call) => {
    deduped.set(createCallTransferKey(call), call);
  });

  return Array.from(deduped.values());
}

function createCallTransferKey(call: DepartureCall): string {
  return call.stopAreaRef ?? `${normalizeText(call.label)}:${normalizeText(call.city)}`;
}

function createStationFromDepartureCall(
  call: DepartureCall,
): StationSearchOption | undefined {
  if (!call.stopAreaRef) {
    return undefined;
  }

  return {
    id: call.stopAreaRef,
    label: call.label,
    city: call.city,
    monitoringRef: "",
    scheduleStopAreaRef: call.stopAreaRef,
  };
}

function fetchTransfersForStationSelection(
  station: StationSearchOption,
  currentLineId: string,
): Promise<TransferLineOption[]> {
  const cacheKey = `${currentLineId}::${createStationTransferKey(station)}`;
  const cached = structuralTransferCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  const request = fetchStationTransfersWithRetry(station, currentLineId)
    .then((transfers) => transfers.slice(0, 40))
    .catch((error) => {
      structuralTransferCache.delete(cacheKey);
      throw error;
    });

  structuralTransferCache.set(cacheKey, request);

  return request;
}

async function fetchStationTransfersWithRetry(
  station: StationSearchOption,
  currentLineId: string,
): Promise<TransferLineOption[]> {
  try {
    return await fetchStationTransfers(station, currentLineId);
  } catch (error) {
    await wait(180);
    return fetchStationTransfers(station, currentLineId);
  }
}

function wait(durationMs: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, durationMs);
  });
}

function createStationTransferKey(station: StationSearchOption): string {
  return station.scheduleStopAreaRef ?? station.id;
}

type RawLineTopologyRoute = {
  id: string;
  label: string;
  stops: LineRouteStop[];
};

interface ServerLineTopology {
  stations: Array<{
    id: string;
    name: string;
    city?: string;
    lat?: number;
    lon?: number;
    projectedX?: number;
    projectedY?: number;
    quays?: Array<{
      id: string;
      name: string;
      projectedX: number;
      projectedY: number;
      srsName?: string;
    }>;
  }>;
  segments?: Array<{
    id: string;
    from: string;
    to: string;
  }>;
  patterns: Array<{
    id: string;
    terminalFrom: string;
    terminalTo: string;
    stops: string[];
    quayIds?: Array<string | undefined>;
    monitoringRefs?: Array<string | undefined>;
  }>;
}

export function convertServerTopologyToLineRouteSequences(
  topology: ServerLineTopology,
  preferCompletePatterns = false,
): LineRouteSequence[] {
  const stations = new Map(topology.stations.map((station) => [station.id, station]));
  const segmentSequences = (topology.segments ?? [])
    .map<LineRouteSequence | undefined>((segment) => {
      const from = stations.get(segment.from);
      const to = stations.get(segment.to);

      if (!from || !to) {
        return undefined;
      }

      return {
        id: segment.id,
        label: `${from.name} ↔ ${to.name}`,
        direction: to.name,
        topologySource: "server",
        stops: [from, to].map((station) => createServerTopologyRouteStop(station)),
      } satisfies LineRouteSequence;
    })
    .filter((sequence): sequence is LineRouteSequence => Boolean(sequence));

  if (!preferCompletePatterns && segmentSequences.length > 0) {
    return segmentSequences;
  }

  const patternSequences = selectDirectionalStopSequencePatterns(topology.patterns)
    .map((pattern) => {
      const stops = pattern.stops.flatMap((stationId, index) => {
        const station = stations.get(stationId);

        if (!station) {
          return [];
        }

        return [createServerTopologyRouteStop(
          station,
          pattern.quayIds?.[index],
          pattern.monitoringRefs?.[index],
        )];
      });

      return {
        id: pattern.id,
        label: `${pattern.terminalFrom} ↔ ${pattern.terminalTo}`,
        direction: pattern.terminalTo,
        topologySource: "server",
        stops,
      } satisfies LineRouteSequence;
    })
    .filter((sequence) => sequence.stops.length >= 2);

  return patternSequences.length > 0 ? patternSequences : segmentSequences;
}

function createServerTopologyRouteStop(
  station: ServerLineTopology["stations"][number],
  quayId?: string,
  monitoringRef?: string,
): LineRouteStop {
  const searchStation: StationSearchOption = {
    id: station.id,
    label: station.name,
    city: station.city,
    monitoringRef: monitoringRef ?? "",
    scheduleStopAreaRef: station.id,
  };

  const quays = quayId
    ? station.quays?.filter((quay) => quay.id === quayId)
    : station.quays;

  return {
    id: station.id,
    label: station.name,
    city: station.city,
    lat: station.lat,
    lon: station.lon,
    projectedX: station.projectedX,
    projectedY: station.projectedY,
    ...(quays?.length ? { quays } : {}),
    station: searchStation,
  };
}

async function fetchLineRouteSequencesByLineId(
  lineId: string,
  lineLabel: string,
  preferCompletePatterns = true,
  signal?: AbortSignal,
): Promise<LineRouteSequence[]> {
  const serverSequences = await fetchServerLineTopology(
    lineId,
    preferCompletePatterns,
    signal,
  ).catch(() => []);

  if (serverSequences.length > 0) {
    return serverSequences;
  }

  return [];
}

async function fetchServerLineTopology(
  lineId: string,
  preferCompletePatterns = true,
  signal?: AbortSignal,
): Promise<LineRouteSequence[]> {
  const response = await fetch(
    toServerApiUrl(`/api/lines/${encodeURIComponent(lineId)}/topology`),
    { signal },
  );

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const topology = (await response.json()) as ServerLineTopology;
  return convertServerTopologyToLineRouteSequences(topology, preferCompletePatterns);
}

async function fetchLineScheduleTopologyRoutes(
  lineId: string,
): Promise<RawLineTopologyRoute[]> {
  const serviceDay = getParisServiceDayWindow();
  const searchParams = new URLSearchParams({
    count: "100",
    data_freshness: "base_schedule",
    disable_disruption: "true",
    disable_geojson: "true",
    duration: "108000",
    from_datetime: serviceDay.fromParam,
    items_per_schedule: "1",
  });

  const response = await fetch(
    `${NAVITIA_API_BASE}/lines/${encodeURIComponent(lineId)}/route_schedules?${searchParams}`,
  );

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const payload = (await response.json()) as NavitiaRouteSchedulesResponse;

  return (payload.route_schedules ?? [])
    .map((schedule, index) => {
      const stops = dedupeStopSequence(
        (schedule.table?.rows ?? [])
          .map((row) => row.stop_point)
          .filter((stop): stop is NavitiaStopPoint => Boolean(stop))
          .map(mapStopPointToLineRouteStop)
          .filter((stop): stop is LineRouteStop => Boolean(stop)),
      );
      const first = stops[0]?.label ?? "";
      const last = stops[stops.length - 1]?.label ?? "";
      const label = cleanNavitiaDirection(
        schedule.display_informations?.direction ??
        (first && last ? `${first} ↔ ${last}` : `Parcours ${index + 1}`),
      );

      return {
        id: `schedule:${index}:${createStableId(`${first}-${last}-${label}`)}`,
        label,
        stops,
      };
    })
    .filter((route) => route.stops.length >= 2);
}

async function fetchLineTopologyFromRoutes(
  routes: NavitiaRoute[],
  lineLabel: string,
): Promise<LineRouteSequence[]> {
  const routeStops = await Promise.all(
    routes.map(async (route) => {
      const stops = await fetchOrderedRouteStops(route).catch(() => []);
      const sequence = dedupeStopSequence(
        stops
          .map(mapStopPointToLineRouteStop)
          .filter((stop): stop is LineRouteStop => Boolean(stop)),
      );

      return {
        id: route.id,
        label: cleanNavitiaDirection(
          route.name ?? route.direction?.name ?? lineLabel,
        ),
        stops: sequence,
      };
    }),
  );

  return buildLineTopologySequences(routeStops, lineLabel);
}

function buildLineTopologySequences(
  rawRoutes: RawLineTopologyRoute[],
  lineLabel: string,
): LineRouteSequence[] {
  const routes = dedupeRawTopologyRoutes(
    rawRoutes
      .map((route) => ({
        ...route,
        stops: dedupeStopSequence(route.stops),
      }))
      .filter((route) => route.stops.length >= 2),
  );

  if (routes.length === 0) {
    return [];
  }

  const maxLength = Math.max(...routes.map((route) => route.stops.length));
  const minimumLongRouteLength = Math.max(2, Math.floor(maxLength * 0.7));
  const longRoutes = routes.filter(
    (route) => route.stops.length >= minimumLongRouteLength,
  );
  const trunkStops = findCommonOrderedTrunk(longRoutes);

  if (trunkStops.length >= 2 && trunkStops.length < maxLength) {
    return buildTrunkAndBranchSequences(routes, trunkStops, lineLabel);
  }

  return routes
    .sort((left, right) => right.stops.length - left.stops.length)
    .slice(0, Math.min(routes.length, 12))
    .map((route, index) => ({
      id: route.id || `topology:route:${index}`,
      label: route.label || lineLabel,
      direction: route.label || lineLabel,
      stops: route.stops,
    }));
}

function findCommonOrderedTrunk(routes: RawLineTopologyRoute[]): LineRouteStop[] {
  if (routes.length === 0) {
    return [];
  }

  const [referenceRoute] = [...routes].sort(
    (left, right) => right.stops.length - left.stops.length,
  );
  const commonStopIds = new Set(referenceRoute.stops.map((stop) => stop.id));

  for (const route of routes) {
    const routeStopIds = new Set(route.stops.map((stop) => stop.id));

    for (const stopId of Array.from(commonStopIds)) {
      if (!routeStopIds.has(stopId)) {
        commonStopIds.delete(stopId);
      }
    }
  }

  const seen = new Set<string>();

  return referenceRoute.stops.filter((stop) => {
    if (!commonStopIds.has(stop.id) || seen.has(stop.id)) {
      return false;
    }

    seen.add(stop.id);
    return true;
  });
}

function buildTrunkAndBranchSequences(
  routes: RawLineTopologyRoute[],
  trunkStops: LineRouteStop[],
  lineLabel: string,
): LineRouteSequence[] {
  const trunkStopIds = new Set(trunkStops.map((stop) => stop.id));
  const branchCandidates = new Map<string, LineRouteStop[]>();

  for (const route of routes) {
    let firstTrunkIndex = -1;
    let lastTrunkIndex = -1;

    route.stops.forEach((stop, index) => {
      if (!trunkStopIds.has(stop.id)) {
        return;
      }

      if (firstTrunkIndex === -1) {
        firstTrunkIndex = index;
      }

      lastTrunkIndex = index;
    });

    if (firstTrunkIndex === -1 || lastTrunkIndex === -1) {
      continue;
    }

    const startBranch = route.stops.slice(0, firstTrunkIndex);
    const endBranch = route.stops.slice(lastTrunkIndex + 1);
    const firstTrunkStop = route.stops[firstTrunkIndex];
    const lastTrunkStop = route.stops[lastTrunkIndex];

    if (startBranch.length > 0) {
      upsertBranchCandidate(
        branchCandidates,
        [firstTrunkStop, ...startBranch.reverse()],
      );
    }

    if (endBranch.length > 0) {
      upsertBranchCandidate(
        branchCandidates,
        [lastTrunkStop, ...endBranch],
      );
    }
  }

  const sequences: LineRouteSequence[] = [
    {
      id: `topology:${createStableId(lineLabel)}:trunk`,
      label: `${lineLabel} · tronc commun`,
      direction: "Tronc commun",
      stops: trunkStops,
    },
  ];

  Array.from(branchCandidates.values())
    .sort(compareBranchSequences)
    .forEach((stops, index) => {
      const anchor = stops[0];
      const terminal = stops[stops.length - 1];

      sequences.push({
        id: `topology:${createStableId(lineLabel)}:branch:${index}:${createStableId(terminal.label)}`,
        label: `${anchor.label} ↔ ${terminal.label}`,
        direction: terminal.label,
        stops,
      });
    });

  return sequences;
}

function upsertBranchCandidate(
  branches: Map<string, LineRouteStop[]>,
  stops: LineRouteStop[],
): void {
  const cleanStops = dedupeStopSequence(stops).filter(Boolean);

  if (cleanStops.length < 2) {
    return;
  }

  const anchor = cleanStops[0];
  const terminal = cleanStops[cleanStops.length - 1];
  const key = `${anchor.id}__${terminal.id}`;
  const existing = branches.get(key);

  if (!existing || cleanStops.length > existing.length) {
    branches.set(key, cleanStops);
  }
}

function compareBranchSequences(
  left: LineRouteStop[],
  right: LineRouteStop[],
): number {
  const leftAnchor = left[0]?.label ?? "";
  const rightAnchor = right[0]?.label ?? "";
  const anchorCompare = leftAnchor.localeCompare(rightAnchor, "fr", {
    numeric: true,
    sensitivity: "base",
  });

  if (anchorCompare !== 0) {
    return anchorCompare;
  }

  return (left[left.length - 1]?.label ?? "").localeCompare(
    right[right.length - 1]?.label ?? "",
    "fr",
    {
      numeric: true,
      sensitivity: "base",
    },
  );
}

function dedupeRawTopologyRoutes(
  routes: RawLineTopologyRoute[],
): RawLineTopologyRoute[] {
  const bestByCanonicalKey = new Map<string, RawLineTopologyRoute>();

  for (const route of routes) {
    const uniqueRatio = new Set(route.stops.map((stop) => stop.id)).size / route.stops.length;

    if (uniqueRatio < 0.8) {
      continue;
    }

    const key = createCanonicalSequenceKey(route.stops.map((stop) => stop.id));
    const existing = bestByCanonicalKey.get(key);

    if (!existing || route.stops.length > existing.stops.length) {
      bestByCanonicalKey.set(key, route);
    }
  }

  return Array.from(bestByCanonicalKey.values());
}

async function fetchLinesForCommercialModes(
  network: TransitFamilyOption,
  options: NavitiaRequestOptions = {},
): Promise<NavitiaLine[]> {
  const commercialModeIds = Array.from(
    new Set([network.id, ...(network.commercialModeIds ?? [])]),
  );

  const lineBatches = await Promise.all(
    commercialModeIds.map((commercialModeId) => {
      const searchParams = new URLSearchParams({
        count: "100",
        disable_disruption: "true",
        disable_geojson: "true",
      });

      return fetchPaginatedCollection<NavitiaLinesResponse, NavitiaLine>(
        `${navitiaApiBase(options)}/commercial_modes/${encodeURIComponent(commercialModeId)}/lines`,
        searchParams,
        "lines",
        MAX_LINE_RESULTS,
        options,
      );
    }),
  );

  return lineBatches.flat();
}

async function searchLinesWithPtObjects(
  network: TransitFamilyOption,
  query: string,
  options: NavitiaRequestOptions = {},
): Promise<NavitiaLine[]> {
  const searchParams = new URLSearchParams({
    count: "100",
    disable_disruption: "true",
    disable_geojson: "true",
    q: query,
  });

  searchParams.append("type[]", "line");

  const response = await navitiaFetchWithRetry(
    `${navitiaApiBase(options)}/pt_objects?${searchParams}`,
    options,
  );

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const payload = (await response.json()) as NavitiaPtObjectsResponse;
  const lines = (payload.pt_objects ?? [])
    .filter((object) => object.embedded_type === "line")
    .map((object) => object.line)
    .filter((line): line is NavitiaLine => Boolean(line));

  if (lines.length > 0) {
    return lines;
  }

  return fetchLinesForCommercialModes(network, options);
}

async function fetchLineRoutes(line: LineSearchOption): Promise<NavitiaRoute[]> {
  return fetchLineRoutesById(line.navitiaId);
}

async function fetchLineRoutesById(lineId: string, options: NavitiaRequestOptions = {}): Promise<NavitiaRoute[]> {
  const searchParams = new URLSearchParams({
    count: "100",
    disable_disruption: "true",
    disable_geojson: "true",
  });

  return fetchPaginatedCollection<NavitiaRoutesResponse, NavitiaRoute>(
    `${NAVITIA_API_BASE}/lines/${encodeURIComponent(lineId)}/routes`,
    searchParams,
    "routes",
    MAX_MAP_ROUTES,
    options,
  );
}

async function fetchOrderedRouteStops(
  route: NavitiaRoute,
): Promise<NavitiaStopPoint[]> {
  const scheduledStops = await fetchRouteScheduleStops(route).catch(() => []);

  if (scheduledStops.length > 1) {
    return scheduledStops;
  }

  return fetchRouteStopPoints(route).catch(() => scheduledStops);
}

async function fetchRouteScheduleStops(
  route: NavitiaRoute,
): Promise<NavitiaStopPoint[]> {
  const serviceDay = getParisServiceDayWindow();
  const searchParams = new URLSearchParams({
    count: "1",
    data_freshness: "base_schedule",
    disable_disruption: "true",
    disable_geojson: "true",
    duration: "108000",
    from_datetime: serviceDay.fromParam,
    items_per_schedule: "1",
  });
  const response = await fetch(
    `${NAVITIA_API_BASE}/routes/${encodeURIComponent(route.id)}/route_schedules?${searchParams}`,
  );

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const payload = (await response.json()) as NavitiaRouteSchedulesResponse;

  return (payload.route_schedules ?? [])
    .flatMap((schedule) => schedule.table?.rows ?? [])
    .map((row) => row.stop_point)
    .filter((stop): stop is NavitiaStopPoint => Boolean(stop));
}

async function fetchRouteSchedulesForDeparture(
  route: NavitiaRoute,
  departure: Departure,
  signal?: AbortSignal,
): Promise<NavitiaRouteSchedule[]> {
  const targetTime = getDepartureTimestamp(departure);
  const fromDate = new Date(
    Number.isFinite(targetTime) && targetTime !== Number.MAX_SAFE_INTEGER
      ? Math.floor((targetTime - 45 * 60_000) / 3_600_000) * 3_600_000
      : Date.now(),
  );
  const searchParams = new URLSearchParams({
    count: "1",
    data_freshness: "realtime",
    disable_geojson: "true",
    duration: "10800",
    from_datetime: formatParisNavitiaDateTime(fromDate),
    items_per_schedule: "40",
  });
  const url = `${NAVITIA_API_BASE}/routes/${encodeURIComponent(route.id)}/route_schedules?${searchParams}`;
  const schedules = await cacheCallingPatternRequest(url, async () => {
    const response = await navitiaFetchWithRetry(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = (await response.json()) as NavitiaRouteSchedulesResponse;
    return payload.route_schedules ?? [];
  });
  signal?.throwIfAborted();
  return schedules;
}

function mapRouteScheduleToCallingPattern(
  schedule: NavitiaRouteSchedule,
  departure: Departure,
): DepartureCallingPattern | null {
  const rows = (schedule.table?.rows ?? []).filter(
    (row) => Boolean(row.stop_point),
  );

  if (rows.length === 0) {
    return null;
  }

  const match = findMatchingScheduleDateTime(rows, departure);

  if (!match) {
    return null;
  }
  if (!findMatchingRowDateTime(rows[match.rowIndex], match)?.date_time) {
    return null;
  }

  // Resolve the end of this course by its calls, independent of mission naming
  // and of other branches present in the route table.
  const terminalRowIndex = rows.map((row, index) => {
    const value = findMatchingRowDateTime(row, match)?.date_time;
    return { index, time: value ? Date.parse(parseNavitiaDateTime(value) ?? "") : NaN };
  }).filter((row) => Number.isFinite(row.time))
    .sort((left, right) => right.time - left.time || right.index - left.index)[0]?.index;
  if (terminalRowIndex === undefined) return null;
  const onRemainingPath = (index: number) => index >= Math.min(match.rowIndex, terminalRowIndex) &&
    index <= Math.max(match.rowIndex, terminalRowIndex);
  const calls = rows
    .map((row, rowIndex) => {
      if (!row.stop_point) {
        return null;
      }

      const dateTime = findMatchingRowDateTime(row, match);
      const isCurrentRow = rowIndex === match.rowIndex;
      const served =
        (Boolean(dateTime?.date_time) || isCurrentRow) &&
        onRemainingPath(rowIndex);

      return mapStopPointToDepartureCall(
        row.stop_point,
        isCurrentRow ||
        (served && stopMatchesDepartureStation(row.stop_point, departure)),
        isCurrentRow
          ? getDepartureTimeValue(departure)
          : served && dateTime?.date_time
            ? parseNavitiaDateTime(dateTime.date_time)
          : undefined,
        served,
      );
    })
    .filter((call): call is DepartureCall => call !== null);

  if (calls.every((call) => !call.served)) {
    return null;
  }

  const scopedCalls = calls.filter((_call, index) => onRemainingPath(index));
  const servedCalls = scopedCalls.filter((call) => call.served);

  return {
    departureId: departure.id,
    destination: departure.destination,
    serviceType: classifyRemainingStops(servedCalls.length, scopedCalls.length),
    calls: terminalRowIndex < match.rowIndex ? calls.reverse() : calls,
  };
}

function findMatchingScheduleDateTime(
  rows: NavitiaRouteScheduleRow[],
  departure: Departure,
): {
  dateTimeIndex: number;
  journeyId?: string;
  rowIndex: number;
} | null {
  const targetTimestamp = departure.aimedDepartureTime
    ? Date.parse(departure.aimedDepartureTime)
    : getDepartureTimestamp(departure);
  const currentRows = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row.stop_point && stopMatchesDepartureStation(row.stop_point, departure));
  const candidates = currentRows;
  const journeyKey = getDepartureJourneyKey(departure);

  if (journeyKey) {
    const journeyMatch = findJourneyKeyMatch(candidates, journeyKey);

    if (journeyMatch) {
      return journeyMatch;
    }
    // A nearby time may belong to a different mission with the same destination.
    return null;
  }

  let bestMatch:
    | {
      dateTimeIndex: number;
      journeyId?: string;
      rowIndex: number;
      delta: number;
    }
    | undefined;

  for (const { row, index } of candidates) {
    asArray(row.date_times).forEach((dateTime, dateTimeIndex) => {
      const parsedTime = dateTime.date_time
        ? parseNavitiaDateTime(dateTime.date_time)
        : undefined;

      if (!parsedTime) {
        return;
      }

      const delta = Math.abs(new Date(parsedTime).getTime() - targetTimestamp);

      if (!bestMatch || delta < bestMatch.delta) {
        bestMatch = {
          dateTimeIndex,
          journeyId: getDateTimeVehicleJourneyId(dateTime),
          rowIndex: index,
          delta,
        };
      }
    });
  }

  if (!bestMatch || bestMatch.delta > 60_000 || currentRows.length === 0) {
    return null;
  }

  return {
    dateTimeIndex: bestMatch.dateTimeIndex,
    journeyId: bestMatch.journeyId,
    rowIndex: bestMatch.rowIndex,
  };
}

function findMatchingRowDateTime(
  row: NavitiaRouteScheduleRow,
  match: {
    dateTimeIndex: number;
    journeyId?: string;
  },
): NavitiaDateTime | undefined {
  const dateTimes = asArray(row.date_times);

  if (match.journeyId) {
    const freshness = (dateTime: NavitiaDateTime) => dateTime.data_freshness === "realtime"
      ? 2 : dateTime.data_freshness === "adapted_schedule" ? 1 : 0;
    // Keep an empty realtime entry: it can remove a theoretical stop.
    return dateTimes.filter((dateTime) => getDateTimeVehicleJourneyId(dateTime) === match.journeyId)
      .sort((left, right) => freshness(right) - freshness(left))[0];
  }

  return dateTimes[match.dateTimeIndex];
}

function findJourneyKeyMatch(
  candidates: Array<{ row: NavitiaRouteScheduleRow; index: number }>,
  journeyKey: string,
): {
  dateTimeIndex: number;
  journeyId?: string;
  rowIndex: number;
} | null {
  for (const { row, index } of candidates) {
    const dateTimes = asArray(row.date_times);
    const dateTimeIndex = dateTimes.findIndex((dateTime) =>
      dateTimeMatchesJourneyKey(dateTime, journeyKey),
    );

    if (dateTimeIndex >= 0) {
      return {
        dateTimeIndex,
        journeyId: getDateTimeVehicleJourneyId(dateTimes[dateTimeIndex]),
        rowIndex: index,
      };
    }
  }

  return null;
}

function dateTimeMatchesJourneyKey(
  dateTime: NavitiaDateTime,
  journeyKey: string,
): boolean {
  const vehicleJourneyId = getDateTimeVehicleJourneyId(dateTime);

  return Boolean(vehicleJourneyId && (
    vehicleJourneyId === journeyKey || vehicleJourneyId.endsWith(`:${journeyKey}`)
  ));
}

function getDepartureJourneyKey(departure: Departure): string | undefined {
  if (departure.journeyRef?.startsWith("vehicle_journey:")) return departure.journeyRef;
  return departure.journeyRef?.match(
    /VehicleJourney::([^:]+):/u,
  )?.[1];
}

function getDateTimeVehicleJourneyId(dateTime: NavitiaDateTime): string | undefined {
  return dateTime.links?.find((link) =>
    normalizeText(`${link.type ?? ""} ${link.rel ?? ""} ${link.id ?? ""}`).includes(
      "vehicle_journey",
    ),
  )?.id;
}

function findDestinationRowIndex(
  rows: NavitiaRouteScheduleRow[],
  departure: Departure,
  currentRowIndex: number,
): number | undefined {
  const destinationKey = getDestinationBranchKey(departure.destination);
  const candidates = rows
    .map((row, index) => {
      const label = getStopPointDisplayLabel(row.stop_point);
      const stopKey = getDestinationBranchKey(label);
      let score = 0;

      if (destinationKey && stopKey === destinationKey) {
        score += 80;
      }

      if (directionMatchesRule(label, departure.destination)) {
        score += 60;
      }

      return {
        index,
        score,
        distance: Math.abs(index - currentRowIndex),
      };
    })
    .filter((candidate) => candidate.score > 0)
    .sort(
      (left, right) =>
        right.score - left.score || right.distance - left.distance,
    );

  return candidates[0]?.index;
}

function rowMatchesDeparturePath(
  row: NavitiaRouteScheduleRow,
  rowIndex: number,
  currentRowIndex: number,
  terminalRowIndex: number | undefined,
  departure: Departure,
): boolean {
  const destinationKey = getDestinationBranchKey(departure.destination);
  const stopKey = getDestinationBranchKey(getStopPointDisplayLabel(row.stop_point));

  if (terminalRowIndex !== undefined) {
    const minIndex = Math.min(currentRowIndex, terminalRowIndex);
    const maxIndex = Math.max(currentRowIndex, terminalRowIndex);

    if (rowIndex < minIndex || rowIndex > maxIndex) {
      return false;
    }
  }

  return !(
    destinationKey &&
    stopKey &&
    !branchKeysAreCompatible(destinationKey, stopKey) &&
    rowIndex !== currentRowIndex &&
    rowIndex !== terminalRowIndex
  );
}

function branchKeysAreCompatible(destinationKey: string, stopKey: string): boolean {
  return (
    destinationKey === stopKey ||
    (destinationKey === "saint-remy" && stopKey === "massy-palaiseau")
  );
}

function getStopPointDisplayLabel(stopPoint?: NavitiaStopPoint): string {
  return cleanStationLabel(stopPoint?.label ?? stopPoint?.name ?? stopPoint?.id ?? "");
}

function mapStopPointToDepartureCall(
  stopPoint: NavitiaStopPoint,
  current: boolean,
  time?: string,
  served = true,
): DepartureCall {
  const label = getStopPointDisplayLabel(stopPoint);

  return {
    id: stopPoint.id,
    label,
    city: getStopPointCity(stopPoint, label),
    time,
    current,
    served,
    stopAreaRef: stopPoint.stop_area?.id ?? (stopPoint.id.startsWith("stop_area:") ? stopPoint.id : undefined),
  };
}

function mapFallbackRouteStopsToCalls(
  stops: NavitiaStopPoint[],
  departure: Departure,
): DepartureCall[] {
  const rows = stops.map((stop) => ({ stop_point: stop }));
  const currentRowIndex = Math.max(
    0,
    stops.findIndex((stop) => stopMatchesDepartureStation(stop, departure)),
  );
  const foundCurrent = stops.some((stop) =>
    stopMatchesDepartureStation(stop, departure),
  );
  const terminalRowIndex = findDestinationRowIndex(
    rows,
    departure,
    currentRowIndex,
  );

  return stops.map((stop, index) =>
    mapStopPointToDepartureCall(
      stop,
      foundCurrent && index === currentRowIndex,
      undefined,
      foundCurrent || terminalRowIndex !== undefined
        ? rowMatchesDeparturePath(
          rows[index],
          index,
          currentRowIndex,
          terminalRowIndex,
          departure,
        )
        : true,
    ),
  );
}

async function fetchRouteStopPoints(
  route: NavitiaRoute,
): Promise<NavitiaStopPoint[]> {
  const searchParams = new URLSearchParams({
    count: "100",
    disable_disruption: "true",
    disable_geojson: "true",
  });

  return fetchPaginatedCollection<NavitiaStopPointsResponse, NavitiaStopPoint>(
    `${NAVITIA_API_BASE}/routes/${encodeURIComponent(route.id)}/stop_points`,
    searchParams,
    "stop_points",
    MAX_ROUTE_STOPS,
  );
}

async function fetchPaginatedCollection<TPayload, TItem>(
  endpoint: string,
  baseSearchParams: URLSearchParams,
  collectionKey: keyof TPayload,
  maxResults: number,
  options: NavitiaRequestOptions = {},
): Promise<TItem[]> {
  const items: TItem[] = [];
  let page = 0;
  let totalResult: number | undefined;

  while (items.length < maxResults) {
    const searchParams = new URLSearchParams(baseSearchParams);
    searchParams.set("start_page", String(page));

    const response = await navitiaFetchWithRetry(`${endpoint}?${searchParams}`, options);

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const payload = (await response.json()) as TPayload & {
      pagination?: NavitiaPagination;
    };
    const pageItems = ((payload[collectionKey] as TItem[] | undefined) ?? []);
    const pagination = payload.pagination;

    items.push(...pageItems);
    totalResult = pagination?.total_result ?? totalResult;

    const loadedCount =
      (pagination?.start_page ?? page) * (pagination?.items_per_page ?? pageItems.length) +
      (pagination?.items_on_page ?? pageItems.length);

    if (
      pageItems.length === 0 ||
      (typeof totalResult === "number" && loadedCount >= totalResult)
    ) {
      break;
    }

    page += 1;
  }

  return items.slice(0, maxResults);
}

export async function fetchDirectionGroupsForStation(
  line: LineSearchOption,
  station: StationSearchOption,
  options: NavitiaRequestOptions = {},
): Promise<DirectionGroupConfig[]> {
  if (!station.scheduleStopAreaRef) {
    return [createFallbackDirectionGroup(station.label)];
  }

  const serviceDay = getParisServiceDayWindow();
  const searchParams = new URLSearchParams({
    data_freshness: "base_schedule",
    from_datetime: serviceDay.fromParam,
    duration: "108000",
    // The API defaults to 10 schedule rows. They are not ordered by
    // direction, so a busy direction can otherwise hide the opposite one.
    count: "100",
    items_per_schedule: "8",
  });

  const schedules = await fetchPaginatedCollection<
    NavitiaStopScheduleResponse,
    NavitiaStopSchedule
  >(
    `${navitiaApiBase(options)}/lines/${encodeURIComponent(line.navitiaId)}/stop_areas/${encodeURIComponent(station.scheduleStopAreaRef)}/stop_schedules`,
    searchParams,
    "stop_schedules",
    MAX_DIRECTION_SCHEDULES,
    options,
  );
  const groups = new Map<string, DirectionGroupConfig>();

  for (const schedule of schedules) {
    const destination = cleanNavitiaDirection(
      schedule.display_informations?.direction ??
      schedule.display_informations?.headsign ??
      "",
    );
    if (!destination) {
      continue;
    }

    const id = createStableId(destination);
    const existing = groups.get(id);
    const navitiaStopPointRefs = Array.from(
      new Set([
        ...(existing?.match.navitiaStopPointRefs ?? []),
        ...(schedule.stop_point?.id ? [schedule.stop_point.id] : []),
      ]),
    );

    groups.set(id, {
      id,
      label: existing?.label ?? destination,
      match: {
        destinationIncludes: Array.from(
          new Set([
            ...(existing?.match.destinationIncludes ?? []),
            destination,
          ]),
        ),
        navitiaStopPointRefs:
          navitiaStopPointRefs.length > 0 ? navitiaStopPointRefs : undefined,
      },
    });
  }

  return groups.size > 0 ? Array.from(groups.values()) : [createFallbackDirectionGroup(station.label)];
}

export async function fetchLineFrequencyProfile(
  lineId: string,
  station: StationSearchOption,
): Promise<LineFrequencyProfile> {
  const serviceDay = getNextParisWeekdayServiceDayWindow();
  const serviceDate = serviceDay.fromParam.slice(0, 8);
  const stopAreaRef =
    station.scheduleStopAreaRef ??
    (isResolvableNavitiaStopAreaRef(station.id) ? station.id : undefined);

  if (!stopAreaRef) {
    return {
      lineId,
      stationId: station.id,
      serviceDate,
    };
  }

  const cacheKey = `${lineId}:${stopAreaRef}:${serviceDate}`;
  const cached = lineFrequencyProfileCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  const request = loadLineFrequencySchedules(
    lineId,
    station,
    stopAreaRef,
    serviceDay,
  )
    .then((schedules) =>
      createLineFrequencyProfile(
        lineId,
        station.id,
        serviceDate,
        schedules,
        serviceDay,
      ),
    )
    .catch((error) => {
      lineFrequencyProfileCache.delete(cacheKey);
      throw error;
    });

  lineFrequencyProfileCache.set(cacheKey, request);

  return request;
}

async function loadLineFrequencySchedules(
  lineId: string,
  station: StationSearchOption,
  stopAreaRef: string,
  serviceDay: NavitiaServiceDayWindow,
): Promise<NavitiaStopSchedule[]> {
  const directSchedules = await fetchFrequencySchedulesForStopArea(
    lineId,
    stopAreaRef,
    serviceDay,
  );

  if (hasTheoreticalScheduleTimes(directSchedules)) {
    return directSchedules;
  }

  const relatedStopAreaRefs = await resolveTransferStopAreaRefs(
    station,
    stopAreaRef,
    {},
  );
  const normalizedLineId = normalizeTransferLineId(lineId);

  for (const relatedStopAreaRef of relatedStopAreaRefs) {
    if (relatedStopAreaRef === stopAreaRef) {
      continue;
    }

    const lines = await fetchLinesForStopArea(relatedStopAreaRef).catch(
      (): NavitiaLine[] => [],
    );

    if (
      !lines.some(
        (line) => normalizeTransferLineId(line.id) === normalizedLineId,
      )
    ) {
      continue;
    }

    const relatedSchedules = await fetchFrequencySchedulesForStopArea(
      lineId,
      relatedStopAreaRef,
      serviceDay,
    );

    if (hasTheoreticalScheduleTimes(relatedSchedules)) {
      return relatedSchedules;
    }
  }

  return directSchedules;
}

async function fetchFrequencySchedulesForStopArea(
  lineId: string,
  stopAreaRef: string,
  serviceDay: NavitiaServiceDayWindow,
): Promise<NavitiaStopSchedule[]> {
  const searchParams = new URLSearchParams({
    data_freshness: "base_schedule",
    disable_disruption: "true",
    from_datetime: serviceDay.fromParam,
    duration: String(FREQUENCY_SCHEDULE_DURATION_SECONDS),
    items_per_schedule: String(FREQUENCY_ITEMS_PER_SCHEDULE),
  });
  const response = await fetch(
    `${NAVITIA_API_BASE}/lines/${encodeURIComponent(lineId)}/stop_areas/${encodeURIComponent(stopAreaRef)}/stop_schedules?${searchParams}`,
  );

  if (response.status === 404) {
    return [];
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const payload = (await response.json()) as NavitiaStopScheduleResponse;

  return payload.stop_schedules ?? [];
}

function hasTheoreticalScheduleTimes(
  schedules: NavitiaStopSchedule[],
): boolean {
  return schedules.some((schedule) =>
    asArray(schedule.date_times).some((value) =>
      Boolean(getTheoreticalNavitiaRawTime(value)),
    ),
  );
}

export function clearLineFrequencyProfileCache(): void {
  lineFrequencyProfileCache.clear();
}

// Departure sources must not wait behind exploratory neighborhood requests.
// Each deadline covers headers and body consumption, even in unlimited mode.
const runBoardSource = createNetworkScheduler(Infinity, 12_000);

export interface BoardDeparturesRequestOptions extends NavitiaRequestOptions {
  onUpdate?: (result: BoardDeparturesResult) => void;
}

export async function fetchBoardDepartures(
  board: TransitBoardConfig,
  options: BoardDeparturesRequestOptions = {},
): Promise<BoardDeparturesResult> {
  const batches: Departure[][] = [];
  let scheduleInfo: BoardScheduleInfo = { lastDepartures: [], scheduledDepartures: [] };
  let successfulSources = 0;
  let firstFailure: unknown;

  const result = (): BoardDeparturesResult => {
    const uniqueDepartures = new Map<string, Departure>();
    batches.flat().filter(isUpcomingDeparture).sort(compareDepartures).forEach((departure) => {
      uniqueDepartures.set(departure.id, departure);
    });
    return buildBoardDeparturesResult(
      board,
      Array.from(uniqueDepartures.values()).sort(compareDepartures),
      scheduleInfo.lastDepartures,
      scheduleInfo.scheduledDepartures,
    );
  };
  const publish = () => {
    const current = result();
    if (current.departures.length > 0 && !options.signal?.aborted) options.onUpdate?.(current);
  };
  const failed = (cause: unknown) => {
    if (isAbortError(cause) || options.signal?.aborted) throw cause;
    firstFailure ??= cause;
  };

  await Promise.all([
    ...getEffectiveMonitoringPoints(board).map((point) =>
      runBoardSource((signal) => fetchMonitoringPoint(board, point, { ...options, signal }), options.signal)
        .then((departures) => { batches.push(departures); successfulSources++; publish(); })
        .catch(failed),
    ),
    ...(board.schedule ? [
      runBoardSource((signal) => fetchBoardScheduleInfo(board, { ...options, signal }), options.signal)
        .then((schedule) => { scheduleInfo = schedule; successfulSources++; publish(); })
        .catch(failed),
    ] : []),
  ]);

  options.signal?.throwIfAborted();
  // An unavailable upstream is not evidence of an empty timetable.
  if (successfulSources === 0 && firstFailure !== undefined) throw firstFailure;
  return result();
}

function isAbortError(cause: unknown): boolean {
  return cause instanceof DOMException
    ? cause.name === "AbortError"
    : cause instanceof Error && cause.name === "AbortError";
}

function getEffectiveMonitoringPoints(
  board: TransitBoardConfig,
): MonitoringPointConfig[] {
  const monitoringPoints = new Map<string, MonitoringPointConfig>();

  board.directionGroups.forEach((group) => {
    const directMonitoringRefs = group.match.monitoringRefs ?? [];
    directMonitoringRefs.forEach((monitoringRef) => {
      if (monitoringRef && !monitoringPoints.has(monitoringRef)) {
        monitoringPoints.set(monitoringRef, {
          ref: monitoringRef,
          label: group.label,
        });
      }
    });

    if (directMonitoringRefs.length > 0) return;

    group.match.navitiaStopPointRefs?.forEach((stopPointRef) => {
      const monitoringRef = navitiaStopPointToMonitoringRef(stopPointRef);

      if (monitoringRef && !monitoringPoints.has(monitoringRef)) {
        monitoringPoints.set(monitoringRef, {
          ref: monitoringRef,
          label: group.label,
        });
      }
    });
  });

  return monitoringPoints.size > 0
    ? Array.from(monitoringPoints.values())
    : board.monitoringPoints;
}

async function fetchMonitoringPoint(
  board: TransitBoardConfig,
  point: MonitoringPointConfig,
  options: NavitiaRequestOptions,
): Promise<Departure[]> {
  const visits = await fetchSiriVisits(board.line.ref, point.ref, options);
  return visits
    .map((visit) => mapVisitToDeparture(visit, point))
    .filter((departure): departure is Departure => departure !== null);
}

const NAVITIA_NEARBY_MODE_IDS: Readonly<Record<GlobalMapMode, readonly string[]>> = {
  BUS: ["physical_mode:Bus"],
  METRO: ["physical_mode:Metro"],
  RER: ["physical_mode:RapidTransit"],
  TRAIN: ["physical_mode:Train"],
  TRANSILIEN: ["physical_mode:LocalTrain"],
  TRAM: ["physical_mode:Tramway"],
  CABLE: ["physical_mode:SuspendedCableCar"],
  NOCTILIEN: ["commercial_mode:Noctilien"],
  BIKE: ["physical_mode:Bike"],
};

const NAVITIA_NEARBY_MODE_SCOPE = [
  "BUS", "METRO", "RER", "TRAIN", "TRANSILIEN", "TRAM", "CABLE", "NOCTILIEN",
] as const satisfies readonly GlobalMapMode[];

const NAVITIA_NEARBY_TRANSIT_FILTER_IDS = [...new Set(
  NAVITIA_NEARBY_MODE_SCOPE.flatMap((mode) => NAVITIA_NEARBY_MODE_IDS[mode]),
)];

/**
 * Translate the UI's normalized mode set to Navitia's mode constraints.
 * Undefined means the default journey search is preserved; an empty array is
 * intentional and is handled as a walking-only request by the caller.
 */
export function navitiaAllowedModeIds(
  allowedModes?: readonly GlobalMapMode[],
): string[] | undefined {
  if (!allowedModes) return undefined;
  const selected = new Set(allowedModes);
  if (NAVITIA_NEARBY_MODE_SCOPE.every((mode) => selected.has(mode))) return undefined;
  return [...new Set(allowedModes.flatMap((mode) => NAVITIA_NEARBY_MODE_IDS[mode] ?? []))];
}

async function fetchSiriVisits(lineRef: string, monitoringRef: string, options: NavitiaRequestOptions): Promise<SiriVisit[]> {
  const searchParams = new URLSearchParams({ MonitoringRef: monitoringRef, LineRef: lineRef });

  const response = await navitiaFetchWithRetry(
    `${siriApiBase(options)}/stop-monitoring?${searchParams}`,
    options,
  );

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const payload = (await response.json()) as SiriStopMonitoringResponse;
  const deliveries = asArray(
    payload.Siri?.ServiceDelivery?.StopMonitoringDelivery,
  );
  const visits = deliveries.flatMap((delivery) =>
    asArray(delivery.MonitoredStopVisit),
  );

  return visits;
}

/** Raw predictions: unlike boards, keep cancellations and missing expected times. */
export async function fetchTravelStopMonitoring(lineRef: string, monitoringRef: string, signal?: AbortSignal): Promise<TurboObservation[]> {
  const visits = await fetchSiriVisits(lineRef, monitoringRef, { signal });
  const time = (value?: string) => value && Number.isFinite(Date.parse(value)) ? Date.parse(value) : undefined;
  return visits.flatMap((visit): TurboObservation[] => {
    const journey = visit.MonitoredVehicleJourney;
    const call = journey?.MonitoredCall;
    if (!journey || !call) return [];
    return [{
      lineId: siriValue(journey.LineRef) ?? lineRef,
      stopId: siriValue(visit.MonitoringRef) ?? monitoringRef,
      journeyId: journey.FramedVehicleJourneyRef?.DatedVehicleJourneyRef,
      mission: firstValue(journey.JourneyNote) ?? firstValue(journey.VehicleJourneyName) ?? firstValue(journey.TrainNumbers?.TrainNumberRef),
      aimedDeparture: time(call.AimedDepartureTime), aimedArrival: time(call.AimedArrivalTime),
      departure: time(call.ExpectedDepartureTime), arrival: time(call.ExpectedArrivalTime),
      observedAt: time(visit.RecordedAtTime),
      cancelled: /cancelled|canceled|deleted/iu.test(`${call.DepartureStatus ?? ""} ${call.ArrivalStatus ?? ""}`),
    }];
  });
}

function mapVisitToDeparture(
  visit: SiriVisit,
  point: MonitoringPointConfig,
): Departure | null {
  const journey = visit.MonitoredVehicleJourney;
  const call = journey?.MonitoredCall;

  if (!journey || !call) {
    return null;
  }

  const expectedDepartureTime =
    call.ExpectedDepartureTime ?? call.ExpectedArrivalTime ?? call.AimedDepartureTime;
  const destination =
    firstValue(journey.DestinationName) ??
    firstValue(call.DestinationDisplay) ??
    "Destination inconnue";
  const stopName = firstValue(call.StopPointName) ?? "";
  const journeyName =
    firstValue(journey.VehicleJourneyName) ??
    firstValue(asArray(journey.TrainNumbers?.TrainNumberRef)) ??
    firstValue(journey.JourneyNote);
  const platform = cleanPlatformName(
    siriValue(call.DeparturePlatformName) ??
      siriValue(call.ArrivalPlatformName),
  );
  const lineRef = siriValue(journey.LineRef) ?? "";
  const monitoringRef = siriValue(visit.MonitoringRef) ?? point.ref;
  const id = [
    visit.ItemIdentifier,
    lineRef,
    destination,
    expectedDepartureTime,
    platform,
  ]
    .filter(Boolean)
    .join("|");

  return {
    id,
    lineRef,
    monitoringRef,
    stopName,
    destination,
    direction: firstValue(journey.DirectionName),
    platform,
    monitoringLabel: point.label,
    expectedDepartureTime,
    expectedArrivalTime: call.ExpectedArrivalTime,
    aimedDepartureTime: call.AimedDepartureTime,
    status: call.DepartureStatus,
    vehicleAtStop: Boolean(call.VehicleAtStop),
    journeyName,
    journeyRef: journey.FramedVehicleJourneyRef?.DatedVehicleJourneyRef,
    callOrder: call.Order,
    navitiaStopPointRef: monitoringRefToNavitiaStopPointRef(monitoringRef),
  };
}

function cleanPlatformName(value?: string): string | undefined {
  const trimmedValue = value?.trim();

  if (!trimmedValue) {
    return undefined;
  }

  const normalizedValue = normalizeText(trimmedValue);

  if (
    normalizedValue === "unknown" ||
    normalizedValue === "inconnu" ||
    normalizedValue === "unknown platform"
  ) {
    return undefined;
  }

  return trimmedValue.replace(/^quai\s+/iu, "");
}

async function fetchBoardScheduleInfo(
  board: TransitBoardConfig,
  options: NavitiaRequestOptions,
): Promise<BoardScheduleInfo> {
  if (!board.schedule) {
    return {
      lastDepartures: [],
      scheduledDepartures: [],
    };
  }

  const serviceDay = getParisServiceDayWindow();
  const lineRef = encodeURIComponent(board.schedule.lineRef);
  const stopAreaRef = encodeURIComponent(board.schedule.stopAreaRef);
  const searchParams = new URLSearchParams({
    data_freshness: "base_schedule",
    from_datetime: formatParisNavitiaDateTime(new Date()),
    duration: "108000",
    items_per_schedule: "12",
  });

  const response = await navitiaFetchWithRetry(
    `${navitiaApiBase(options)}/lines/${lineRef}/stop_areas/${stopAreaRef}/stop_schedules?${searchParams}`,
    options,
  );

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const payload = (await response.json()) as NavitiaStopScheduleResponse;
  const latestByGroup = new Map<string, LastDeparture>();
  const scheduledDepartures: Departure[] = [];

  for (const schedule of payload.stop_schedules ?? []) {
    const destination =
      schedule.display_informations?.direction ??
      schedule.display_informations?.headsign ??
      "";
    const group = findDirectionGroup(board, {
      destination,
      navitiaStopPointRef: schedule.stop_point?.id,
    });
    const lastTime = findLatestNavitiaTime(schedule, serviceDay);

    if (!group) {
      continue;
    }

    if (lastTime) {
      const currentLast = latestByGroup.get(group.id);

      if (
        !currentLast ||
        new Date(lastTime).getTime() > new Date(currentLast.time).getTime()
      ) {
        latestByGroup.set(group.id, {
          groupId: group.id,
          time: lastTime,
          destination: cleanNavitiaDirection(destination),
        });
      }
    }

    scheduledDepartures.push(
      ...(await mapScheduleToDepartures(board, schedule, group, serviceDay)),
    );
  }

  return {
    lastDepartures: Array.from(latestByGroup.values()),
    scheduledDepartures: scheduledDepartures.sort(compareDepartures),
  };
}

function mapScheduleToDepartures(
  board: TransitBoardConfig,
  schedule: NavitiaStopSchedule,
  group: DirectionGroupConfig,
  serviceDay: NavitiaServiceDayWindow,
): Departure[] {
  const destination = cleanNavitiaDirection(
    schedule.display_informations?.direction ??
    schedule.display_informations?.headsign ??
    group.label,
  );

  return findUpcomingNavitiaTimeEntries(schedule, serviceDay)
    .slice(0, board.maxDeparturesPerDirection ?? 4)
    .map((entry) => ({
      id: `schedule|${board.id}|${group.id}|${entry.time}`,
      lineRef: board.line.ref,
      monitoringRef: schedule.stop_point?.id ?? board.schedule?.stopAreaRef ?? "",
      stopName: board.title,
      destination,
      monitoringLabel: "Horaire IDFM",
      expectedDepartureTime: entry.time,
      aimedDepartureTime: entry.time,
      vehicleAtStop: false,
      navitiaStopPointRef: schedule.stop_point?.id,
    }));
}

function buildBoardDeparturesResult(
  board: TransitBoardConfig,
  departures: Departure[],
  lastDepartures: LastDeparture[],
  scheduledDepartures: Departure[],
): BoardDeparturesResult {
  const perDirectionLimit =
    board.maxDeparturesPerDirection ??
    Math.max(3, Math.ceil(board.maxDepartures / board.directionGroups.length));
  const lastDeparturesByGroup = new Map(
    lastDepartures.map((departure) => [departure.groupId, departure]),
  );
  const visibleDepartures = new Map<string, Departure>();
  const realtimeDeparturesByGroup = new Map<string, Departure[]>();

  board.directionGroups.forEach((group) => {
    realtimeDeparturesByGroup.set(
      group.id,
      departures
        .filter((departure) => findDirectionGroup(board, departure)?.id === group.id)
        .slice(0, perDirectionLimit),
    );
  });

  const directionGroups: DirectionDepartureGroup[] = board.directionGroups.map(
    (group) => {
      const realtimeDepartures = realtimeDeparturesByGroup.get(group.id) ?? [];
      const scheduledGroupDepartures = scheduledDepartures.filter(
        (departure) => findDirectionGroup(board, departure)?.id === group.id,
      );
      const groupDepartures =
        (realtimeDepartures.length > 0
          ? enrichDeparturesWithScheduledStopCounts(
              realtimeDepartures,
              scheduledGroupDepartures,
            )
          : scheduledGroupDepartures.slice(0, perDirectionLimit)
        ).map((departure) => inferDeparturePlatformForGroup(departure, group));

      groupDepartures.forEach((departure) =>
        visibleDepartures.set(departure.id, departure),
      );

      return {
        id: group.id,
        label: group.label,
        subtitle: group.subtitle,
        isTerminal: group.isTerminal,
        departures: groupDepartures,
        lastDeparture: lastDeparturesByGroup.get(group.id),
        serviceEnded: hasServiceEnded(lastDeparturesByGroup.get(group.id)),
      };
    },
  );

  const visibleFlatDepartures = Array.from(visibleDepartures.values()).sort(
    compareDepartures,
  );

  return {
    departures: visibleFlatDepartures,
    directionGroups,
  };
}

function inferDeparturePlatformForGroup(
  departure: Departure,
  group: DirectionGroupConfig,
): Departure {
  const platforms = group.match.platforms ?? [];

  if (departure.platform || platforms.length !== 1 || !platforms[0]) {
    return departure;
  }

  return {
    ...departure,
    platform: platforms[0],
  };
}

function enrichDeparturesWithScheduledStopCounts(
  realtimeDepartures: Departure[],
  scheduledDepartures: Departure[],
): Departure[] {
  return realtimeDepartures.map((departure) => {
    if (typeof departure.remainingStopCount === "number") {
      return departure;
    }

    const scheduledMatch = findScheduledStopCountMatch(
      departure,
      scheduledDepartures,
    );

    return typeof scheduledMatch?.remainingStopCount === "number"
      ? {
          ...departure,
          remainingStopCount: scheduledMatch.remainingStopCount,
        }
      : departure;
  });
}

function findScheduledStopCountMatch(
  departure: Departure,
  scheduledDepartures: Departure[],
): Departure | undefined {
  const departureTime = getDepartureTimestamp(departure);

  return scheduledDepartures
    .filter(
      (candidate) =>
        typeof candidate.remainingStopCount === "number" &&
        directionsAreComparable(candidate.destination, departure.destination),
    )
    .map((candidate) => ({
      departure: candidate,
      delta: Math.abs(getDepartureTimestamp(candidate) - departureTime),
    }))
    .filter(({ delta }) => delta <= 10 * 60 * 1000)
    .sort((left, right) => left.delta - right.delta)[0]?.departure;
}

function directionsAreComparable(
  left: string | undefined,
  right: string | undefined,
): boolean {
  if (!left || !right) {
    return true;
  }

  return directionMatchesRule(left, right) || directionMatchesRule(right, left);
}

function findDirectionGroup(
  board: TransitBoardConfig,
  candidate: Partial<Departure> & { navitiaStopPointRef?: string },
): DirectionGroupConfig | undefined {
  return board.directionGroups.find((group) =>
    matchesDirectionGroup(group, candidate),
  );
}

function matchesDirectionGroup(
  group: DirectionGroupConfig,
  candidate: Partial<Departure> & { navitiaStopPointRef?: string },
): boolean {
  const match = group.match;
  const label = normalizeText(candidate.monitoringLabel);
  const destinationRules = match.destinationIncludes ?? [];
  const comparableLocationChecks = [
    matchMonitoringRef(candidate.monitoringRef, match.monitoringRefs),
    candidate.monitoringLabel && match.monitoringLabels
      ? match.monitoringLabels.some((value) => normalizeText(value) === label)
      : undefined,
    candidate.platform && match.platforms
      ? match.platforms.includes(candidate.platform)
      : undefined,
    candidate.navitiaStopPointRef && match.navitiaStopPointRefs
      ? match.navitiaStopPointRefs.includes(candidate.navitiaStopPointRef)
      : undefined,
  ].filter((value): value is boolean => typeof value === "boolean");
  const matchesDestination =
    destinationRules.length === 0 ||
    destinationRules.some((value) => directionMatchesRule(candidate.destination, value));
  const matchesLocation =
    comparableLocationChecks.length === 0 ||
    comparableLocationChecks.some(Boolean);

  return matchesDestination && matchesLocation;
}

function matchMonitoringRef(
  candidate: string | undefined,
  configured: string[] | undefined,
): boolean | undefined {
  if (!candidate || !configured) return undefined;

  // A StopArea request commonly returns the concrete StopPoint used by the
  // vehicle. Those two reference levels are not directly comparable; in that
  // case the destination rule must decide the direction instead of rejecting
  // an otherwise valid departure.
  const candidateKind = monitoringReferenceKind(candidate);
  const comparable = configured.filter(
    (reference) => monitoringReferenceKind(reference) === candidateKind,
  );

  return comparable.length > 0 ? comparable.includes(candidate) : undefined;
}

function monitoringReferenceKind(reference: string): "area" | "point" | "other" {
  if (/:StopArea:SP:/iu.test(reference)) return "area";
  if (/:StopPoint:Q:/iu.test(reference)) return "point";
  return "other";
}

function directionMatchesRule(
  destination: string | undefined,
  rule: string,
): boolean {
  const normalizedDestination = normalizeText(destination);
  const normalizedRule = normalizeText(rule);

  if (normalizedDestination.includes(normalizedRule)) {
    return true;
  }

  const comparableDestination = normalizeDirectionName(destination);
  const comparableRule = normalizeDirectionName(rule);

  return (
    Boolean(comparableDestination) &&
    Boolean(comparableRule) &&
    (comparableDestination.includes(comparableRule) ||
      comparableRule.includes(comparableDestination))
  );
}

function findLatestNavitiaTime(
  schedule: NavitiaStopSchedule,
  serviceDay: NavitiaServiceDayWindow,
): string | undefined {
  const candidates = [
    ...asArray(schedule.date_times),
    schedule.last_datetime,
  ].flatMap((value) => [value?.date_time, value?.base_date_time]);
  const latestRawTime = candidates
    .filter(
      (value): value is string =>
        typeof value === "string" &&
        value >= serviceDay.fromParam &&
        value < serviceDay.cutoffParam,
    )
    .sort((left, right) => right.localeCompare(left))[0];

  return latestRawTime ? parseNavitiaDateTime(latestRawTime) : undefined;
}

function createLineFrequencyProfile(
  lineId: string,
  stationId: string,
  serviceDate: string,
  schedules: NavitiaStopSchedule[],
  serviceDay: NavitiaServiceDayWindow,
): LineFrequencyProfile {
  const peakIntervals: number[] = [];
  const offPeakIntervals: number[] = [];
  const nightIntervals: number[] = [];
  const rawTimesByDirection = new Map<string, Set<string>>();

  for (const schedule of schedules) {
    const directionKey = createFrequencyDirectionKey(schedule);
    const rawTimes =
      rawTimesByDirection.get(directionKey) ?? new Set<string>();

    asArray(schedule.date_times)
      .map(getTheoreticalNavitiaRawTime)
      .filter(
        (value): value is string =>
          typeof value === "string" &&
          value >= serviceDay.fromParam &&
          value < serviceDay.cutoffParam,
      )
      .forEach((rawTime) => rawTimes.add(rawTime));

    rawTimesByDirection.set(directionKey, rawTimes);
  }

  for (const directionRawTimes of rawTimesByDirection.values()) {
    const rawTimes = Array.from(directionRawTimes).sort();

    rawTimes.slice(0, -1).forEach((rawTime, index) => {
      const nextRawTime = rawTimes[index + 1];
      const intervalMinutes =
        (parseNavitiaRawDateTime(nextRawTime) -
          parseNavitiaRawDateTime(rawTime)) /
        MILLISECONDS_PER_MINUTE;

      if (
        !Number.isFinite(intervalMinutes) ||
        intervalMinutes <= 0 ||
        intervalMinutes > MAX_FREQUENCY_INTERVAL_MINUTES
      ) {
        return;
      }

      const minuteOfDay = getNavitiaMinuteOfDay(rawTime);

      if (isMinuteInWindows(minuteOfDay, PEAK_FREQUENCY_WINDOWS)) {
        peakIntervals.push(intervalMinutes);
      } else if (isMinuteInWindows(minuteOfDay, OFF_PEAK_FREQUENCY_WINDOWS)) {
        offPeakIntervals.push(intervalMinutes);
      } else {
        nightIntervals.push(intervalMinutes);
      }
    });
  }

  return {
    lineId,
    stationId,
    serviceDate,
    peakMinutes: medianMinutes(peakIntervals),
    offPeakMinutes: medianMinutes(offPeakIntervals),
    nightMinutes: medianMinutes(nightIntervals),
  };
}

function createFrequencyDirectionKey(schedule: NavitiaStopSchedule): string {
  const direction = normalizeDirectionName(
    schedule.display_informations?.direction ??
      schedule.display_informations?.headsign,
  );

  return direction || `unknown-direction:${schedule.stop_point?.id ?? "unknown-stop-point"}`;
}

function getTheoreticalNavitiaRawTime(
  value: NavitiaDateTime,
): string | undefined {
  if (value.base_date_time) {
    return value.base_date_time;
  }

  return value.data_freshness === "base_schedule"
    ? value.date_time
    : undefined;
}

function parseNavitiaRawDateTime(value: string): number {
  const match = value.match(
    /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/,
  );

  if (!match) {
    return Number.NaN;
  }

  const [, year, month, day, hour, minute, second] = match;

  return Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
}

function getNavitiaMinuteOfDay(value: string): number {
  const hour = Number(value.slice(9, 11));
  const minute = Number(value.slice(11, 13));

  return timeToMinutes(hour, minute);
}

function timeToMinutes(hour: number, minute = 0): number {
  return hour * MINUTES_PER_HOUR + minute;
}

function isMinuteInWindows(
  minute: number,
  windows: Array<[number, number]>,
): boolean {
  return windows.some(([start, end]) => minute >= start && minute < end);
}

function medianMinutes(values: number[]): number | undefined {
  if (values.length === 0) {
    return undefined;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0
      ? (sorted[middle - 1] + sorted[middle]) / 2
      : sorted[middle];

  return Math.max(1, Math.round(median));
}

function findUpcomingNavitiaTimes(
  schedule: NavitiaStopSchedule,
  serviceDay: NavitiaServiceDayWindow,
): string[] {
  return findUpcomingNavitiaTimeEntries(schedule, serviceDay).map(
    (entry) => entry.time,
  );
}

function findUpcomingNavitiaTimeEntries(
  schedule: NavitiaStopSchedule,
  serviceDay: NavitiaServiceDayWindow,
): UpcomingNavitiaTime[] {
  const nowRaw = formatParisNavitiaDateTime(new Date());
  const seen = new Set<string>();
  const entries: UpcomingNavitiaTime[] = [];

  asArray(schedule.date_times).forEach((value) => {
    [value.date_time, value.base_date_time].forEach((rawTime) => {
      if (
        typeof rawTime !== "string" ||
        rawTime < nowRaw ||
        rawTime < serviceDay.fromParam ||
        rawTime >= serviceDay.cutoffParam ||
        seen.has(rawTime)
      ) {
        return;
      }

      const time = parseNavitiaDateTime(rawTime);

      if (!time) {
        return;
      }

      seen.add(rawTime);
      entries.push({
        rawTime,
        time,
      });
    });
  });

  return entries.sort((left, right) => left.rawTime.localeCompare(right.rawTime));
}

const parisDateTimeFormatter = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "2-digit",
  second: "2-digit",
  timeZone: "Europe/Paris",
  year: "numeric",
});

export function parseNavitiaDateTime(value: string): string | undefined {
  const match = value.match(
    /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/,
  );

  if (!match) {
    return undefined;
  }

  const [, year, month, day, hour, minute, second] = match;
  const utcTimestamp = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  const initialOffset = getParisTimeZoneOffsetMilliseconds(new Date(utcTimestamp));

  if (initialOffset === undefined) {
    return undefined;
  }

  // Navitia omits the timezone suffix, but its values are local Europe/Paris
  // times. Derive the offset from Intl instead of relying on the process TZ.
  const initialCandidate = new Date(utcTimestamp - initialOffset);
  const adjustedOffset =
    getParisTimeZoneOffsetMilliseconds(initialCandidate) ?? initialOffset;

  return new Date(utcTimestamp - adjustedOffset).toISOString();
}

function getParisTimeZoneOffsetMilliseconds(date: Date): number | undefined {
  const partMap = Object.fromEntries(
    parisDateTimeFormatter.formatToParts(date).map((part) => [part.type, part.value]),
  );
  const localTimestamp = Date.UTC(
    Number(partMap.year),
    Number(partMap.month) - 1,
    Number(partMap.day),
    Number(partMap.hour),
    Number(partMap.minute),
    Number(partMap.second),
  );

  return Number.isFinite(localTimestamp) && Number.isFinite(date.getTime())
    ? localTimestamp - date.getTime()
    : undefined;
}

function getParisServiceDayWindow(): NavitiaServiceDayWindow {
  const parts = new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
    month: "2-digit",
    timeZone: "Europe/Paris",
    year: "numeric",
  }).formatToParts(new Date());
  const partMap = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  const year = Number(partMap.year);
  const month = Number(partMap.month);
  const day = Number(partMap.day);
  const hour = Number(partMap.hour);
  const serviceStart = new Date(
    Date.UTC(year, month - 1, day + (hour < 3 ? -1 : 0)),
  );
  const cutoff = new Date(
    Date.UTC(
      serviceStart.getUTCFullYear(),
      serviceStart.getUTCMonth(),
      serviceStart.getUTCDate() + 1,
    ),
  );
  const pad = (value: number) => value.toString().padStart(2, "0");
  const formatDate = (date: Date) =>
    [
      date.getUTCFullYear(),
      pad(date.getUTCMonth() + 1),
      pad(date.getUTCDate()),
    ].join("");

  return {
    fromParam: `${formatDate(serviceStart)}T000000`,
    cutoffParam: `${formatDate(cutoff)}T030000`,
  };
}

function getNextParisWeekdayServiceDayWindow(): NavitiaServiceDayWindow {
  const parts = new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Europe/Paris",
    year: "numeric",
  }).formatToParts(new Date());
  const partMap = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  const serviceStart = new Date(
    Date.UTC(
      Number(partMap.year),
      Number(partMap.month) - 1,
      Number(partMap.day),
    ),
  );

  while ([0, 6].includes(serviceStart.getUTCDay())) {
    serviceStart.setUTCDate(serviceStart.getUTCDate() + 1);
  }

  const cutoff = new Date(serviceStart);

  cutoff.setUTCDate(cutoff.getUTCDate() + 1);

  const pad = (value: number) => value.toString().padStart(2, "0");
  const formatDate = (date: Date) =>
    [
      date.getUTCFullYear(),
      pad(date.getUTCMonth() + 1),
      pad(date.getUTCDate()),
    ].join("");

  return {
    fromParam: `${formatDate(serviceStart)}T000000`,
    cutoffParam: `${formatDate(cutoff)}T030000`,
  };
}

function formatParisNavitiaDateTime(date: Date): string {
  const parts = parisDateTimeFormatter.formatToParts(date);
  const partMap = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );

  return `${partMap.year}${partMap.month}${partMap.day}T${partMap.hour}${partMap.minute}${partMap.second}`;
}

function normalizeText(value?: string): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

function normalizeDirectionName(value?: string): string {
  return normalizeText(cleanNavitiaDirection(value ?? ""))
    .replace(/\b(gare|paris|terminus)\b/gu, " ")
    .replace(/[^a-z0-9]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanNavitiaDirection(value: string): string {
  return value.replace(/\s+\([^)]*\)$/u, "");
}

function hasServiceEnded(lastDeparture?: LastDeparture): boolean {
  if (!lastDeparture) {
    return false;
  }

  return new Date(lastDeparture.time).getTime() < Date.now() - 60_000;
}

function mapCommercialModeToFamily(
  mode: NavitiaCommercialMode,
): TransitFamilyOption | null {
  const family = familyOrder.find((item) =>
    commercialModeMatchesFamily(mode.name, item),
  );

  if (!family) {
    return null;
  }

  return {
    id: mode.id,
    label: formatFamilyLabel(family),
    family,
  };
}

function formatFamilyLabel(family: TransitFamily): string {
  if (family === "METRO") {
    return "Metro";
  }

  if (family === "TRAM") {
    return "Tramway";
  }

  if (family === "CABLE") {
    return "Cable";
  }

  return family.charAt(0) + family.slice(1).toLowerCase();
}

function commercialModeMatchesFamily(
  commercialModeName: string | undefined,
  family: TransitFamily,
): boolean {
  const normalizedName = normalizeText(commercialModeName);

  return familyMatchers[family].some((matcher) =>
    normalizedName.includes(normalizeText(matcher)),
  );
}

function lineMatchesTransitFamily(
  line: NavitiaLine,
  family: TransitFamily,
): boolean {
  const modeName = line.commercial_mode?.name;
  const modeId = line.commercial_mode?.id;

  if (!modeName && !modeId) {
    return true;
  }

  return (
    commercialModeMatchesFamily(modeName, family) ||
    commercialModeMatchesFamily(modeId, family)
  );
}

function mapLineToSearchOption(
  line: NavitiaLine,
  network: TransitFamilyOption,
): LineSearchOption {
  const label = line.code ?? line.name ?? line.id;
  const presentation = createLinePresentation({
    code: line.code ?? line.name,
    color: line.color,
    family: network.family,
    id: line.id,
    shortName: label,
    textColor: line.text_color,
  });

  return {
    family: network.family,
    id: line.id,
    navitiaId: line.id,
    label,
    ref: navitiaLineIdToSiriRef(line.id),
    commercialModeId: line.commercial_mode?.id ?? network.id,
    color: presentation.color,
    textColor: presentation.textColor,
    iconUrl: presentation.iconUrl,
    iconUrls: presentation.iconUrls,
    displayName:
      line.name && line.code && line.name !== line.code
        ? `${line.code} · ${line.name}`
        : label,
  };
}

function mapLineToTransferOption(line: NavitiaLine): TransferLineOption {
  const family = familyOrder.find((item) =>
    commercialModeMatchesFamily(line.commercial_mode?.name ?? line.commercial_mode?.id, item),
  );

  return createTransferLineOption({
    code: line.code,
    color: line.color,
    family,
    id: line.id,
    mode: line.commercial_mode?.name ?? line.physical_modes?.[0]?.name,
    name: line.name,
    ref: navitiaLineIdToSiriRef(line.id),
    textColor: line.text_color,
  });
}

function mapStopPointToLineRouteStop(
  stopPoint: NavitiaStopPoint,
): LineRouteStop | null {
  const rawLabel =
    stopPoint.stop_area?.label ??
    stopPoint.stop_area?.name ??
    stopPoint.label ??
    stopPoint.name ??
    stopPoint.id;

  if (!rawLabel) {
    return null;
  }

  const label = cleanTopologyStationLabel(rawLabel);
  const city = getStopPointCity(stopPoint, label);
  const topologyId = createTopologyStationId(label);
  const coord = stopPoint.stop_area?.coord ?? stopPoint.coord;
  const lon = parseCoordinate(coord?.lon);
  const lat = parseCoordinate(coord?.lat);
  const stationFromStopArea = stopPoint.stop_area
    ? mapStopAreaToStation(stopPoint.stop_area)
    : undefined;

  return {
    id: topologyId,
    label,
    city,
    lon,
    lat,
    station: {
      id: topologyId,
      label,
      city,
      monitoringRef:
        stationFromStopArea?.monitoringRef ??
        createFallbackMonitoringRefFromStopPoint(stopPoint) ??
        "",
      scheduleStopAreaRef:
        stationFromStopArea?.scheduleStopAreaRef ?? stopPoint.stop_area?.id,
    },
  };
}

function createTopologyStationId(label: string): string {
  return `station:${createStableId(cleanTopologyStationLabel(label))}`;
}

function cleanTopologyStationLabel(value: string): string {
  return cleanStationLabel(value)
    .replace(/\s+/g, " ")
    .replace(/\s+-\s+/g, " - ")
    .replace(/[’]/gu, "'")
    .trim();
}

function createFallbackMonitoringRefFromStopPoint(
  stopPoint: NavitiaStopPoint,
): string | undefined {
  const rawId = stopPoint.stop_area?.id ?? stopPoint.id;
  const numericId = rawId.match(/(\d+)$/u)?.[1];

  return numericId ? `STIF:StopArea:SP:${numericId}:` : undefined;
}

function mapStopPointToStopArea(
  stopPoint: NavitiaStopPoint,
): NavitiaStopArea | undefined {
  if (!stopPoint.id) {
    return undefined;
  }

  return {
    id: stopPoint.id.startsWith("stop_area:")
      ? stopPoint.id
      : `stop_area:${stopPoint.id}`,
    name: stopPoint.name,
    label: stopPoint.label,
    codes: stopPoint.codes,
    coord: stopPoint.coord,
    administrative_regions: stopPoint.administrative_regions,
  };
}

function mapStopAreaToStation(stopArea: NavitiaStopArea): StationSearchOption {
  const navitiaId = stopArea.id.startsWith("stop_area:")
    ? stopArea.id
    : `stop_area:IDFM:${stopArea.id}`;
  const rawLabel = stopArea.label ?? stopArea.name ?? navitiaId;
  const stopAreaId = getStopAreaReferentialId(stopArea) ?? navitiaId.split(":").pop();
  const city = getStopAreaCity(stopArea, rawLabel);
  const lon = parseCoordinate(stopArea.coord?.lon);
  const lat = parseCoordinate(stopArea.coord?.lat);

  return {
    id: navitiaId,
    label: rawLabel.replace(/\s+\([^)]*\)$/u, ""),
    city,
    lon,
    lat,
    monitoringRef: `STIF:StopArea:SP:${stopAreaId ?? navitiaId}:`,
    scheduleStopAreaRef: navitiaId,
  };
}

function getStopAreaCity(
  stopArea: NavitiaStopArea,
  label: string,
): string | undefined {
  const cityMatch = label.match(/\(([^)]+)\)$/u);

  return cityMatch?.[1] ?? stopArea.administrative_regions?.[0]?.name;
}

function getStopPointCity(
  stopPoint: NavitiaStopPoint,
  label: string,
): string | undefined {
  const cityMatch = label.match(/\(([^)]+)\)$/u);

  return (
    cityMatch?.[1] ??
    stopPoint.stop_area?.administrative_regions?.[0]?.name ??
    stopPoint.administrative_regions?.[0]?.name
  );
}

function sortRoutesForDeparture(
  routes: NavitiaRoute[],
  departure: Departure,
): NavitiaRoute[] {
  return [...routes].sort(
    (left, right) =>
      getRouteDepartureScore(right, departure) -
      getRouteDepartureScore(left, departure),
  );
}

function getRouteDepartureScore(
  route: NavitiaRoute,
  departure: Departure,
): number {
  const routeValues = getRouteComparableValues(route);
  const destinationKey = getDestinationBranchKey(departure.destination);
  let score = routeMatchesDeparture(route, departure) ? 20 : 0;

  if (
    destinationKey &&
    routeValues.some((value) => getDestinationBranchKey(value) === destinationKey)
  ) {
    score += 40;
  }

  return score;
}

function routeMatchesDeparture(
  route: NavitiaRoute,
  departure: Departure,
): boolean {
  const destination = normalizeDirectionName(departure.destination);
  const routeValues = getRouteComparableValues(route).map(normalizeDirectionName);

  return routeValues.some(
    (value) =>
      Boolean(value) &&
      Boolean(destination) &&
      (value.includes(destination) || destination.includes(value)),
  );
}

function getRouteComparableValues(route: NavitiaRoute): string[] {
  return [
    route.name,
    route.direction?.name,
    route.direction?.stop_area?.name,
    route.direction?.stop_area?.label,
  ].filter((value): value is string => Boolean(value));
}

function patternMatchesDepartureDestination(
  pattern: DepartureCallingPattern,
  departure: Departure,
): boolean {
  const terminal = [...pattern.calls].reverse().find((call) => call.served)?.label;

  if (!terminal) {
    return false;
  }
  // A matched dated journey is stronger evidence than differently named termini
  // across SIRI, Navitia and NeTEx. Time-only matches must agree on destination.
  return Boolean(getDepartureJourneyKey(departure)) ||
    createTopologyTransferStationKey(terminal) === createTopologyTransferStationKey(departure.destination);
}

function getDestinationBranchKey(value?: string): string | undefined {
  const normalizedValue = normalizeDirectionName(value)
    .replace(/\baeroport\b/gu, "aeroport")
    .replace(/\bcdg\b/gu, "charles de gaulle")
    .replace(/[^a-z0-9]+/gu, " ")
    .replace(/\s+/g, " ");

  if (!normalizedValue) {
    return undefined;
  }

  if (normalizedValue.includes("saint remy")) {
    return "saint-remy";
  }

  if (normalizedValue.includes("massy palaiseau")) {
    return "massy-palaiseau";
  }

  if (normalizedValue.includes("robinson")) {
    return "robinson";
  }

  if (normalizedValue.includes("mitry")) {
    return "mitry";
  }

  if (
    normalizedValue.includes("charles de gaulle") ||
    normalizedValue.includes("aeroport cdg")
  ) {
    return "charles-de-gaulle";
  }

  if (normalizedValue.includes("orly")) {
    return "orly";
  }

  if (normalizedValue.includes("saint denis pleyel")) {
    return "saint-denis-pleyel";
  }

  return undefined;
}

function stopMatchesDepartureStation(
  stopPoint: NavitiaStopPoint,
  departure: Departure,
): boolean {
  if (
    departure.navitiaStopPointRef &&
    stopPoint.id === departure.navitiaStopPointRef
  ) {
    return true;
  }

  const stopAreaId = stopPoint.stop_area?.id;

  if (
    departure.navitiaStopPointRef &&
    stopAreaId &&
    stopAreaId === departure.navitiaStopPointRef
  ) {
    return true;
  }

  const stationName = normalizeText(departure.stopName);
  const stopNames = [
    stopPoint.name,
    stopPoint.label,
    stopPoint.stop_area?.name,
    stopPoint.stop_area?.label,
  ].map(normalizeText);

  return stopNames.some(
    (name) =>
      Boolean(name) &&
      Boolean(stationName) &&
      (name.includes(stationName) || stationName.includes(name)),
  );
}

function cleanStationLabel(value: string): string {
  return value.replace(/\s+\([^)]*\)$/u, "");
}

function getStopAreaReferentialId(
  stopArea: NavitiaStopArea,
): string | undefined {
  const codeCandidate = stopArea.codes?.find((code) => {
    const normalizedType = normalizeText(code.type);

    return (
      Boolean(code.value) &&
      (normalizedType.includes("source") ||
        normalizedType.includes("stif") ||
        normalizedType.includes("idfm"))
    );
  })?.value;
  const rawId = codeCandidate ?? stopArea.id;
  const stopPlaceMatch = rawId.match(
    /(?:multi|mono)modalStopPlace:(\d+)/u,
  );

  if (stopPlaceMatch?.[1]) {
    return stopPlaceMatch[1];
  }

  const numericMatch = rawId.match(/(\d+)$/u);

  return numericMatch?.[1];
}

function dedupeStopSequence(stops: LineRouteStop[]): LineRouteStop[] {
  const sequence: LineRouteStop[] = [];

  stops.forEach((stop) => {
    if (sequence[sequence.length - 1]?.id !== stop.id) {
      sequence.push(stop);
    }
  });

  return sequence;
}

function createCanonicalSequenceKey(stopIds: string[]): string {
  const directKey = stopIds.join("|");
  const reverseKey = [...stopIds].reverse().join("|");

  return directKey < reverseKey ? directKey : reverseKey;
}

function parseCoordinate(value?: string): number | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : undefined;
}

function dedupeLines(lines: NavitiaLine[]): NavitiaLine[] {
  const deduped = new Map<string, NavitiaLine>();

  lines.forEach((line) => deduped.set(line.id, line));

  return Array.from(deduped.values());
}

function dedupeTransferOptions(
  transfers: TransferLineOption[],
): TransferLineOption[] {
  return dedupeTransferLineOptions(transfers);
}

function dedupeStations(
  stations: StationSearchOption[],
): StationSearchOption[] {
  const deduped = new Map<string, StationSearchOption>();

  stations.forEach((station) => deduped.set(station.id, station));

  return Array.from(deduped.values());
}

function compareLines(left: NavitiaLine, right: NavitiaLine): number {
  return compareLineLabels(left.code ?? left.name ?? left.id, right.code ?? right.name ?? right.id);
}

function compareTransferLines(
  left: TransferLineOption,
  right: TransferLineOption,
): number {
  const priorityDelta =
    getTransferModePriority(left.mode) - getTransferModePriority(right.mode);

  if (priorityDelta !== 0) {
    return priorityDelta;
  }

  return compareLineLabels(left.label, right.label);
}

function getTransferModePriority(mode?: string): number {
  const normalizedMode = normalizeText(mode);

  if (
    normalizedMode.includes("metro") ||
    normalizedMode.includes("rer") ||
    normalizedMode.includes("train") ||
    normalizedMode.includes("tram") ||
    normalizedMode.includes("cable") ||
    normalizedMode.includes("funiculaire") ||
    normalizedMode.includes("noctilien")
  ) {
    return 0;
  }

  if (normalizedMode.includes("bus")) {
    return 2;
  }

  return 1;
}

function compareLineLabels(left: string, right: string): number {
  return left.localeCompare(right, "fr", {
    numeric: true,
    sensitivity: "base",
  });
}

function navitiaLineIdToSiriRef(id: string): string {
  const lineId = id.split(":").pop() ?? id;

  return `STIF:Line::${lineId}:`;
}

function navitiaLineIdFromSiriRef(ref: string): string {
  const lineId = ref.match(/Line::([^:]+):/u)?.[1] ?? ref.split(":").pop() ?? ref;

  return lineId.startsWith("line:") ? lineId : `line:IDFM:${lineId}`;
}

function createStableId(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

function asArray<T>(value: T[] | T | undefined): T[] {
  if (!value) {
    return [];
  }

  return Array.isArray(value) ? value : [value];
}

function firstValue(values?: SiriTextValue[] | SiriTextValue): string | undefined {
  return asArray(values)
    .map(siriValue)
    .find((value): value is string => Boolean(value));
}

function siriValue(value?: SiriTextValue): string | undefined {
  if (typeof value === "string") {
    return value || undefined;
  }

  return value?.value || undefined;
}

function compareDepartures(left: Departure, right: Departure): number {
  return getDepartureTimestamp(left) - getDepartureTimestamp(right);
}

function isUpcomingDeparture(departure: Departure): boolean {
  const timestamp = getDepartureTimestamp(departure);

  if (timestamp === Number.MAX_SAFE_INTEGER) {
    return true;
  }

  return timestamp >= Date.now() - 60_000;
}

function getDepartureTimestamp(departure: Departure): number {
  const value =
    departure.expectedDepartureTime ??
    departure.expectedArrivalTime ??
    departure.aimedDepartureTime;

  return value ? new Date(value).getTime() : Number.MAX_SAFE_INTEGER;
}

function getDepartureTimeValue(departure: Departure): string | undefined {
  return (
    departure.expectedDepartureTime ??
    departure.expectedArrivalTime ??
    departure.aimedDepartureTime
  );
}
