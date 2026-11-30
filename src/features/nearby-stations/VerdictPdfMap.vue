<script setup lang="ts">
import { LngLatBounds, Map as MapLibreMap, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from "vue";
import { healthAccessRouteSegments } from "./accessRouteGeometry";
import type { Feature, FeatureCollection, Geometry, LineString, MultiPolygon, Polygon } from "geojson";
import type { GreeneryMapData } from "../../../shared/natureInCity";
import { resolveGlobalMapMarkerIcon } from "../line-map/globalMapMarkerIcons";
import { fetchLineTopology } from "../../services/lineTopology";
import { getCoordinatesDistanceMeters } from "../../services/distance";
import MiniTravelDisplay from "./MiniTravelDisplay.vue";
import LineIconBadge from "../../components/LineIconBadge.vue";
import { useI18n } from "../../i18n";
import { createLinePresentation, transitFamilyToMode } from "../../services/linePresentation";
import type { TransitFamily } from "../../types/transit";
import { getGreenSpaceMapData } from "./greenSpaceMapData";
import { PLACE_ICON_COMPONENTS } from "./useNearbyPlacePresenter";
import { clusterNearbyPlaceMarkers } from "./nearbyPlaceClustering";
import type { CityCommerceLegendCategory, CityCommercePoint } from "./cityCommerceSnapshot";
import type { NearbyCommerceBand, NearbyCommercePoint } from "./nearbyCommerceModel";
import { buildNearbyNoiseWmsUrl } from "./useNearbyNoiseWms";
import { NearbyNoiseWmsColorizer } from "./nearbyNoiseWmsColorizerClient";
import { DEFAULT_NEXT_VECTOR_STYLE_URL, normalizeMapLibreReferenceFilters } from "../transport-map/next/nextMapConfig";
import { boundsAroundPoint, boundsForGeometries, createRadiusGeometry, createVerdictPdfAreaFeatures, createVerdictPdfCommuneBoundary,
  createVerdictPdfStationFeatures, createVerdictPdfTransitFeatures, groupVerdictHeavyStations, projectVerdictPdfStation, transportLineCode, verdictPdfBusTermini, verdictPdfGreenLabelPoint,
  placeVerdictPdfCallout,
  createVerdictPdfRealEstateCellFeatures, verdictPdfRealEstatePriceRange,
  mergeCommerceLegendCategories,
  type VerdictPdfCanopyReference, type VerdictPdfHeavyStation, type VerdictPdfLabelRect,
  type VerdictPdfMapPoint, type VerdictPdfMapContext, type VerdictPdfMapKind, type VerdictPdfTransitLegendEntry } from "./verdictPdfMaps";
import { createVerdictPdfHealthAccessFeatures, createVerdictPdfEmploymentFeatures, createVerdictPdfGreenAccessFeatures,
  employmentRouteColors, healthAccessRouteColors } from "./verdictPdfAccessModels";
import { lonLatToWorld, worldToLonLat } from "../transport-map/geo/coordinateKernel";
import { createPreviewTransitPathResolver } from "./neighborhood/journeyPreview";
import { isNearbyJourneyTransitSection, isNearbyJourneyWaitingSection, isNearbyJourneyWalkingSection } from "./nearbyJourneyTiming";
import type { GlobalMapBounds, GlobalMapLine, GlobalMapMode, GlobalMapPath, GlobalMapStation } from "../transport-map/contracts/manifest";
import { groupGlobalMapStations } from "../transport-map/search/globalMapSearch";
import type { VerdictPdfOptions, VerdictPdfPage } from "./verdictPdfReport";

const props = defineProps<{ kind: VerdictPdfMapKind; page: Extract<VerdictPdfPage, { kind: "map" | "legend" }>; context: VerdictPdfMapContext; options: VerdictPdfOptions;
  expandedHealth?: boolean; selectedAccessKey?: string; healthAccessMode?: "walking" | "transit" }>();
const emit = defineEmits<{ selectAccess: [key: string] }>();
const healthPinNames = computed(() => new Map(props.context.healthAccesses.map(access => [`${access.id}:${access.mode}`, access.name])));
const { t, n } = useI18n();
const host = ref<HTMLElement>();
const captionContent = ref<HTMLElement>();
const measuredCaptionHeight = ref<number>();
const imageUrl = ref("");
const ready = ref(false);
const canopyDataReady = ref<boolean>();
const unavailableMessage = ref("");
const map = shallowRef<MapLibreMap>();
const localAbort = new AbortController();
const noiseColorizer = new NearbyNoiseWmsColorizer();
let noiseImageUrl: string | undefined;
let readyTimer: ReturnType<typeof setTimeout> | undefined;
let resolveReady!: () => void;
const readyPromise = new Promise<void>(resolve => { resolveReady = resolve; });
const originPoint = computed(() => props.context.origin);
const title = computed(() => props.page.title);
interface MapLabelPosition {
  label: VerdictPdfMapPoint;
  anchor: VerdictPdfMapPoint;
  leaderLength: number;
  leaderAngle: number;
}
type NamedGreenSpace = GreeneryMapData & { name: string; canopyReference?: VerdictPdfCanopyReference };
const targetPositions = ref<(MapLabelPosition & { outside: boolean; angle: number; access: VerdictPdfHeavyStation })[]>([]);
const busPositions = ref<(MapLabelPosition & { name: string; entries: VerdictPdfTransitLegendEntry[] })[]>([]);
const busDirections = shallowRef(new Map<string, readonly string[]>());
const parkPositions = ref<(MapLabelPosition & { name: string })[]>([]);
const commercePositions = ref<{ key: string; x: number; y: number; count: number; icons: { id: CityCommercePoint["iconId"]; color: string }[] }[]>([]);
const accessPositions = ref<{ key: string; marker: number; x: number; y: number; color: string }[]>([]);
const healthRouteFeatures = computed(() => createVerdictPdfHealthAccessFeatures(props.context.healthAccesses));
const visibleHealthMarkers = computed(() => new Set(props.context.healthAccesses
  .filter(access => !props.healthAccessMode || access.mode === props.healthAccessMode)
  .map(access => access.marker)));
const visibleHealthRoutes = computed(() => ({
  ...healthRouteFeatures.value,
  features: healthRouteFeatures.value.features.filter(feature => visibleHealthMarkers.value.has(feature.properties?.marker)),
}));
const greenAccessRouteFeatures = computed(() => createVerdictPdfGreenAccessFeatures(props.context.greenAccesses));
const employmentTransitPaths = computed<readonly GlobalMapPath[]>(() => [
  ...(props.context.transit?.["city-transit"]?.paths ?? []),
  ...(props.context.transit?.["neighborhood-transit"]?.paths ?? []),
  ...(props.context.transit?.detailedRailPaths ?? []),
]);
const employmentTransitPath = computed(() => props.context.network && employmentTransitPaths.value.length
  ? createPreviewTransitPathResolver(props.context.network, employmentTransitPaths.value)
  : undefined);
const employmentRouteFeatures = computed(() => createVerdictPdfEmploymentFeatures(props.context.employmentHubs, employmentTransitPath.value));
const employmentGeometryNotes = computed(() => new Map(props.context.employmentHubs.map(hub => {
  const features = employmentRouteFeatures.value.features.filter(feature => feature.properties?.id === hub.id);
  const representedSections = new Set(features.map(feature => feature.properties?.sectionIndex));
  const relevantSections = (hub.journey?.sections ?? []).filter(section => section.durationSeconds > 0
    && !isNearbyJourneyWaitingSection(section)
    && (isNearbyJourneyTransitSection(section) || isNearbyJourneyWalkingSection(section)));
  return [hub.id, {
    missing: Math.max(0, relevantSections.length - representedSections.size),
  }] as const;
})));
const localTransitAccessLegend = computed(() => {
  const accesses = props.kind === "greenery"
    ? props.context.greenAccesses.map(access => ({ ...access, journey: access.transit?.journey }))
    : props.kind === "health-access" ? props.context.healthAccesses : [];
  return accesses.filter(access => access.journey?.sections.some(isNearbyJourneyTransitSection)).slice(0, 6);
});
const realEstateCellFeatures = computed(() => createVerdictPdfRealEstateCellFeatures(props.context.realEstate));
const realEstatePriceRange = computed(() => verdictPdfRealEstatePriceRange(props.context.realEstate?.cells ?? []));
const realEstatePriceBands = computed(() => {
  const range = realEstatePriceRange.value;
  if (!range) return [];
  const span = range.high - range.low;
  if (span <= 0) return [{ min: range.low, max: range.high, color: "#f4ed20" }];
  return Array.from({ length: 5 }, (_, index) => ({
    min: range.low + span * index / 5,
    max: range.low + span * (index + 1) / 5,
    color: ["#55c83b", "#b6df24", "#f4ed20", "#f49a1b", "#e4483c"][index]!,
  }));
});
const commerceSnapshot = computed(() => props.context.commerce?.snapshot);
const nearbyCommerce = computed(() => props.context.commerce?.nearby);

const commercePoints = computed(() => {
  if (props.page.localCommerceFocus) return nearbyCommerce.value?.points ?? [];
  return commerceSnapshot.value?.commerces ?? [];
});
const commerceTotal = computed(() => commercePoints.value.length);
const commerceSummary = computed(() => {
  const snapshot = commerceSnapshot.value;
  if (props.page.localCommerceFocus) return nearbyCommerce.value?.status === "ready"
    ? t("nearbyStations.neighborhoodScore.pdfReport.commerceNearbyCount", {
      count: n(commerceTotal.value),
    })
    : t("nearbyStations.neighborhoodScore.pdfReport.commerceUnavailable");
  if (!snapshot) return t("nearbyStations.neighborhoodScore.pdfReport.commerceUnavailable");
  return t("nearbyStations.neighborhoodScore.pdfReport.commerceTotal", { count: n(snapshot.recordedTotal) });
});
const allCommerceLegend = computed<CityCommerceLegendCategory[]>(() => {
  if (props.page.localCommerceFocus) return [];
  const categories = new Map<string, CityCommerceLegendCategory>();
  for (const point of commercePoints.value) {
    const id = `${point.typeKey}:${point.iconId}`;
    const current = categories.get(id);
    if (current) current.count += 1;
    else categories.set(id, { id, labelKey: point.typeKey, iconId: point.iconId, color: point.color, count: 1 });
  }
  return mergeCommerceLegendCategories([...categories.values()], key => t(key));
});
const legendOnly = computed(() => props.page.kind === "legend");
const commerceLegendPageNumber = computed(() => props.page.kind === "legend" ? props.page.commerceLegendPage ?? 1 : 1);
const commerceLegend = computed(() => {
  if (!legendOnly.value || props.page.kind !== "legend") return allCommerceLegend.value;
  const start = props.page.commerceLegendOffset ?? 0;
  const size = props.page.commerceLegendPageSize ?? allCommerceLegend.value.length;
  return allCommerceLegend.value.slice(start, start + size);
});
const commerceBandSections = computed(() => {
  const model = nearbyCommerce.value;
  if (!model || props.page.kind !== "legend") return [];
  const size = props.page.commerceLegendPageSize ?? model.points.length;
  const start = props.page.commerceLegendOffset ?? 0;
  const points = model.points.slice(start, start + size);
  return model.bands.map(band => ({ ...band, points: points.filter(point => point.band === band.minutes) }))
    .filter(band => band.points.length || (!band.total && commerceLegendPageNumber.value === 1));
});
function commerceBandLabel(minutes: NearbyCommerceBand): string {
  return t(minutes === 5 ? "nearbyStations.neighborhoodScore.pdfReport.commerceBand5"
    : minutes === 10 ? "nearbyStations.neighborhoodScore.pdfReport.commerceBand10"
      : "nearbyStations.neighborhoodScore.pdfReport.commerceBand15");
}
const separateLegend = computed(() => props.page.kind === "map" && Boolean(props.page.separateLegend));
const heavyTargets = computed(() => props.page.transitGroup === "rail" ? props.context.heavyAccess ?? [] : []);
const markerPosition = ref({ x: 50, y: 50 });
const originIcon = computed(() => resolveGlobalMapMarkerIcon(props.context.originIcon ?? "pin"));
const isLocalBus = computed(() => props.page.transitGroup === "bus" || props.page.transitGroup === "night");
const localMapRadius = computed(() => isLocalBus.value ? props.options.transit.busNearbyRadiusMeters : 1_000);
const drawnRadiusMeters = computed(() => {
  if (props.kind === "commerce" && props.page.localCommerceFocus) return nearbyCommerce.value?.radiusMeters ?? props.options.maps.commerceFocusRadiusMeters;
  if (props.kind === "real-estate") return props.context.realEstate?.localRadiusMeters ?? 500;
  return props.kind === "neighborhood-transit" || props.kind === "noise" ? localMapRadius.value : 0;
});
const radiusPathId = useId();
const radiusArc = ref<{ viewBox: string; path: string }>();
const canopyGauge = computed(() => {
  const references = props.context.canopyReferences.filter(item => item.percentage !== undefined && Number.isFinite(item.percentage));
  return references.find(item => item.reference.scope === "commune") ?? references[0];
});
function includedMode(mode: string): boolean {
  if (props.page.transitGroup === "bus") return mode === "BUS";
  if (props.page.transitGroup === "night") return mode === "NOCTILIEN";
  return mode !== "BUS" && mode !== "NOCTILIEN";
}
function legendEntry(line: GlobalMapLine): VerdictPdfTransitLegendEntry | undefined {
  if (line.mode === "BIKE") return undefined;
  return { mode: line.mode, line, count: 1, code: transportLineCode(line) };
}
const localStops = computed(() => {
  const stops = new Map<string, { station: GlobalMapStation; distance: number }>();
  const { origin, network } = props.context;
  if (!isLocalBus.value || !origin || !network) return stops;
  const radius = props.options.transit.busNearbyRadiusMeters;
  const stations = new Map([...network.stations, ...(props.context.transit?.["neighborhood-transit"]?.stations ?? [])]
    .map(station => [station.id, station]));
  const candidates = [...stations.values()].filter(station =>
    getCoordinatesDistanceMeters(origin.lat, origin.lon, station.lat, station.lon) <= radius);
  const grouped = groupGlobalMapStations(candidates, [...network.linesById.values()], {
    sameNameMergeMaxDistanceM: props.options.transit.stationGroupingDistanceMeters,
  });
  for (const group of grouped) {
    const members = group.memberStationIds.map(id => stations.get(id)).filter((station): station is GlobalMapStation => Boolean(station));
    for (const id of group.lineIds) {
      const line = network.linesById.get(id);
      if (!line || !includedMode(line.mode)) continue;
      const member = members.filter(station => station.lineIds.includes(id))
        .map(station => ({ station, distance: getCoordinatesDistanceMeters(origin.lat, origin.lon, station.lat, station.lon) }))
        .filter(entry => entry.distance <= radius)
        .sort((left, right) => left.distance - right.distance)[0];
      if (!member || member.distance >= (stops.get(id)?.distance ?? Infinity)) continue;
      stops.set(id, { station: group, distance: member.distance });
    }
  }
  return stops;
});
const routeFeatures = computed(() => {
  const { network, transit } = props.context;
  const kind = props.kind;
  const viewport = kind === "city-transit" || kind === "neighborhood-transit" ? transit?.[kind] : undefined;
  const visible = createVerdictPdfTransitFeatures(network, viewport?.paths, reportBounds()).features;
  const ids = new Set(visible.map(feature => feature.properties.lineId));
  for (const access of heavyTargets.value) for (const line of access.lines) ids.add(line.id);
  // The report camera and the source query use different aspect ratios.
  // Let MapLibre clip detailed rail fragments at the actual map edges.
  const bounds = reportBounds();
  const detailPaths = props.page.transitGroup === "rail"
    ? (transit?.detailedRailPaths ?? []).filter(path => ids.has(path.lineId)
      && (!bounds || path.maxX >= bounds.minX && path.minX <= bounds.maxX && path.maxY >= bounds.minY && path.minY <= bounds.maxY))
    : [];
  const drawable = detailPaths.length
    ? [...visible, ...createVerdictPdfTransitFeatures(network, detailPaths).features] : visible;
  return drawable.filter(feature => includedMode(feature.properties.mode)
    && (!isLocalBus.value || localStops.value.has(feature.properties.lineId)));
});
const transitLegend = computed(() => {
  const network = props.context.network;
  const lines = new Map<string, GlobalMapLine>();
  for (const feature of routeFeatures.value) {
    const line = network?.linesById.get(feature.properties.lineId);
    if (line) lines.set(line.id, line);
  }
  for (const access of heavyTargets.value) for (const line of access.lines) lines.set(line.id, line);
  for (const id of localStops.value.keys()) {
    const line = network?.linesById.get(id);
    if (line) lines.set(line.id, line);
  }
  if (props.page.transitGroup === "night") {
    const codes = new Set(props.context.nightAccess?.map(access => access.code));
    for (const line of network?.linesById.values() ?? []) {
      if (line.mode === "NOCTILIEN" && codes.has(transportLineCode(line))) lines.set(line.id, line);
    }
  }
  return [...lines.values()].flatMap(line => legendEntry(line) ?? [])
    .sort((a, b) => (isLocalBus.value ? busMinutes(a) - busMinutes(b) : 0)
      || a.code.localeCompare(b.code, undefined, { numeric: true }));
});
const heavyStations = computed(() => groupVerdictHeavyStations(heavyTargets.value));
const mapCallouts = computed(() => {
  const origin = originPoint.value;
  return [...heavyStations.value].sort((left, right) => {
    const leftDistance = origin ? getCoordinatesDistanceMeters(origin.lat, origin.lon, left.station.lat, left.station.lon) : Infinity;
    const rightDistance = origin ? getCoordinatesDistanceMeters(origin.lat, origin.lon, right.station.lat, right.station.lon) : Infinity;
    return Number(leftDistance > 1_000) - Number(rightDistance > 1_000)
      || left.minMinutes - right.minMinutes || leftDistance - rightDistance;
  }).slice(0, Math.max(0, Math.floor(props.options.transit.stationCalloutLimit)));
});
const heavyLegend = computed(() => {
  const local: VerdictPdfHeavyStation[] = [];
  const nearby: VerdictPdfHeavyStation[] = [];
  const origin = originPoint.value;
  for (const group of heavyStations.value) {
    const { lat, lon } = group.station;
    const distance = origin ? getCoordinatesDistanceMeters(origin.lat, origin.lon, lat, lon) : Infinity;
    (distance <= 1_000 ? local : nearby).push(group);
  }
  return [
    { title: t("nearbyStations.neighborhoodScore.pdfReport.railLegendNeighborhood"), stations: local, local: true },
    { title: t("nearbyStations.neighborhoodScore.pdfReport.railLegendNearby"), stations: nearby, local: false },
  ];
});
const modeSummary = computed(() => [...new Set(transitLegend.value.map(entry => entry.mode))].map(mode => {
  const count = transitLegend.value.filter(entry => entry.mode === mode).length;
  return `${transportModeLabel(mode)} · ${count === 1
    ? t("nearbyStations.neighborhoodScore.pdfReport.transportLineCountOne")
    : t("nearbyStations.neighborhoodScore.pdfReport.transportLineCountOther", { count })}`;
}).join(" · "));
const legendColumns = computed(() => props.page.transitGroup === "rail" ? 2
  : transitLegend.value.length > 32 ? 4 : transitLegend.value.length > 16 ? 3 : 2);
const captionHeight = computed(() => {
  if (legendOnly.value) return 0;
  if (measuredCaptionHeight.value !== undefined) return measuredCaptionHeight.value;
  if (props.kind === "commerce" && separateLegend.value) return 56;
  if (props.page.transitGroup === "bus" && separateLegend.value) return 48;
  if (props.kind === "canopy") return 70 + Math.max(1, props.context.canopyReferences.length) * 18;
  if (props.kind === "health-access") return 48 + Math.max(1, props.context.healthAccesses.length) * 29;
  if (props.kind === "employment-hubs") return 48 + Math.max(1, props.context.employmentHubs.length) * 25;
  if (props.kind === "greenery") return 48 + Math.max(1, props.context.greenAccesses.length) * 29;
  if (props.kind === "real-estate") return 112;
  if (props.kind === "commerce") return 62 + Math.ceil(commerceLegend.value.length / 3) * 25
    + (commerceSnapshot.value?.unmappedTotal ? 15 : 0);
  if (props.page.transitGroup === "rail") {
    return 35 + heavyLegend.value.reduce((height, block) => {
      const rows: number[] = [];
      block.stations.forEach((group, index) => {
        const row = Math.floor(index / 2);
        const routeHeight = group.routes.reduce((total, route) =>
          total + Math.max(24, Math.ceil(route.lines.length / 4) * 22), 0);
        rows[row] = Math.max(rows[row] ?? 0, 20 + routeHeight);
      });
      return height + 22 + (rows.length ? rows.reduce((sum, row) => sum + row + 4, 0) : 17);
    }, 0);
  }
  const count = transitLegend.value.length;
  return count ? 35 + Math.ceil(count / legendColumns.value) * 44 : 68;
});
function formatAccess(minutes: number, station: string, via?: string, estimated = false): string {
  const label = via
    ? t("nearbyStations.neighborhoodScore.pdfReport.stationAccessVia", { minutes, via, station })
    : t("nearbyStations.neighborhoodScore.pdfReport.stationAccessWalk", { minutes, station });
  return estimated ? `≈ ${label}` : label;
}
function busWalk(entry: VerdictPdfTransitLegendEntry) {
  const stop = localStops.value.get(entry.line.id);
  const night = props.context.nightAccess?.find(access => entry.code === access.code
    && (!stop || access.station === stop.station.name));
  return {
    station: stop?.station.name ?? night?.station,
    minutes: night?.minutes ?? (stop ? Math.max(1, Math.ceil(stop.distance * 1.3 / 80)) : Infinity),
    estimated: !night,
  };
}
function busMinutes(entry: VerdictPdfTransitLegendEntry): number {
  return busWalk(entry).minutes;
}
function busWalkLabel(entry: VerdictPdfTransitLegendEntry): string {
  const { minutes, estimated } = busWalk(entry);
  return Number.isFinite(minutes)
    ? formatAccess(minutes, "", undefined, estimated).replace(/ · $/u, "")
    : t("nearbyStations.neighborhoodScore.pdfReport.stationAccessUnavailable");
}
async function loadBusDirections(): Promise<void> {
  if (!isLocalBus.value) return;
  const signal = AbortSignal.any([localAbort.signal, AbortSignal.timeout(15_000)]);
  const directions = await Promise.all(transitLegend.value.map(async entry => {
    const stop = localStops.value.get(entry.line.id);
    if (!stop) return [entry.line.id, []] as const;
    const topology = await fetchLineTopology(entry.line.id, signal).catch(() => undefined);
    return [entry.line.id, topology ? verdictPdfBusTermini(topology, stop.station) : []] as const;
  }));
  busDirections.value = new Map<string, readonly string[]>(directions);
}
const ariaLabel = computed(() => {
  if (props.kind === "commerce") {
    const snapshot = commerceSnapshot.value;
    return [title.value, props.page.localCommerceFocus ? undefined : snapshot?.commune.name,
      snapshot ? commerceSummary.value : undefined]
      .filter(Boolean).join(". ");
  }
  if (props.kind === "canopy") return [title.value, props.context.city,
    ...props.context.canopyReferences.map(reference => reference.sourceName),
  ].filter(Boolean).join(". ");
  if (props.kind === "health-access") return [title.value, `${props.context.healthAccesses.length}`, props.page.subtitle].filter(Boolean).join(". ");
  if (props.kind === "employment-hubs") return [title.value, `${props.context.employmentHubs.length}`, props.page.subtitle].filter(Boolean).join(". ");
  if (props.kind === "real-estate") return [title.value, props.context.realEstate?.cityName, props.context.realEstate?.referencePeriod].filter(Boolean).join(". ");
  const modes = transitLegend.value.map(entry => `${transportModeLabel(entry.mode)} ${entry.count}`).join(", ");
  return [title.value, props.page.subtitle, modes].filter(Boolean).join(". ");
});

const LINE_FAMILY_BY_MODE: Record<Exclude<GlobalMapMode, "BIKE">, TransitFamily> = {
  BUS: "BUS",
  METRO: "METRO",
  RER: "RER",
  TRAIN: "TRANSILIEN",
  TRANSILIEN: "TRANSILIEN",
  TRAM: "TRAM",
  CABLE: "CABLE",
  NOCTILIEN: "NOCTILIEN",
};

function transportModeLabel(mode: Exclude<GlobalMapMode, "BIKE">): string {
  switch (mode) {
    case "BUS": return t("nearbyStations.modes.bus");
    case "METRO": return t("nearbyStations.modes.metro");
    case "RER": return t("nearbyStations.modes.rer");
    case "TRAIN": return t("nearbyStations.modes.train");
    case "TRANSILIEN": return t("nearbyStations.modes.transilien");
    case "TRAM": return t("nearbyStations.modes.tram");
    case "CABLE": return t("nearbyStations.modes.cable");
    case "NOCTILIEN": return t("nearbyStations.modes.noctilien");
  }
}

function transitLineIcon(entry: VerdictPdfTransitLegendEntry) {
  const { line } = entry;
  const family = LINE_FAMILY_BY_MODE[entry.mode];
  const mode = transitFamilyToMode(family);
  const ref = line.sourceLineId ?? line.id;
  const presentation = createLinePresentation({
    code: entry.code,
    color: line.color,
    family,
    id: line.id,
    longName: line.label,
    mode,
    ref,
    shortName: entry.code,
    textColor: line.textColor,
  });
  return {
    family,
    id: line.id,
    mode,
    ref,
    label: entry.code,
    shortName: entry.code,
    longName: line.label,
    color: presentation.color,
    textColor: presentation.textColor,
    iconUrl: line.pictogram ?? presentation.iconUrl,
    iconUrls: presentation.iconUrls,
  };
}


function geojson(geometry?: Geometry): FeatureCollection {
  return { type: "FeatureCollection", features: geometry ? [{ type: "Feature", properties: {}, geometry }] : [] };
}

function nearbyCommerceBounds(): GlobalMapBounds | undefined {
  const origin = originPoint.value;
  return origin ? boundsAroundPoint(origin, drawnRadiusMeters.value) : undefined;
}

function reportBounds(): GlobalMapBounds | undefined {
  if (props.kind === "health-access" || props.kind === "employment-hubs" || props.kind === "real-estate") {
    const radius = props.kind === "health-access" ? 350 : props.kind === "employment-hubs" ? 1_000
      : Math.max(props.context.realEstate?.localRadiusMeters ?? 500, 600);
    let bounds = originPoint.value ? boundsAroundPoint(originPoint.value, radius) : undefined;
    const points: { lon: number; lat: number }[] = [];
    if (props.kind === "health-access") for (const access of props.context.healthAccesses) {
      if (Number.isFinite(access.lon) && Number.isFinite(access.lat)) points.push({ lon: access.lon!, lat: access.lat! });
      for (const point of access.walkingRoute?.coordinates ?? []) points.push(point);
      for (const section of access.journey?.sections ?? []) {
        points.push(...(section.geometry ?? []));
        if (section.fromPoint) points.push(section.fromPoint);
        if (section.toPoint) points.push(section.toPoint);
      }
    }
    if (props.kind === "employment-hubs") for (const hub of props.context.employmentHubs) {
      if (hub.destination) points.push(hub.destination);
      for (const section of hub.journey?.sections ?? []) {
        points.push(...(section.geometry ?? []));
        if (section.fromPoint) points.push(section.fromPoint);
        if (section.toPoint) points.push(section.toPoint);
      }
    }
    if (props.kind === "employment-hubs") for (const feature of employmentRouteFeatures.value.features) {
      points.push(...feature.geometry.coordinates.map(([lon, lat]) => ({ lon, lat })));
    }
    if (props.kind === "real-estate") {
      points.push(...(props.context.realEstate?.cells ?? []));
      const selectedBounds = props.context.realEstate?.selectedArea ? boundsForGeometries([props.context.realEstate.selectedArea]) : undefined;
      if (selectedBounds) {
        if (!bounds) bounds = selectedBounds;
        else {
        bounds.minX = Math.min(bounds.minX, selectedBounds.minX); bounds.minY = Math.min(bounds.minY, selectedBounds.minY);
        bounds.maxX = Math.max(bounds.maxX, selectedBounds.maxX); bounds.maxY = Math.max(bounds.maxY, selectedBounds.maxY);
        }
      }
    }
    for (const point of points) {
      if (!Number.isFinite(point.lon) || !Number.isFinite(point.lat)) continue;
      const world = lonLatToWorld(point);
      if (bounds) {
        bounds.minX = Math.min(bounds.minX, world.x); bounds.minY = Math.min(bounds.minY, world.y);
        bounds.maxX = Math.max(bounds.maxX, world.x); bounds.maxY = Math.max(bounds.maxY, world.y);
      } else bounds = boundsAroundPoint(point, radius);
    }
    if (!bounds) return undefined;
    const paddingX = Math.max(.00002, (bounds.maxX - bounds.minX) * .04);
    const paddingY = Math.max(.00002, (bounds.maxY - bounds.minY) * .04);
    return { minX: Math.max(0, bounds.minX - paddingX), minY: Math.max(0, bounds.minY - paddingY),
      maxX: Math.min(1, bounds.maxX + paddingX), maxY: Math.min(1, bounds.maxY + paddingY) };
  }
  if (props.kind === "commerce") {
    if (props.page.localCommerceFocus) return nearbyCommerceBounds();
    return boundsForGeometries(props.context.areas.map(area => area.geometry))
      ?? (originPoint.value ? boundsAroundPoint(originPoint.value, 4_000) : undefined);
  }
  if (props.kind === "city-transit") {
    return boundsForGeometries(props.context.areas.map(area => area.geometry)) ?? props.context.network?.bounds;
  }
  if ((props.kind === "neighborhood-transit" || props.kind === "noise") && originPoint.value) {
    return boundsAroundPoint(originPoint.value, localMapRadius.value);
  }
  return boundsForGeometries(props.context.areas.map(area => area.geometry))
    ?? (originPoint.value ? boundsAroundPoint(originPoint.value, 2_500) : props.context.network?.bounds);
}

function lineFeatureBounds(features: FeatureCollection<LineString>): GlobalMapBounds | undefined {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const feature of features.features) for (const [lon, lat] of feature.geometry.coordinates) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const point = lonLatToWorld({ lon, lat });
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
  }
  return Number.isFinite(minX) && maxX > minX && maxY > minY ? { minX, minY, maxX, maxY } : undefined;
}

function unionBounds(left: GlobalMapBounds | undefined, right: GlobalMapBounds | undefined): GlobalMapBounds | undefined {
  if (!left) return right;
  if (!right) return left;
  return { minX: Math.min(left.minX, right.minX), minY: Math.min(left.minY, right.minY),
    maxX: Math.max(left.maxX, right.maxX), maxY: Math.max(left.maxY, right.maxY) };
}

function toLngLatBounds(bounds: GlobalMapBounds): LngLatBounds {
  const northWest = worldToLonLat({ x: bounds.minX, y: bounds.minY });
  const southEast = worldToLonLat({ x: bounds.maxX, y: bounds.maxY });
  return new LngLatBounds([northWest.lon, southEast.lat], [southEast.lon, northWest.lat]);
}

function areaGeojson(): FeatureCollection {
  return createVerdictPdfAreaFeatures(props.context.areas, props.context.selectedCodes);
}

async function loadGreenSpaces(): Promise<NamedGreenSpace[]> {
  const references = props.kind === "canopy" ? props.context.canopyReferences : props.context.greenReferences;
  const results = await Promise.allSettled(references.map(async ({ reference, name }) => {
    const geometry = await getGreenSpaceMapData(reference, props.context.origin, localAbort.signal);
    const canopyReference = props.kind === "canopy" ? props.context.canopyReferences.find(item => item.reference === reference) : undefined;
    return geometry ? { ...geometry, name: name || geometry.name || "", canopyReference } : undefined;
  }));
  return results.flatMap(result => result.status === "fulfilled" && result.value ? [result.value] : []);
}

async function loadNoiseImage(): Promise<{ href: string; bounds: GlobalMapBounds } | undefined> {
  const origin = props.context.origin;
  if (!origin) {
    unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.mapLocationUnavailable");
    return;
  }
  const bounds = boundsAroundPoint(origin, 1_000);
  const url = buildNearbyNoiseWmsUrl(bounds, 2_048, 2_048);
  const response = await fetch(url, { mode: "cors", cache: "force-cache", signal: localAbort.signal });
  if (!response.ok || !response.headers.get("content-type")?.toLowerCase().startsWith("image/png")) {
    throw new Error(`Bruitparif WMS returned HTTP ${response.status}.`);
  }
  const colored = await noiseColorizer.recolor(await response.blob(), localAbort.signal);
  noiseImageUrl = colored.href;
  return { href: colored.href, bounds };
}

function greenGeojson(spaces: readonly GreeneryMapData[]): FeatureCollection {
  const features: Feature[] = [];
  for (const space of spaces) {
    const boundary = space.mainBoundary ?? space.boundary;
    features.push({ type: "Feature", properties: { layer: "boundary" }, geometry: boundary });
    if (space.canopy) features.push({ type: "Feature", properties: { layer: "canopy" }, geometry: space.canopy });
  }
  return { type: "FeatureCollection", features };
}

function addSourceAndLayers(instance: MapLibreMap, greenSpaces: readonly GreeneryMapData[], noise?: { href: string; bounds: GlobalMapBounds }): void {
  if (props.kind === "commerce") {
    if (props.page.localCommerceFocus) {
      if (!originPoint.value) unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.mapLocationUnavailable");
      const radius = originPoint.value ? createRadiusGeometry(originPoint.value, drawnRadiusMeters.value) : undefined;
      instance.addSource("verdict-local-commerce-radius", { type: "geojson", data: geojson(radius) });
      instance.addLayer({ id: "verdict-local-commerce-radius-fill", type: "fill", source: "verdict-local-commerce-radius",
        paint: { "fill-color": "#5146ff", "fill-opacity": 0.045 } });
      instance.addLayer({ id: "verdict-local-commerce-radius-outline", type: "line", source: "verdict-local-commerce-radius",
        paint: { "line-color": "#5146ff", "line-width": 2, "line-dasharray": [2, 1.4], "line-opacity": 0.95 } });
      return;
    }
    if (!props.context.areas.length) {
      unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.cityScopeUnavailable");
      return;
    }
    instance.addSource("verdict-commune-boundary", { type: "geojson", data: createVerdictPdfCommuneBoundary(props.context.areas) });
    instance.addLayer({ id: "verdict-commune-boundary", type: "line", source: "verdict-commune-boundary",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#26364a", "line-width": 2.4, "line-opacity": 0.92 } });
    return;
  }
  const bounds = reportBounds();
  const transitPage = props.kind === "city-transit" || props.kind === "neighborhood-transit";
  const viewport = transitPage ? props.context.transit?.[props.kind] : undefined;
  const transitRoutes = { type: "FeatureCollection" as const, features: routeFeatures.value };
  const transitStations = transitPage
    ? createVerdictPdfStationFeatures(props.context.network, bounds, viewport?.stations)
    : { type: "FeatureCollection" as const, features: [] };
  if (transitPage && !transitRoutes.features.length && !transitLegend.value.length) {
    unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.transitUnavailable");
  }
  if (props.kind === "city-transit" && !props.context.areas.length) {
    unavailableMessage.value ||= t("nearbyStations.neighborhoodScore.pdfReport.cityScopeUnavailable");
  }
  transitStations.features = transitStations.features.filter(feature => includedMode(feature.properties.mode)
    && (!isLocalBus.value || localStops.value.has(feature.properties.lineId)));
  const areaData = areaGeojson();
  const radius = props.context.origin && drawnRadiusMeters.value
    ? createRadiusGeometry(props.context.origin, drawnRadiusMeters.value) : undefined;
  instance.addSource("verdict-areas", { type: "geojson", data: areaData });
  instance.addSource("verdict-green-spaces", { type: "geojson", data: greenGeojson(greenSpaces) });
  instance.addSource("verdict-transit-routes", { type: "geojson", data: transitRoutes });
  instance.addSource("verdict-transit-stations", { type: "geojson", data: transitStations });
  instance.addSource("verdict-origin", { type: "geojson", data: geojson(props.context.origin ? {
    type: "Point", coordinates: [props.context.origin.lon, props.context.origin.lat],
  } : undefined) });
  instance.addSource("verdict-radius", { type: "geojson", data: geojson(radius) });
  if (props.kind === "greenery") instance.addSource("verdict-green-access", { type: "geojson", data: greenAccessRouteFeatures.value });
  if (props.kind === "health-access") instance.addSource("verdict-health-access", { type: "geojson", data: visibleHealthRoutes.value });
  if (props.kind === "employment-hubs") instance.addSource("verdict-employment-routes", { type: "geojson", data: employmentRouteFeatures.value });
  if (props.kind === "real-estate") {
    instance.addSource("verdict-real-estate-cells", { type: "geojson", data: realEstateCellFeatures.value });
    instance.addSource("verdict-real-estate-selected", { type: "geojson", data: geojson(props.context.realEstate?.selectedArea) });
  }
  if (noise) {
    const northWest = worldToLonLat({ x: noise.bounds.minX, y: noise.bounds.minY });
    const southEast = worldToLonLat({ x: noise.bounds.maxX, y: noise.bounds.maxY });
    instance.addSource("verdict-noise-image", {
      type: "image",
      url: noise.href,
      coordinates: [[northWest.lon, northWest.lat], [southEast.lon, northWest.lat],
        [southEast.lon, southEast.lat], [northWest.lon, southEast.lat]],
    });
    instance.addLayer({ id: "verdict-noise-image", type: "raster", source: "verdict-noise-image", paint: { "raster-opacity": 1, "raster-fade-duration": 0 } });
  }
  instance.addLayer({ id: "verdict-area-fill", type: "fill", source: "verdict-areas", paint: {
    "fill-color": props.kind === "city-transit" ? ["case", ["get", "selected"], "#7461d5", "#8a94a4"] : "#8a94a4",
    "fill-opacity": props.kind === "city-transit" ? ["case", ["get", "selected"], 0.13, 0.035] : 0,
  } });
  instance.addLayer({ id: "verdict-green-fill", type: "fill", source: "verdict-green-spaces", filter: ["==", ["get", "layer"], "boundary"],
    paint: { "fill-color": props.kind === "canopy" ? "#567a61" : "#22a362", "fill-opacity": props.kind === "canopy" ? 0.025 : 0.48 } });
  instance.addLayer({ id: "verdict-green-canopy", type: "fill", source: "verdict-green-spaces", filter: ["==", ["get", "layer"], "canopy"],
    paint: { "fill-color": "#137a46", "fill-opacity": 0.65 } });
  instance.addLayer({ id: "verdict-area-outline", type: "line", source: "verdict-areas", paint: {
    "line-color": props.kind === "city-transit" ? ["case", ["get", "selected"], "#6747ca", "#9199a6"] : "#9ba2ad",
    "line-width": props.kind === "canopy" ? 0 : props.kind === "city-transit" ? ["case", ["get", "selected"], 2.4, 0.8] : 0.6,
    "line-opacity": props.kind === "canopy" ? 0 : 0.8,
  } });
  instance.addLayer({ id: "verdict-green-outline", type: "line", source: "verdict-green-spaces", filter: ["==", ["get", "layer"], "boundary"],
    paint: { "line-color": props.kind === "canopy" ? "#2d5139" : "#17603e", "line-width": props.kind === "canopy" ? 2.2 : 1.8 } });
  if (props.kind === "greenery") {
    instance.addLayer({ id: "verdict-green-access-casing", type: "line", source: "verdict-green-access",
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#ffffff", "line-width": 5.5, "line-opacity": 0.96 } });
    instance.addLayer({ id: "verdict-green-access-transit", type: "line", source: "verdict-green-access", filter: ["==", ["get", "mode"], "transit"],
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 3.2, "line-opacity": 0.96 } });
    instance.addLayer({ id: "verdict-green-access-walking", type: "line", source: "verdict-green-access", filter: ["==", ["get", "mode"], "walking"],
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 3.1,
        "line-dasharray": [1.2, 1.1], "line-opacity": 0.96 } });
  }
  instance.addLayer({ id: "verdict-radius-fill", type: "fill", source: "verdict-radius", paint: { "fill-color": "#6d5bcc", "fill-opacity": 0.035 } });
  instance.addLayer({ id: "verdict-radius-outline", type: "line", source: "verdict-radius", paint: {
    "line-color": "#5b45bd", "line-width": 1.6, "line-dasharray": [2, 1.5], "line-opacity": 0.9,
  } });
  if (props.kind === "real-estate") {
    instance.addLayer({ id: "verdict-real-estate-fill", type: "fill", source: "verdict-real-estate-cells",
      paint: { "fill-color": ["get", "color"], "fill-opacity": 0.86 } });
    instance.addLayer({ id: "verdict-real-estate-cell-edge", type: "line", source: "verdict-real-estate-cells",
      paint: { "line-color": "#ffffff", "line-width": 0.7, "line-opacity": 0.92 } });
    for (const scope of ["nearby", "neighborhood-rest", "other-commune"] as const) {
      instance.addLayer({ id: `verdict-real-estate-${scope}`, type: "line", source: "verdict-real-estate-cells",
        filter: ["==", ["get", "scope"], scope], paint: { "line-color": scope === "nearby" ? "#4631b0" : scope === "neighborhood-rest" ? "#135d87" : "#26364a",
          "line-width": scope === "nearby" ? 1.5 : 1.05, "line-opacity": 0.9 } });
    }
    instance.addLayer({ id: "verdict-real-estate-selected-area", type: "line", source: "verdict-real-estate-selected",
      paint: { "line-color": "#28224d", "line-width": 2.8, "line-dasharray": [2, 1.1] } });
  }
  if (props.kind === "health-access") {
    instance.addLayer({ id: "verdict-health-access-casing", type: "line", source: "verdict-health-access",
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#ffffff", "line-width": 6, "line-opacity": 0.94 } });
    instance.addLayer({ id: "verdict-health-access-transit", type: "line", source: "verdict-health-access", filter: ["==", ["get", "mode"], "transit"],
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 3.5, "line-opacity": 0.96 } });
    instance.addLayer({ id: "verdict-health-access-walking", type: "line", source: "verdict-health-access", filter: ["==", ["get", "mode"], "walking"],
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 3.4,
        "line-dasharray": [1.2, 1.1], "line-opacity": 0.96 } });
  }
  if (props.kind === "employment-hubs") {
    instance.addLayer({ id: "verdict-employment-casing", type: "line", source: "verdict-employment-routes",
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#ffffff", "line-width": 5.8, "line-opacity": 0.92,
        "line-offset": ["get", "offset"] } });
    instance.addLayer({ id: "verdict-employment-transit", type: "line", source: "verdict-employment-routes",
      filter: ["==", ["get", "mode"], "transit"],
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 3.3, "line-opacity": 0.96,
        "line-offset": ["get", "offset"] } });
    instance.addLayer({ id: "verdict-employment-walking", type: "line", source: "verdict-employment-routes",
      filter: ["==", ["get", "mode"], "walking"],
      layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 3.1,
        "line-dasharray": [1.1, 1.2], "line-opacity": 0.96, "line-offset": ["get", "offset"] } });
  }
  instance.addLayer({ id: "verdict-transit-casing", type: "line", source: "verdict-transit-routes",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3.3, 15, 5.2], "line-opacity": 0.94 } });
  instance.addLayer({ id: "verdict-transit-routes", type: "line", source: "verdict-transit-routes",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.9, 15, 3.4], "line-opacity": 0.94 } });
  instance.addLayer({ id: "verdict-transit-station-dots", type: "circle", source: "verdict-transit-stations",
    paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 2.2, 15, 4],
      "circle-color": ["get", "color"], "circle-stroke-width": 1.2, "circle-stroke-color": "#fff" } });
  instance.addLayer({ id: "verdict-transit-station-labels", type: "symbol", source: "verdict-transit-stations", minzoom: 12.3,
    layout: { visibility: isLocalBus.value ? "none" : "visible", "text-field": ["get", "code"], "text-font": ["Open Sans Semibold", "Arial Unicode MS Regular"],
      "text-size": ["interpolate", ["linear"], ["zoom"], 12, 9, 15, 11], "text-offset": [0, 1.05],
      "text-anchor": "top", "text-allow-overlap": false, "text-ignore-placement": false, "symbol-sort-key": 1 },
    paint: { "text-color": ["get", "color"], "text-halo-color": "#fff", "text-halo-width": 2.2, "text-halo-blur": 0.4 } });
  instance.addLayer({ id: "verdict-origin-point", type: "circle", source: "verdict-origin", paint: {
    "circle-radius": 0, "circle-color": "#bd3c2f", "circle-stroke-width": 3, "circle-stroke-color": "#fff",
  } });
}

function fitMap(instance: MapLibreMap, greenSpaces: readonly GreeneryMapData[] = []): void {
  if (props.kind === "health-access" || props.kind === "employment-hubs" || props.kind === "real-estate") {
    const bounds = reportBounds();
    if (bounds) instance.fitBounds(toLngLatBounds(bounds), {
      padding: props.kind === "employment-hubs" ? 42 : 30,
      maxZoom: props.kind === "employment-hubs" ? 12.5 : props.kind === "real-estate" ? 15 : 15.5,
      duration: 0,
    });
    else if (originPoint.value) instance.setCenter([originPoint.value.lon, originPoint.value.lat]);
    return;
  }
  if (props.kind === "city-transit" || props.kind === "commerce" || props.kind === "greenery" || props.kind === "canopy") {
    const localCommerceViewport = props.kind === "commerce" && props.page.localCommerceFocus
      ? nearbyCommerceBounds()
      : undefined;
    const geometries: (Polygon | MultiPolygon)[] = props.kind === "greenery" || props.kind === "canopy"
      ? greenSpaces.map(space => space.mainBoundary ?? space.boundary)
      : props.context.areas.map(area => area.geometry);
    if ((props.kind === "greenery" || props.kind === "canopy") && originPoint.value && geometries.length) {
      geometries.push(createRadiusGeometry(originPoint.value, 100));
    }
    const geometryBounds = boundsForGeometries(geometries);
    const accessBounds = props.kind === "greenery" ? lineFeatureBounds(greenAccessRouteFeatures.value) : undefined;
    const bounds = localCommerceViewport ?? unionBounds(geometryBounds, accessBounds)
      ?? (originPoint.value ? boundsAroundPoint(originPoint.value, props.kind === "greenery" || props.kind === "canopy" ? 1_000 : 4_000) : props.context.network?.bounds);
    if (bounds) instance.fitBounds(toLngLatBounds(bounds), {
      padding: localCommerceViewport ? 16 : props.kind === "commerce" ? 24 : props.kind === "greenery" || props.kind === "canopy" ? 32 : 30,
      maxZoom: props.kind === "commerce" ? props.options.maps.commerceMaxZoom : props.kind === "city-transit" ? 13 : 15.5, duration: 0,
    });
    else if (originPoint.value) instance.setCenter([originPoint.value.lon, originPoint.value.lat]);
    return;
  }
  if (originPoint.value) {
    const bounds = boundsAroundPoint(originPoint.value, localMapRadius.value);
    instance.fitBounds(toLngLatBounds(bounds), { padding: 26, maxZoom: props.kind === "noise" ? 16.5 : 16, duration: 0 });
  }
}

function finishReady(): void {
  if (ready.value) return;
  ready.value = true;
  if (readyTimer) clearTimeout(readyTimer);
  resolveReady();
}

async function waitUntilReady(): Promise<void> {
  await readyPromise;
  await nextTick();
  if (typeof requestAnimationFrame === "function") {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }
  await nextTick();
  const image = host.value?.parentElement?.querySelector<HTMLImageElement>(".vr-map-image");
  if (image && typeof image.decode === "function") {
    try { await image.decode(); } catch { /* The map notice explains a failed image capture. */ }
  }
}

async function waitForSource(instance: MapLibreMap, sourceId: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!instance.isSourceLoaded(sourceId) && Date.now() < deadline && !localAbort.signal.aborted) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return instance.isSourceLoaded(sourceId);
}

async function waitForPaint(instance: MapLibreMap): Promise<void> {
  await new Promise<void>(resolve => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    };
    const timer = setTimeout(finish, 2_000);
    instance.once("render", finish);
    instance.triggerRepaint();
  });
}

async function renderMap(): Promise<void> {
  if (!host.value) return finishReady();
  let keepLiveMap = false;
  readyTimer = setTimeout(() => {
    unavailableMessage.value ||= t("nearbyStations.neighborhoodScore.pdfReport.mapUnavailable");
    localAbort.abort();
    finishReady();
  }, 60_000);

  try {
    setWorkerUrl(workerUrl);
    const instance = new MapLibreMap({
      container: host.value,
      center: originPoint.value ? [originPoint.value.lon, originPoint.value.lat] : [2.35, 48.86],
      zoom: 12,
      interactive: props.expandedHealth === true,
      attributionControl: false,
      canvasContextAttributes: { contextType: "webgl2", antialias: true, preserveDrawingBuffer: true },
    });
    if (!instance.getCanvas().getContext("webgl2")) throw new Error("WebGL2 unavailable");
    map.value = instance;
    const greenPromise = props.kind === "greenery" || props.kind === "canopy" ? loadGreenSpaces() : Promise.resolve([] as NamedGreenSpace[]);
    const directionsPromise = loadBusDirections();
    await new Promise<void>((resolve, reject) => {
      const onStyleLoad = () => resolve();
      instance.once("style.load", onStyleLoad);
      instance.setStyle(DEFAULT_NEXT_VECTOR_STYLE_URL, { transformStyle: (_previous, style) => normalizeMapLibreReferenceFilters(style) });
      localAbort.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
    const noisePromise = props.kind === "noise" ? loadNoiseImage().catch(() => undefined) : Promise.resolve(undefined);
    const [greenSpaces, noise] = await Promise.all([greenPromise, noisePromise, directionsPromise]);
    if (localAbort.signal.aborted) return finishReady();
    if (props.kind === "greenery" && !greenSpaces.length) {
      unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.greeneryUnavailable");
    }
    if (props.kind === "canopy") canopyDataReady.value = greenSpaces.some(space => Boolean(space.canopy));
    if (props.kind === "canopy" && !greenSpaces.some(space => Boolean(space.canopy))) {
      unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.canopyUnavailable");
    }
    if (props.kind === "real-estate" && !realEstateCellFeatures.value.features.length) {
      unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.realEstateNoMap");
    }
    if (props.kind === "employment-hubs" && !props.context.employmentHubs.some(hub => hub.status === "ready")) {
      unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.employmentHubUnavailable");
    }
    if (props.kind === "noise" && !noise) {
      unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.noiseUnavailable");
    }
    if (props.kind === "commerce") {
      const commerce = props.context.commerce;
      if (props.page.localCommerceFocus) {
        if (commerce?.nearby?.status !== "ready") unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.commerceUnavailable");
        else if (commerce.nearby.points.length === 0) unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.commerceNearbyEmpty");
      } else if (!commerce || commerce.status === "unavailable") {
        unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.commerceUnavailable");
      } else if (commerce.snapshot?.recordedTotal === 0) {
        unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.commerceEmpty");
      } else if (commerce.snapshot?.unmappedTotal) {
        unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.commercePartial", { count: commerce.snapshot.unmappedTotal });
      }
    }
    if (props.page.localCommerceFocus || props.page.transitGroup || props.kind === "canopy" || props.kind === "health-access" || props.kind === "greenery"
      || props.kind === "employment-hubs" || props.kind === "real-estate") {
      await nextTick();
      if (captionContent.value?.offsetHeight) measuredCaptionHeight.value = captionContent.value.offsetHeight + 17;
      await nextTick();
    }
    instance.resize();
    fitMap(instance, greenSpaces);
    addSourceAndLayers(instance, greenSpaces, noise);
    const idle = await new Promise<boolean>(resolve => {
      const abort = () => finish(false);
      const idleTimer = setTimeout(abort, 30_000);
      function finish(loaded: boolean): void {
        clearTimeout(idleTimer);
        localAbort.signal.removeEventListener("abort", abort);
        resolve(loaded);
      }
      localAbort.signal.addEventListener("abort", abort, { once: true });
      instance.once("idle", () => finish(true));
      instance.triggerRepaint();
    });
    if (localAbort.signal.aborted) return;
    if (!idle) unavailableMessage.value ||= t("nearbyStations.neighborhoodScore.pdfReport.mapUnavailable");
    if (noise && !(await waitForSource(instance, "verdict-noise-image", 15_000))) {
      unavailableMessage.value ||= t("nearbyStations.neighborhoodScore.pdfReport.noiseUnavailable");
    }
    await waitForPaint(instance);
    if (localAbort.signal.aborted) return;
    if (!props.expandedHealth) imageUrl.value = instance.getCanvas().toDataURL("image/png");
    positionRadiusArc(instance);
    if (props.kind === "health-access" || props.kind === "employment-hubs" || props.kind === "greenery") positionAccessMarkers(instance);
    positionMapLabels(instance, props.kind === "greenery" ? greenSpaces : []);
    if (props.kind === "commerce") positionCommerceMarkers(instance);
    if (props.expandedHealth) {
      const updateMarkers = () => {
        positionAccessMarkers(instance);
        positionMapLabels(instance, []);
      };
      instance.on("move", updateMarkers);
      instance.on("resize", updateMarkers);
      keepLiveMap = true;
      focusHealthAccess();
    }
  } catch {
    if (!localAbort.signal.aborted) unavailableMessage.value = t("nearbyStations.neighborhoodScore.pdfReport.mapUnavailable");
  } finally {
    if (!keepLiveMap) {
      map.value?.remove();
      map.value = undefined;
    }
    finishReady();
  }
}

function positionRadiusArc(instance: MapLibreMap): void {
  const origin = originPoint.value;
  if (!origin || !drawnRadiusMeters.value) return;
  const { clientWidth: width, clientHeight: height } = instance.getCanvas();
  const center = instance.project([origin.lon, origin.lat]);
  const path = createRadiusGeometry(origin, drawnRadiusMeters.value).coordinates[0]
    ?.map(([lon, lat]) => instance.project([lon!, lat!]))
    .filter(point => point.y < center.y)
    .sort((a, b) => a.x - b.x)
    .map((point, index) => [index ? "L" : "M", point.x.toFixed(1), (point.y - 4).toFixed(1)].join(" "))
    .join(" ");
  if (path) radiusArc.value = { viewBox: [0, 0, width, height].join(" "), path };
}

function positionMapLabels(instance: MapLibreMap, greenSpaces: readonly NamedGreenSpace[]): void {
  const { clientWidth: width, clientHeight: height } = instance.getCanvas();
  if (!width || !height) return;
  const origin = originPoint.value ? instance.project([originPoint.value.lon, originPoint.value.lat]) : { x: width / 2, y: height / 2 };
  const percent = (point: VerdictPdfMapPoint) => ({ x: 100 * point.x / width, y: 100 * point.y / height });
  markerPosition.value = percent(origin);
  const occupied = [{ ...origin, halfWidth: 23, halfHeight: 23 },
    ...accessPositions.value.map(pin => ({ x: pin.x, y: pin.y, halfWidth: 12, halfHeight: 12 }))];
  const stationObstacles: VerdictPdfLabelRect[] = (props.context.network?.stations ?? []).flatMap(station => {
    const point = instance.project([station.lon, station.lat]);
    if (point.x < 0 || point.y < 0 || point.x > width || point.y > height) return [];
    const hasIncludedLine = station.lineIds.some(lineId => {
      const line = props.context.network?.linesById.get(lineId);
      return line && includedMode(line.mode);
    });
    return hasIncludedLine ? [{ x: point.x - 8, y: point.y - 8, width: 16, height: 16 }] : [];
  });
  const placedCallouts: VerdictPdfLabelRect[] = [];
  const placeLabel = (anchor: VerdictPdfMapPoint, preferred: VerdictPdfMapPoint, halfWidth: number, halfHeight: number, maxDistance = Infinity): MapLabelPosition | undefined => {
    const clamp = (point: VerdictPdfMapPoint) => ({
      x: Math.max(halfWidth + 3, Math.min(width - halfWidth - 3, point.x)),
      y: Math.max(halfHeight + 3, Math.min(height - halfHeight - 3, point.y)),
    });
    const offsets = Array.from({ length: 17 }, (_, index) => index - 8);
    const seen = new Set<string>();
    const options = offsets.flatMap(x => offsets.map(y => clamp({
      x: preferred.x + x * (halfWidth + 8),
      y: preferred.y + y * (halfHeight + 7),
    }))).filter(point => {
      const key = `${point.x}:${point.y}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((a, b) => Math.hypot(a.x - preferred.x, a.y - preferred.y) - Math.hypot(b.x - preferred.x, b.y - preferred.y));
    const label = options.find(point => Math.hypot(point.x - anchor.x, point.y - anchor.y) <= maxDistance && occupied.every(other => Math.abs(point.x - other.x) >= halfWidth + other.halfWidth + 5
      || Math.abs(point.y - other.y) >= halfHeight + other.halfHeight + 5));
    if (!label) return undefined;
    occupied.push({ ...label, halfWidth, halfHeight });
    return {
      label: percent(label), anchor: percent(anchor),
      leaderLength: Math.hypot(label.x - anchor.x, label.y - anchor.y),
      leaderAngle: Math.atan2(label.y - anchor.y, label.x - anchor.x) * 180 / Math.PI,
    };
  };
  const projectedCallouts = mapCallouts.value.map(access => {
    const station = instance.project([access.station.lon, access.station.lat]);
    return { access, projected: projectVerdictPdfStation(station, origin, width, height) };
  });
  // Give stations outside the map first use of the narrow strip beside their edge anchors.
  projectedCallouts.sort((left, right) => Number(right.projected.outside) - Number(left.projected.outside));
  targetPositions.value = projectedCallouts.flatMap(({ access, projected }) => {
    const { anchor } = projected;
    const placement = placeVerdictPdfCallout(anchor, width, height, 160, 58,
      [...stationObstacles, ...placedCallouts, { x: origin.x - 23, y: origin.y - 23, width: 46, height: 46 }]);
    if (!placement) return [];
    placedCallouts.push(placement.rect);
    occupied.push({ x: placement.label.x, y: placement.label.y, halfWidth: 81, halfHeight: 30 });
    return [{ label: percent(placement.label), anchor: percent(anchor), leaderLength: placement.leaderLength,
      leaderAngle: Math.atan2(placement.label.y - anchor.y, placement.label.x - anchor.x) * 180 / Math.PI,
      outside: projected.outside, angle: projected.angle, access }];
  });
  const badgesByStop = new Map<string, { station: GlobalMapStation; entries: VerdictPdfTransitLegendEntry[] }>();
  for (const entry of isLocalBus.value ? transitLegend.value : []) {
    const station = localStops.value.get(entry.line.id)?.station;
    if (!station) continue;
    const stop = badgesByStop.get(station.id) ?? { station, entries: [] };
    stop.entries.push(entry);
    badgesByStop.set(station.id, stop);
  }
  busPositions.value = [...badgesByStop.values()].flatMap(({ station, entries }) => {
    const point = instance.project([station.lon, station.lat]);
    const { anchor } = projectVerdictPdfStation(point, origin, width, height);
    const halfWidth = Math.min(3, entries.length) * 18 + 4;
    const halfHeight = Math.ceil(entries.length / 3) * 12 + 4;
    const position = placeLabel(anchor, { x: anchor.x, y: anchor.y - halfHeight - 9 }, halfWidth, halfHeight);
    return position ? [{ ...position, name: station.name, entries }] : [];
  });
  parkPositions.value = greenSpaces.flatMap(space => {
    const point = space.name && verdictPdfGreenLabelPoint(space.mainBoundary ?? space.boundary);
    if (!point) return [];
    const anchor = instance.project([point.lon, point.lat]);
    const position = placeLabel(anchor, anchor, 77, 22);
    return position ? [{ ...position, name: space.name }] : [];
  });
  if (props.kind === "health-access") {
    const names = new Map(props.context.healthAccesses.map(access => [access.marker, access.name]));
    parkPositions.value = accessPositions.value.flatMap(pin => {
      const name = names.get(pin.marker);
      if (!name) return [];
      const position = placeLabel(pin, { x: pin.x, y: pin.y - 46 }, Math.min(76, 24 + name.length * 2), 24, 150);
      return position ? [{ ...position, name }] : [];
    });
  }
}

function positionCommerceMarkers(instance: MapLibreMap): void {
  const { clientWidth: width, clientHeight: height } = instance.getCanvas();
  const points = commercePoints.value;
  const available = props.page.localCommerceFocus ? nearbyCommerce.value?.status === "ready" : Boolean(commerceSnapshot.value);
  if (!available || !width || !height) {
    commercePositions.value = [];
    return;
  }
  type ScreenPlace = { place: { id: string }; worldX: number; worldY: number; order: number; point: typeof points[number] };
  const cellSize = points.length >= props.options.maps.commerceClusterVeryDensePointThreshold
    ? props.options.maps.commerceClusterVeryDenseCellPx
    : points.length >= props.options.maps.commerceClusterDensePointThreshold
      ? props.options.maps.commerceClusterDenseCellPx : props.options.maps.commerceClusterCellPx;
  const entries: ScreenPlace[] = [];
  for (const [order, point] of points.entries()) {
    const projected = instance.project([point.lon, point.lat]);
    if (projected.x < 0 || projected.y < 0 || projected.x > width || projected.y > height) continue;
    entries.push({ place: { id: point.id }, worldX: projected.x, worldY: projected.y, order, point });
  }
  const groups = clusterNearbyPlaceMarkers(entries, 1, cellSize, 5);
  commercePositions.value = groups.map(group => {
    const members = group.kind === "cluster" ? group.items : [group.item];
    const icons = new Map<string, { id: CityCommercePoint["iconId"]; color: string; count: number }>();
    for (const { point } of members) {
      const iconKey = `${point.iconId}:${point.color}`;
      const current = icons.get(iconKey);
      if (current) current.count += 1;
      else icons.set(iconKey, { id: point.iconId, color: point.color, count: 1 });
    }
    const allIcons = [...icons.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
    const rawX = group.kind === "place" ? group.item.worldX + group.offsetX : group.centerWorldX;
    const rawY = group.kind === "place" ? group.item.worldY + group.offsetY : group.centerWorldY;
    const x = Math.max(12, Math.min(width - 12, rawX));
    const y = Math.max(12, Math.min(height - 12, rawY));
    return {
      key: group.key,
      x: 100 * x / width,
      y: 100 * y / height,
      count: members.length,
      icons: allIcons.slice(0, 1).map(({ id, color }) => ({ id, color })),
    };
  });
}

function positionAccessMarkers(instance: MapLibreMap): void {
  const { clientWidth: width, clientHeight: height } = instance.getCanvas();
  if (!width || !height) { accessPositions.value = []; return; }
  const entries = props.kind === "health-access"
    ? props.context.healthAccesses.flatMap((access, index) => visibleHealthMarkers.value.has(access.marker)
      && Number.isFinite(access.lon) && Number.isFinite(access.lat)
      ? [{ key: `${access.id}:${access.mode}`, marker: access.marker, point: { lon: access.lon!, lat: access.lat! },
        color: healthAccessRouteColors[index % healthAccessRouteColors.length]! }]
      : [])
    : props.kind === "greenery"
      ? props.context.greenAccesses.flatMap((access, index) => access.point
        ? [{ key: access.id, marker: access.marker, point: access.point, color: healthAccessRouteColors[index % healthAccessRouteColors.length]! }]
        : [])
      : props.context.employmentHubs.flatMap((hub, index) => hub.destination
      ? [{ key: hub.id, marker: hub.marker, point: hub.destination, color: employmentRouteColors[index % employmentRouteColors.length]! }]
      : []);
  const repeated = new Map<string, number>();
  accessPositions.value = entries.flatMap(entry => {
    const point = instance.project([entry.point.lon, entry.point.lat]);
    if (point.x < -12 || point.y < -12 || point.x > width + 12 || point.y > height + 12) return [];
    const coordinate = `${entry.point.lon.toFixed(6)}:${entry.point.lat.toFixed(6)}`;
    const index = repeated.get(coordinate) ?? 0;
    repeated.set(coordinate, index + 1);
    const angle = (index * 137.5 - 90) * Math.PI / 180;
    const radius = index ? Math.min(20, 10 + index * 3) : 0;
    return [{ ...entry, x: Math.max(10, Math.min(width - 10, point.x + Math.cos(angle) * radius)),
      y: Math.max(10, Math.min(height - 10, point.y + Math.sin(angle) * radius)) }];
  });
}

function focusHealthAccess(): void {
  const instance = map.value;
  if (!props.expandedHealth || !instance) return;
  const access = props.context.healthAccesses.find(item => `${item.id}:${item.mode}` === props.selectedAccessKey);
  if (!access) return;
  const points = healthAccessRouteSegments(access).flatMap(segment => segment.points);
  const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 420;
  if (points.length > 1) {
    const bounds = new LngLatBounds();
    for (const point of points) bounds.extend([point.lon, point.lat]);
    const padding = Math.min(70, instance.getCanvas().clientHeight / 4, instance.getCanvas().clientWidth / 4);
    instance.fitBounds(bounds, { padding, maxZoom: 15.8, duration });
  } else if (access.lon !== undefined && access.lat !== undefined && Number.isFinite(access.lon) && Number.isFinite(access.lat)) {
    instance.easeTo({ center: [access.lon, access.lat], zoom: 15.8, duration });
  }
}

watch(() => props.selectedAccessKey, () => { if (ready.value) focusHealthAccess(); });
watch(visibleHealthRoutes, routes => {
  const instance = map.value;
  if (!props.expandedHealth || !instance) return;
  (instance.getSource("verdict-health-access") as GeoJSONSource | undefined)?.setData(routes);
  if (ready.value) {
    positionAccessMarkers(instance);
    positionMapLabels(instance, []);
  }
});

onMounted(() => {
  if (legendOnly.value) {
    if (isLocalBus.value) void loadBusDirections().finally(finishReady);
    else finishReady();
  } else void renderMap();
});
onBeforeUnmount(() => {
  localAbort.abort();
  finishReady();
  noiseColorizer.dispose();
  if (noiseImageUrl?.startsWith("blob:")) URL.revokeObjectURL(noiseImageUrl);
  map.value?.remove();
  map.value = undefined;
});

defineExpose({ waitUntilReady });
</script>

<template>
  <figure class="vr-map-figure" :class="{ 'vr-map-figure--legend': legendOnly, 'vr-map-figure--full-map': separateLegend,
    'vr-map-figure--local-commerce': !legendOnly && kind === 'commerce' && page.localCommerceFocus,
    'vr-map-figure--expanded-health': expandedHealth }"
    :role="expandedHealth ? 'group' : 'img'" :aria-label="ariaLabel" :data-verdict-map="kind"
    :style="{ '--caption-height': `${captionHeight}px`, '--legend-columns': legendColumns }">
    <div v-if="!legendOnly" ref="host" class="vr-map-canvas"
      :aria-hidden="!expandedHealth" />
    <img v-if="imageUrl && !legendOnly" class="vr-map-image" :src="imageUrl" alt="" />
    <div v-if="(imageUrl || (expandedHealth && ready && map)) && !legendOnly" class="vr-map-marker-area" :aria-hidden="!expandedHealth">
      <svg v-if="radiusArc" class="vr-map-radius-arc" :viewBox="radiusArc.viewBox" width="100%" height="100%">
        <defs><path :id="radiusPathId" :d="radiusArc.path" /></defs>
        <text fill="#35269b" stroke="#fff" stroke-width="3" paint-order="stroke" font-size="12" font-weight="800">
          <textPath :href="'#' + radiusPathId" startOffset="50%" text-anchor="middle">{{ t("nearbyStations.neighborhoodScore.pdfReport.radiusDistance", { distance: n(drawnRadiusMeters) }) }}</textPath>
        </text>
      </svg>
      <div v-if="kind === 'canopy' && canopyGauge?.percentage !== undefined" class="vr-map-canopy-gauge">
        <strong>{{ t(canopyGauge.reference.scope === "commune" ? "nearbyStations.neighborhoodScore.pdfReport.canopyGaugeCity" : "nearbyStations.neighborhoodScore.pdfReport.canopyGaugeLocal", { percentage: n(canopyGauge.percentage) }) }}</strong>
        <span><i :style="{ width: canopyGauge.percentage + '%' }" /></span>
      </div>
      <template v-if="kind === 'commerce'">
        <span v-for="marker in commercePositions" :key="marker.key" class="vr-map-commerce-marker"
          :class="{ 'vr-map-commerce-marker--group': marker.count > 1 }"
          :style="{ left: `${marker.x}%`, top: `${marker.y}%` }">
          <span class="vr-map-commerce-marker__icons">
            <component v-for="icon in marker.icons" :key="`${icon.id}:${icon.color}`"
              :is="PLACE_ICON_COMPONENTS[icon.id]" :size="marker.count === 1 ? 13 : 9" :color="icon.color" :stroke-width="2.2" />
          </span>
          <b v-if="marker.count > 1">{{ n(marker.count) }}</b>
        </span>
      </template>
      <template v-for="target in targetPositions" :key="`${target.access.station.name}:${target.access.minMinutes}`">
        <i class="vr-map-leader" :style="{ left: `${target.anchor.x}%`, top: `${target.anchor.y}%`,
          width: `${target.leaderLength}px`, transform: `rotate(${target.leaderAngle}deg)` }" />
        <b class="vr-map-target-pin" :class="{ 'vr-map-target-arrow': target.outside }"
          :style="{ left: `${target.anchor.x}%`, top: `${target.anchor.y}%`, transform: `translate(-50%, -50%) rotate(${target.angle}deg)` }">{{ target.outside ? "➜" : "•" }}</b>
        <span class="vr-map-target" :style="{ left: `${target.label.x}%`, top: `${target.label.y}%` }">
          <span class="vr-map-badges">
            <template v-for="line in target.access.lines" :key="line.id">
              <LineIconBadge v-if="legendEntry(line)" :line="transitLineIcon(legendEntry(line)!)"
                :class="{ 'vr-map-line-badge--wide': legendEntry(line)!.code.length >= 7 }" compact eager />
            </template>
          </span>
          <span>{{ target.access.station.name }}<small>{{ target.access.minMinutes }}<template v-if="target.access.maxMinutes !== target.access.minMinutes">–{{ target.access.maxMinutes }}</template> min</small></span>
        </span>
      </template>
      <template v-for="stop in busPositions" :key="stop.entries[0]?.line.id">
        <i class="vr-map-leader vr-map-leader--bus" :style="{ left: `${stop.anchor.x}%`, top: `${stop.anchor.y}%`,
          width: `${stop.leaderLength}px`, transform: `rotate(${stop.leaderAngle}deg)` }" />
        <span class="vr-map-bus-marker" :style="{ left: `${stop.label.x}%`, top: `${stop.label.y}%` }" :title="stop.name">
          <LineIconBadge v-for="entry in stop.entries" :key="entry.line.id" :data-bus-map-line="entry.line.id"
            :line="transitLineIcon(entry)" compact eager />
        </span>
      </template>
      <template v-for="(park, index) in parkPositions" :key="index">
        <i v-if="park.leaderLength > 5" class="vr-map-leader vr-map-leader--park" :style="{ left: `${park.anchor.x}%`, top: `${park.anchor.y}%`,
          width: `${park.leaderLength}px`, transform: `rotate(${park.leaderAngle}deg)` }" />
        <span class="vr-map-park-name" :style="{ left: `${park.label.x}%`, top: `${park.label.y}%` }">{{ park.name }}</span>
      </template>
      <component :is="expandedHealth ? 'button' : 'span'" v-for="pin in accessPositions" :key="pin.key" class="vr-map-access-pin"
        :type="expandedHealth ? 'button' : undefined"
        :aria-label="expandedHealth ? healthPinNames.get(pin.key) : undefined"
        :aria-pressed="expandedHealth ? selectedAccessKey === pin.key : undefined"
        :style="{ left: `${pin.x}px`, top: `${pin.y}px`, background: pin.color }"
        @click="expandedHealth && emit('selectAccess', pin.key)">{{ pin.marker }}</component>
      <span v-if="context.origin" class="vr-map-origin" :style="{ left: `${markerPosition.x}%`, top: `${markerPosition.y}%` }"><component :is="originIcon" :size="22" /></span>
    </div>
    <div v-else-if="!legendOnly && !ready" class="vr-map-loading">{{ t("nearbyStations.neighborhoodScore.pdfReport.mapPreparing") }}</div>
    <div v-if="unavailableMessage && !legendOnly" class="vr-map-notice">{{ unavailableMessage }}</div>
    <figcaption class="vr-map-caption">
      <div ref="captionContent" class="vr-map-caption-content">
      <span class="vr-map-attribution">{{ t("nearbyStations.neighborhoodScore.pdfReport.mapAttribution") }}<span v-if="kind === 'noise'"> · {{ t("nearbyStations.neighborhoodScore.pdfReport.noiseAttribution") }}</span></span>
      <div v-if="kind === 'commerce'" class="vr-map-commerce-legend">
        <strong>{{ commerceSummary }}</strong>
        <p v-if="separateLegend && !legendOnly" class="vr-map-legend-hint">{{ t("nearbyStations.neighborhoodScore.pdfReport.commerceLegendOnNextPage") }}</p>
        <template v-if="page.localCommerceFocus">
          <small v-if="nearbyCommerce?.status === 'ready'">
            {{ t("nearbyStations.neighborhoodScore.pdfReport.commerceNearbyEstimatedCount", {
              count: n(nearbyCommerce.routedCount), estimated: n(nearbyCommerce.estimatedCount),
            }) }}
          </small>
          <small>{{ t("nearbyStations.neighborhoodScore.pdfReport.commerceNearbyMethod") }}</small>
          <small>{{ t("nearbyStations.neighborhoodScore.pdfReport.commerceNearbyCoverage") }}</small>
        </template>
        <div v-if="legendOnly && page.localCommerceFocus" class="vr-map-commerce-bands" :aria-label="t('nearbyStations.neighborhoodScore.pdfReport.commerceLegend')">
          <section v-for="band in commerceBandSections" :key="band.minutes" class="vr-map-commerce-band">
            <h3>{{ commerceBandLabel(band.minutes) }} <span>· {{ n(band.total) }}</span></h3>
            <p v-if="!band.points.length" class="vr-map-commerce-empty">
              {{ t("nearbyStations.neighborhoodScore.pdfReport.commerceBandEmpty") }}
            </p>
            <div v-else class="vr-map-commerce-legend__items">
              <span v-for="point in band.points" :key="point.id" class="vr-map-commerce-legend__item">
                <component :is="PLACE_ICON_COMPONENTS[point.iconId]" :size="17" :color="point.color" :stroke-width="2.2" />
                <span><strong>{{ point.name || t("nearbyStations.neighborhoodScore.pdfReport.commerceUnnamed") }}</strong><small>{{ t(point.typeKey) }}</small></span>
                <b>{{ point.estimated ? "≈ " : "" }}{{ t("nearbyStations.travel.minutes", { minutes: Math.ceil(point.walkingSeconds / 60) }) }}</b>
              </span>
            </div>
          </section>
        </div>
        <div v-else-if="commerceSnapshot && options.sections.commerceLegend && !separateLegend" class="vr-map-commerce-legend__items">
          <span v-for="category in commerceLegend" :key="category.id" class="vr-map-commerce-legend__item">
            <component :is="PLACE_ICON_COMPONENTS[category.iconId]" :size="14" :color="category.color" :stroke-width="2.2" />
            <span>{{ t(category.labelKey) }}</span><b>{{ n(category.count) }}</b>
          </span>
        </div>
        <small v-if="commerceSnapshot?.unmappedTotal && !props.page.localCommerceFocus">{{ t("nearbyStations.neighborhoodScore.pdfReport.commercePartial", { count: commerceSnapshot.unmappedTotal }) }}</small>
        <small v-if="commerceSnapshot">{{ commerceSnapshot.dataset.attribution }} · {{ commerceSnapshot.dataset.license }}</small>
      </div>
      <div v-if="kind === 'canopy'" class="vr-map-canopy-caption">
        <strong>{{ t("nearbyStations.neighborhoodScore.pdfReport.canopyLegend") }}</strong>
        <small v-if="canopyDataReady === true">{{ t("nearbyStations.neighborhoodScore.pdfReport.canopyGeometryReady") }}</small>
        <small v-else-if="canopyDataReady === false">{{ t("nearbyStations.neighborhoodScore.pdfReport.canopyUnavailable") }}</small>
        <small v-if="!context.canopyReferences.length">{{ t("nearbyStations.neighborhoodScore.pdfReport.canopyUnavailable") }}</small>
        <small v-for="(reference, index) in context.canopyReferences" :key="`${reference.reference.scope}:${index}`">
          <a v-if="reference.sourceUrl" :href="reference.sourceUrl" target="_blank" rel="noreferrer">{{ reference.sourceName }}</a>
          <template v-else>{{ reference.sourceName }}</template>
          · {{ reference.period ?? t("nearbyStations.neighborhoodScore.pdfReport.canopyPeriodUnavailable") }}
          <template v-if="reference.name"> · {{ reference.name }}</template>
          <template v-if="reference.percentage !== undefined"> · {{ n(reference.percentage) }} %</template>
        </small>
      </div>
      <div v-if="kind === 'greenery' || kind === 'health-access'" class="vr-map-access-caption">
        <strong v-if="kind === 'greenery'" class="vr-map-legend"><i class="vr-map-legend__green" />{{ t("nearbyStations.neighborhoodScore.pdfReport.greeneryLegend") }} · {{ n(context.greenAccesses.length) }}</strong>
        <strong v-else>{{ t("nearbyStations.neighborhoodScore.pdfReport.healthAccessMap") }} · {{ n(context.healthAccesses.length) }}</strong>
        <div v-for="access in localTransitAccessLegend" :key="access.marker" class="vr-map-hub-key">
          <i :style="{ background: healthAccessRouteColors[(access.marker - 1) % healthAccessRouteColors.length] }">{{ access.marker }}</i>
          <div>{{ access.name }}
            <MiniTravelDisplay v-if="access.journey" :journey="access.journey" compact-pdf hide-transit-duration />
          </div>
        </div>
        <small>{{ t("nearbyStations.neighborhoodScore.pdfReport.mapNumbersMatchDetails") }}</small>
        <template v-if="kind === 'health-access'">
          <small v-if="context.healthAccesses.some(access => !Number.isFinite(access.lon) || !Number.isFinite(access.lat))">{{ t("nearbyStations.neighborhoodScore.pdfReport.healthAccessCoordinatesUnavailable") }}</small>
          <small v-if="context.healthAccesses.some(access => access.journey || access.walkingRoute) && !healthRouteFeatures.features.length">{{ t("nearbyStations.neighborhoodScore.pdfReport.healthAccessTraceUnavailable") }}</small>
        </template>
      </div>
      <div v-else-if="kind === 'employment-hubs'" class="vr-map-access-caption">
        <strong>{{ t("nearbyStations.neighborhoodScore.pdfReport.employmentHubMap") }} · {{ n(context.employmentHubs.length) }}</strong>
        <div v-for="(hub, index) in context.employmentHubs" :key="hub.id" class="vr-map-hub-key">
          <i :style="{ background: employmentRouteColors[index % employmentRouteColors.length] }">{{ hub.marker }}</i>
          <div>{{ hub.name }}
            <MiniTravelDisplay v-if="hub.journey" :journey="hub.journey" compact-pdf hide-transit-duration />
            <small v-if="hub.status === 'unavailable'"> · {{ hub.reason || t("nearbyStations.neighborhoodScore.pdfReport.employmentHubUnavailable") }}</small>
            <small v-else-if="!employmentRouteFeatures.features.some(feature => feature.properties?.id === hub.id)"> · {{ t("nearbyStations.neighborhoodScore.pdfReport.employmentHubRouteUnavailable") }}</small>
            <small v-if="employmentGeometryNotes.get(hub.id)?.missing"> · {{ t("nearbyStations.neighborhoodScore.pdfReport.employmentHubMissingSegments", { count: n(employmentGeometryNotes.get(hub.id)!.missing) }) }}</small>
          </div>
        </div>
        <small>{{ t("nearbyStations.neighborhoodScore.pdfReport.employmentHubGeometryLegend") }}</small>
      </div>
      <div v-else-if="kind === 'real-estate'" class="vr-map-access-caption vr-map-estate-caption">
        <strong>{{ t("nearbyStations.neighborhoodScore.pdfReport.realEstateGlobalMedian") }}</strong>
        <small>{{ context.realEstate?.cityName ?? context.city }} · {{ context.realEstate?.referencePeriod ?? t("nearbyStations.neighborhoodScore.pdfReport.realEstateNoMap") }}</small>
        <div v-if="realEstatePriceBands.length" class="vr-map-estate-bands">
          <span v-for="(band, index) in realEstatePriceBands" :key="index"><i :style="{ background: band.color }" />{{ t("nearbyStations.neighborhoodScore.pdfReport.realEstatePriceBand", { min: n(Math.round(band.min)), max: n(Math.round(band.max)) }) }}</span>
        </div>
        <div class="vr-map-estate-scopes">
          <span>{{ t("nearbyStations.neighborhoodScore.pdfReport.realEstateScopeLocal", { radius: n(context.realEstate?.localRadiusMeters ?? 500) }) }}</span>
          <span>{{ t("nearbyStations.neighborhoodScore.pdfReport.realEstateScopeIris") }}</span>
          <span>{{ t("nearbyStations.neighborhoodScore.pdfReport.realEstateScopeCity") }}</span>
        </div>
        <small>{{ t("nearbyStations.neighborhoodScore.pdfReport.realEstateNoPublishedCell") }}</small>
        <small>{{ context.realEstate?.source?.attribution ?? t("nearbyStations.neighborhoodScore.pdfReport.realEstateSource") }} · {{ context.realEstate?.source?.license }}</small>
      </div>
      <span v-else-if="kind === 'noise'" class="vr-map-legend">
        <i class="vr-map-legend__low" />{{ t("nearbyStations.noiseZonesLevel1") }}
        <i class="vr-map-legend__medium" />{{ t("nearbyStations.noiseZonesLevel2") }}
        <i class="vr-map-legend__high" />{{ t("nearbyStations.noiseZonesLevel3") }}
      </span>
      <div v-else-if="page.transitGroup === 'rail'" class="vr-map-legend vr-map-legend--rail">
        <span v-if="modeSummary" class="vr-map-mode-summary">{{ modeSummary }}</span>
        <section v-for="block in heavyLegend" :key="block.title" class="vr-map-rail-block" :class="{ 'vr-map-rail-block--local': block.local }">
          <h3>{{ block.title }}</h3>
          <p v-if="!block.stations.length" class="vr-map-rail-empty">{{ t("nearbyStations.neighborhoodScore.pdfReport.railLegendEmpty") }}</p>
          <div v-else class="vr-map-rail-grid">
            <div v-for="group in block.stations" :key="`${group.station.name}:${group.minMinutes}`" class="vr-map-rail-station">
              <strong>{{ group.station.name }}</strong>
              <div v-for="(route, index) in group.routes" :key="index" class="vr-map-rail-route">
                <span class="vr-map-badges">
                  <template v-for="line in route.lines" :key="line.id">
                    <LineIconBadge v-if="legendEntry(line)" :line="transitLineIcon(legendEntry(line)!)"
                      :class="{ 'vr-map-line-badge--wide': legendEntry(line)!.code.length >= 7 }" compact eager />
                  </template>
                </span>
                <small>{{ formatAccess(route.minutes, "", route.via, route.estimated).replace(/ · $/u, "") }}</small>
              </div>
            </div>
          </div>
        </section>
      </div>
      <div v-else-if="page.transitGroup === 'bus' && separateLegend && !legendOnly" class="vr-map-legend-hint">
        <span v-if="modeSummary" class="vr-map-mode-summary vr-map-legend-hint__summary">{{ modeSummary }}</span>
        <span>{{ t("nearbyStations.neighborhoodScore.pdfReport.localBusLegendOnNextPage") }}</span>
      </div>
      <div v-else-if="options.sections.transitLegend && transitLegend.length" class="vr-map-legend vr-map-legend--transit">
        <span class="vr-map-mode-summary">{{ modeSummary }}</span>
        <div v-for="entry in transitLegend" :key="entry.line.id" class="vr-map-bus-row" :data-walking-minutes="busMinutes(entry)">
          <LineIconBadge :line="transitLineIcon(entry)" compact eager />
          <div class="vr-map-bus-details">
            <strong>{{ busWalk(entry).station || entry.code }}</strong>
            <span class="vr-map-bus-walk">{{ busWalkLabel(entry) }}</span>
            <span v-if="busDirections.get(entry.line.id)?.length" class="vr-map-bus-termini">
              {{ t("nearbyStations.neighborhoodScore.pdfReport.busDirection", { stops: busDirections.get(entry.line.id)!.join(" · ") }) }}
            </span>
            <span v-else class="vr-map-bus-termini">{{ t("nearbyStations.neighborhoodScore.pdfReport.busDirectionUnavailable") }}</span>
          </div>
        </div>
      </div>
      </div>
    </figcaption>
  </figure>
</template>

<style scoped>
.vr-map-figure { position: relative; display: flex; flex: 1 1 auto; flex-direction: column; min-height: 280px; margin: 0; overflow: hidden; border: 1px solid #d6dbe3; border-radius: 10px; background: #edf0f3; }
.vr-map-figure--expanded-health { height: 100%; min-height: 0; border-radius: 0; }
.vr-map-figure--expanded-health button.vr-map-access-pin {
  box-sizing: border-box;
  min-height: 0;
  min-width: 0;
  padding: 0;
  line-height: 1;
  pointer-events: auto;
  cursor: pointer;
  transform: none;
  translate: -50% -50%;
  transition: none;
}
.vr-map-figure--expanded-health button.vr-map-access-pin:hover:not(:disabled) {
  color: #fff;
  box-shadow: 0 0 0 2px #fff, 0 1px 5px #14203399;
}
.vr-map-figure--expanded-health button.vr-map-access-pin[aria-pressed="true"] { z-index: 4; outline: 2px solid #16294d; outline-offset: 2px; }
.vr-map-figure--full-map .vr-map-caption { justify-content: space-between; height: var(--caption-height); }
.vr-map-figure.vr-map-figure--local-commerce { flex: 0 1 auto; }
.vr-map-figure--local-commerce .vr-map-canvas { position: relative; inset: auto; height: auto; aspect-ratio: 1; }
.vr-map-figure--local-commerce .vr-map-caption { position: relative; }
.vr-map-figure--legend { background: #fff; }
.vr-map-figure--legend .vr-map-caption { position: static; flex: 1 1 auto; height: auto; min-height: 0; align-content: flex-start; align-items: flex-start; overflow: hidden; padding: 14px 18px; }
.vr-map-figure--legend .vr-map-caption-content { display: grid; flex: 1 1 auto; grid-template-rows: auto minmax(0, 1fr); align-items: start; gap: 10px; min-height: 0; }
.vr-map-canvas, .vr-map-image { position: absolute; inset: 0 0 var(--caption-height); width: 100%; height: calc(100% - var(--caption-height)); }
.vr-map-canvas { visibility: hidden; pointer-events: none; }
.vr-map-figure--expanded-health .vr-map-canvas { visibility: visible; pointer-events: auto; }
.vr-map-image { display: block; object-fit: cover; }
.vr-map-loading { position: absolute; inset: 0 0 var(--caption-height); display: grid; place-items: center; color: #4f5573; font-size: 12px; font-weight: 700; }
.vr-map-caption { position: absolute; right: 0; bottom: 0; left: 0; display: flex; height: var(--caption-height); flex-wrap: wrap; align-content: center; align-items: center; justify-content: flex-start; gap: 3px 8px; padding: 8px 12px; border-top: 1px solid #e1e4e9; background: #fff; color: #4f5573; font-size: 9px; line-height: 1.2; }
.vr-map-caption-content { display: flex; flex-wrap: wrap; align-items: center; width: 100%; gap: 4px 8px; }
.vr-map-attribution { white-space: nowrap; color: #586378; }
.vr-map-commerce-legend { display: grid; width: 100%; gap: 4px; color: #30364a; }
.vr-map-canopy-caption { display: grid; width: 100%; gap: 3px; color: #30364a; }
.vr-map-canopy-caption strong { color: #24583a; font-size: 10px; }
.vr-map-canopy-caption small { color: #586378; }
.vr-map-commerce-legend > strong { font-size: 10px; }
.vr-map-commerce-legend__items { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px 8px; }
.vr-map-commerce-legend__item { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; align-items: center; gap: 4px; min-width: 0; }
.vr-map-commerce-legend__item span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vr-map-commerce-legend__item b { font-variant-numeric: tabular-nums; }
.vr-map-commerce-legend small { color: #6a5262; }
.vr-map-commerce-bands { display: grid; align-content: start; gap: 8px; min-height: 0; }
.vr-map-commerce-band .vr-map-commerce-legend__item > span { white-space: normal; overflow-wrap: anywhere; }
.vr-map-commerce-band .vr-map-commerce-legend__item small { display: block; color: #46566b; }
.vr-map-commerce-band .vr-map-commerce-legend__item b { white-space: nowrap; }
.vr-map-commerce-band { min-width: 0; padding: 7px 9px; border: 1px solid #e0e5ec; border-radius: 7px; background: #fafbfc; }
.vr-map-commerce-band h3 { margin: 0 0 5px; color: #15213a; font-size: 12px; line-height: 1.2; }
.vr-map-commerce-band h3 span { color: #4b5567; font-weight: 650; font-variant-numeric: tabular-nums; }
.vr-map-commerce-band .vr-map-commerce-legend__items { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px 10px; }
.vr-map-commerce-empty { margin: 3px 0; color: #5d6677; font-size: 10px; }
.vr-map-legend-hint { color: #372991; font-size: 11px; font-weight: 700; }
.vr-map-legend-hint__summary { color: #30364a; }
.vr-map-figure:not(.vr-map-figure--legend) .vr-map-legend-hint { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
.vr-map-figure--legend .vr-map-commerce-legend { align-content: start; gap: 10px; }
.vr-map-figure--legend .vr-map-commerce-legend > strong { font-size: 15px; }
.vr-map-figure--legend .vr-map-commerce-legend__items { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px 16px; }
.vr-map-figure--legend .vr-map-commerce-legend__item { grid-template-columns: 22px minmax(0, 1fr) auto; gap: 7px; padding: 5px 7px; border: 1px solid #e5e7eb; border-radius: 7px; background: #fafbfc; font-size: 11px; }
.vr-map-figure--legend .vr-map-commerce-legend__item span { white-space: normal; }
.vr-map-legend { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; font-weight: 700; }
.vr-map-legend--transit { width: 100%; display: grid; grid-template-columns: repeat(var(--legend-columns), minmax(0, 1fr)); gap: 4px 8px; }
.vr-map-figure--legend .vr-map-legend--transit { align-content: start; align-items: start; gap: 8px 12px; }
.vr-map-figure--legend .vr-map-bus-row { min-height: 43px; padding: 6px 8px; border: 1px solid #e1e6ed; background: #f8fafc; }
.vr-map-bus-row { display: flex; align-items: flex-start; gap: 8px; min-width: 0; padding: 7px 8px; border-radius: 6px; background: #f1f4f8; }
.vr-map-bus-row :deep(.line-icon-badge) { height: 24px; width: 44px; min-width: 44px; justify-content: center; }
.vr-map-bus-row :deep(img) { width: 42px; height: 23px; object-fit: contain; }
.vr-map-bus-details { display: grid; align-content: start; gap: 2px; min-width: 0; }
.vr-map-bus-details strong { font-size: 12px; color: #14213d; }
.vr-map-bus-walk { font-size: 11px; font-weight: 700; color: #372991; }
.vr-map-bus-termini { font-size: 10.5px; font-weight: 500; line-height: 1.25; overflow-wrap: anywhere; }
.vr-map-legend i { display: inline-block; width: 12px; height: 7px; border-radius: 3px; }
.vr-map-legend__green { background: #22a362; }
.vr-map-legend__low { background: #22c55e; }
.vr-map-legend__medium { background: #facc15; }
.vr-map-legend__high { background: #ef4444; }
.vr-map-notice { position: absolute; z-index: 2; top: 12px; left: 50%; max-width: calc(100% - 24px); padding: 7px 10px; transform: translateX(-50%); border: 1px solid #f2d6a8; border-radius: 7px; background: #fff8ea; color: #633d1c; box-shadow: 0 2px 9px #28233a20; font-size: 10px; font-weight: 650; text-align: center; }
@media (max-width: 520px) {
  .vr-map-figure { min-height: 235px; border-radius: 7px; }
  .vr-map-caption { justify-content: flex-start; font-size: 8px; }
  .vr-map-attribution { white-space: normal; }
}
.vr-map-legend--rail { display: grid; width: 100%; gap: 7px; }
.vr-map-rail-block { padding: 6px 10px 8px; background: #f2f4f8; border-radius: 7px; }
.vr-map-rail-block--local { background: #ebe8fa; }
.vr-map-rail-block h3 { margin: 0 0 5px; color: #191b40; font-size: 19px; font-weight: 800; line-height: 1.15; letter-spacing: -0.025em; }
.vr-map-rail-empty { margin: 3px 0 0; font-size: 10px; font-weight: 400; }
.vr-map-rail-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px 12px; }
.vr-map-rail-station { min-width: 0; padding: 4px 7px; border-radius: 4px; background: #fff; }
.vr-map-rail-station strong { display: block; font-size: 11px; line-height: 15px; }
.vr-map-rail-route { display: flex; align-items: center; gap: 6px; min-height: 21px; }
.vr-map-rail-route small { font-size: 10px; line-height: 1.2; font-weight: 400; }
.vr-map-rail-route .vr-map-badges { max-width: 128px; }
.vr-map-rail-route :deep(.line-icon-badge) { min-width: 32px; width: 32px; height: 20px; justify-content: center; }
.vr-map-rail-route :deep(img) { width: 30px; height: 19px; object-fit: contain; }
.vr-map-rail-route :deep(.line-icon-badge__fallback) { max-width: 32px; height: 18px; }
.vr-map-rail-route :deep(.line-icon-badge__label) { font-size: 10px; padding: 0 2px; }
.vr-map-mode-summary { grid-column: 1 / -1; font-size: 9px; }
.vr-map-bus-marker { position: absolute; z-index: 2; transform: translate(-50%, -50%); display: grid; grid-template-columns: repeat(3, max-content); grid-auto-flow: row; gap: 2px; padding: 3px; background: #fff; border: 1px solid #a2afc1; border-radius: 5px; }
.vr-map-bus-marker :deep(.line-icon-badge) { width: 33px; min-width: 33px; height: 21px; justify-content: center; }
.vr-map-bus-marker :deep(img) { width: 32px; height: 20px; object-fit: contain; }
.vr-map-bus-marker :deep(.line-icon-badge__fallback) { max-width: 33px; height: 18px; }
.vr-map-bus-marker :deep(.line-icon-badge__label) { font-size: 10px; padding: 0 2px; }
.vr-map-leader--bus { background-color: #3f526a; }
.vr-map-marker-area { position: absolute; inset: 0 0 var(--caption-height); pointer-events: none; }
.vr-map-radius-arc { position: absolute; inset: 0; z-index: 4; }
.vr-map-canopy-gauge { position: absolute; right: 12px; bottom: 12px; z-index: 4; padding: 8px 11px; background: #fff; color: #14532d; border: 1px solid #82a994; border-radius: 6px; font-size: 11px; }
.vr-map-canopy-gauge span, .vr-map-canopy-gauge i { display: block; height: 6px; border-radius: 4px; }
.vr-map-canopy-gauge span { margin-top: 5px; background: #e8f4ec; overflow: hidden; }
.vr-map-canopy-gauge i { background: linear-gradient(90deg, #8ac7a1, #13733c); }
.vr-map-origin { position: absolute; z-index: 3; transform: translate(-50%, -50%); display: grid; place-items: center; width: 34px; height: 34px; color: #fff; background: #bd3c2f; border: 3px solid #fff; border-radius: 50%; box-shadow: 0 2px 5px #0004; }
.vr-map-commerce-marker { position: absolute; z-index: 2; transform: translate(-50%, -50%); display: flex; align-items: center; justify-content: center; min-width: 23px; min-height: 23px; padding: 2px; border: 1px solid #fff; border-radius: 50%; background: #fff; box-shadow: 0 1px 4px #15223555; }
.vr-map-commerce-marker--group { gap: 2px; min-width: 30px; min-height: 24px; padding: 2px 4px; border-color: #334155; border-radius: 10px; }
.vr-map-commerce-marker__icons { display: flex; align-items: center; justify-content: center; gap: 1px; }
.vr-map-commerce-marker b { position: absolute; top: -7px; right: -8px; min-width: 13px; height: 13px; padding-inline: 2px; border-radius: 8px; color: #fff; background: #26364a; font-size: 7px; line-height: 13px; text-align: center; font-variant-numeric: tabular-nums; }
.vr-map-target { position: absolute; z-index: 1; transform: translate(-50%, -50%); display: flex; align-items: center; gap: 4px; padding: 4px 6px; width: 160px; max-width: 160px; box-sizing: border-box; background: #fff; border: 1px solid #5146ff; border-radius: 7px; box-shadow: 0 2px 6px #0003; font-size: 10px; color: #202342; }
.vr-map-target > span { min-width: 0; overflow-wrap: break-word; }
.vr-map-target small { display: block; font-size: 9px; }
.vr-map-target :deep(.line-icon-badge) { flex: 0 0 32px; min-width: 32px; height: 26px; }
.vr-map-target :deep(img) { width: 30px; height: 24px; object-fit: contain; }
.vr-map-target :deep(.line-icon-badge.vr-map-line-badge--wide),
.vr-map-rail-route :deep(.line-icon-badge.vr-map-line-badge--wide) { flex-basis: 72px; min-width: 72px; width: 72px; }
.vr-map-target :deep(.line-icon-badge.vr-map-line-badge--wide img),
.vr-map-rail-route :deep(.line-icon-badge.vr-map-line-badge--wide img) { width: 70px; max-width: 70px; }
.vr-map-target :deep(.line-icon-badge.vr-map-line-badge--wide .line-icon-badge__fallback),
.vr-map-rail-route :deep(.line-icon-badge.vr-map-line-badge--wide .line-icon-badge__fallback) { max-width: 72px; }
.vr-map-target :deep(.line-icon-badge.vr-map-line-badge--wide .line-icon-badge__label),
.vr-map-rail-route :deep(.line-icon-badge.vr-map-line-badge--wide .line-icon-badge__label) { font-size: 9px; min-width: 66px; padding: 0 3px; }
.vr-map-badges { display: inline-flex; flex-wrap: wrap; align-items: center; flex: 0 0 auto; max-width: 150px; }
.vr-map-target .vr-map-badges { max-width: 76px; }
.vr-map-target-pin { position: absolute; z-index: 2; display: grid; place-items: center; width: 17px; height: 17px; line-height: 1; border: 1px solid #5146ff; border-radius: 50%; color: #5146ff; background: #fff; font-size: 16px; }
.vr-map-target-arrow { width: 21px; height: 21px; font-size: 15px; }
.vr-map-leader { position: absolute; height: 1px; background-color: #5146ff; transform-origin: 0 50%; }
.vr-map-leader--park { background-color: #17603e; }
.vr-map-park-name { position: absolute; z-index: 1; transform: translate(-50%, -50%); box-sizing: border-box; max-width: 150px; padding: 4px 6px; border: 1px solid #87ae99; border-radius: 4px; color: #104a31; background: #f4fff8; font-size: 11px; line-height: 1.2; font-weight: 800; text-align: center; }
.vr-map-access-pin { position: absolute; z-index: 3; transform: translate(-50%, -50%); display: grid; place-items: center; width: 23px; height: 23px; border: 2px solid #fff; border-radius: 50%; color: #fff; box-shadow: 0 1px 5px #14203399; font-size: 10px; font-weight: 850; font-variant-numeric: tabular-nums; }
.vr-map-access-caption { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 3px 8px; width: 100%; color: #374151; }
.vr-map-access-caption > strong, .vr-map-access-caption > small { grid-column: 1 / -1; }
.vr-map-access-caption > strong { color: #25264a; font-size: 10px; }
.vr-map-access-caption > small { color: #586378; }
.vr-map-hub-key { display: flex; align-items: center; gap: 5px; min-width: 0; font-size: 9px; }
.vr-map-hub-key > i { display: grid; place-items: center; flex: none; width: 16px; height: 16px; border-radius: 50%; color: #fff; font-size: 8px; font-style: normal; font-weight: 800; }
.vr-map-hub-key > div { overflow-wrap: anywhere; }
.vr-map-hub-key small { display: block; color: #596277; }
.vr-map-estate-caption { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.vr-map-estate-bands { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px 6px; }
.vr-map-estate-bands span { display: flex; align-items: center; gap: 4px; min-width: 0; font-size: 8px; }
.vr-map-estate-bands i { flex: none; width: 9px; height: 9px; border: 1px solid #5558; border-radius: 2px; }
.vr-map-estate-scopes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; grid-column: 1 / -1; font-size: 8px; }
.vr-map-estate-scopes span { border-top: 2px solid #4631b0; padding-top: 2px; }
.vr-map-estate-scopes span:nth-child(2) { border-color: #135d87; }
.vr-map-estate-scopes span:nth-child(3) { border-color: #26364a; }

</style>
