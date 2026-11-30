<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { LngLatBounds, Map as MapLibreMap, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { ChevronLeft, ChevronRight, Gamepad2 } from "lucide-vue-next";
import type { GreenPoint } from "../../../shared/natureInCity";
import { useI18n, type TranslationKey } from "../../i18n";
import type { GlobalMapPath } from "../transport-map/contracts/manifest";
import type { TransportMapNetwork } from "../transport-map/contracts/network";
import MiniTravelDisplay from "./MiniTravelDisplay.vue";
import VerdictPanel from "./VerdictPanel.vue";
import { createPreviewTransitPathResolver, journeyPreviewRow } from "./neighborhood/journeyPreview";
import {
  type LeisureAccessPoint, type LeisureArea, type LeisureHub, type LeisureTransit, type LeisureWalk,
} from "./neighborhood/criteria/leisureHubs";

type LeisurePanelTransit = LeisureTransit | { status: "unmeasured" };
interface LeisurePanelPlace {
  hub: LeisureHub;
  distanceMeters: number;
  accesses: readonly LeisureAccessPoint[];
  transit: LeisurePanelTransit;
  walk?: LeisureWalk;
}

const props = defineProps<{
  places: readonly LeisurePanelPlace[];
  origin?: GreenPoint;
  originLabel?: string;
  originIcon?: string;
  originColor?: string;
  network?: TransportMapNetwork;
  paths?: readonly GlobalMapPath[];
  focus?: string;
}>();
const emit = defineEmits<{
  "update:focus": [focus: string | undefined];
  "additional-open": [open: boolean];
  prepare: [id: string];
}>();
const { n, t } = useI18n();
const key = "nearbyStations.neighborhoodScore.leisureHubs" as const;
const message = (suffix: string): TranslationKey => (key + "." + suffix) as TranslationKey;
const places = computed(() => props.places);
const open = ref(false);
const selectedId = ref<string>();
const hoveredId = ref<string>();
const search = ref("");
const showFurtherAwayPlacesExceptImportantOnes = ref(false);
const mapHost = ref<HTMLElement>();
const mapStatus = ref<"loading" | "ready" | "unavailable">("loading");
const baseUnavailable = ref(false);
const noCoordinates = ref(false);
const travelTimeLimitSeconds = computed(() => showFurtherAwayPlacesExceptImportantOnes.value ? 2 * 60 * 60 : 70 * 60);
const mapPlaces = computed(() => props.places.filter(place => {
  if ((place.hub.area?.m2 ?? 0) > 3_000) return true;
  const seconds = place.transit.status === "ready" ? place.transit.elapsedSeconds : undefined;
  return seconds === undefined || !Number.isFinite(seconds) || seconds <= travelTimeLimitSeconds.value
    || place.hub.id === selectedId.value;
}));
const visiblePlaces = computed(() => {
  const terms = normalize(search.value).trim().split(/\s+/u).filter(Boolean);
  return [...props.places]
    .sort((a, b) => journeySeconds(a) - journeySeconds(b) || a.distanceMeters - b.distanceMeters
      || a.hub.name.localeCompare(b.hub.name, undefined, { sensitivity: "base" }))
    .filter(({ hub }) => {
      const label = normalize([hub.name, hub.city, ...(hub.subsites ?? [])].filter(Boolean).join(" "));
      return terms.every(term => label.includes(term));
    });
});
const markerOrder = computed(() => [...props.places]
  .sort((a, b) => a.distanceMeters - b.distanceMeters || a.hub.name.localeCompare(b.hub.name))
  .map(({ hub }) => hub.id));
const markerById = computed(() => new Map(markerOrder.value.map((id, index) => [id, index + 1])));
const selected = computed(() => props.places.find(place => place.hub.id === selectedId.value));
const selectedIndex = computed(() => visiblePlaces.value.findIndex(place => place.hub.id === selectedId.value));
const reliableRouteCount = computed(() => selectedJourneyPreview.value?.paths.length ?? 0);
const missingCoordinates = computed(() => props.places.some(place => !validPoint(place.hub)));
const transitPathResolver = computed(() => props.network
  ? createPreviewTransitPathResolver(props.network, props.paths ?? [])
  : undefined);
const selectedJourneyPreview = computed(() => {
  const place = selected.value;
  if (!place || place.transit.status !== "ready") return undefined;
  const journey = place.transit.journey;
  return journeyPreviewRow({
    id: place.hub.id,
    label: place.hub.name,
    journeys: [journey],
    status: "ready",
  }, journey, transitPathResolver.value);
});

const colors = ["#2563eb", "#c026d3", "#d97706", "#0f766e", "#dc2626", "#4f46e5", "#15803d"];
const streetStyle = {
  version: 8 as const,
  sources: {
    streets: {
      type: "raster" as const,
      tileSize: 256,
      maxzoom: 19,
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    },
  },
  layers: [{
    id: "streets",
    type: "raster" as const,
    source: "streets",
    paint: { "raster-saturation": -0.65, "raster-contrast": -0.08, "raster-brightness-min": 0.18 },
  }],
};

function normalize(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("fr-FR");
}

function validPoint(point: { lon: number; lat: number } | undefined): point is GreenPoint {
  return !!point && Number.isFinite(point.lon) && Math.abs(point.lon) <= 180
    && Number.isFinite(point.lat) && Math.abs(point.lat) <= 90;
}

function journeySeconds(place: LeisurePanelPlace): number {
  return Math.min(
    place.transit.status === "ready" ? place.transit.elapsedSeconds : Infinity,
    place.walk?.status === "ready" ? place.walk.seconds : Infinity,
  );
}

function duration(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60
    ? t("nearbyStations.travel.minutes", { minutes })
    : t("nearbyStations.travel.hoursMinutes", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

function straightLineDistance(metres: number): string {
  return metres < 1_000
    ? t(message("straightLineMetres"), { distance: n(Math.round(metres)) })
    : t(message("straightLineKilometres"), { distance: n(metres / 1_000, { maximumFractionDigits: 1 }) });
}

function displayArea(area: LeisureArea | undefined): string {
  if (!area) return t(message("surfaceUnknown"));
  const value = n(area.m2, { maximumFractionDigits: 0 });
  const type = area.kind === "indoor-reported" && area.basis === "at-least" ? "indoor-at-least" : area.kind;
  return t(message("area." + type), { value });
}

function osmUrl(id: string): string {
  return "https://www.openstreetmap.org/" + id.replace(":", "/");
}

function areaSources(hub: LeisureHub): Array<{ url: string; label: string }> {
  const area = hub.area;
  if (!area) return [];
  if (area.kind === "indoor-reported") return [{ url: area.sourceUrl, label: t(message("surfaceSource")) }];
  const parkNames = area.kind === "park-group-footprint" && area.sourceIds?.length === hub.subsites?.length
    ? hub.subsites : undefined;
  return (area.sourceIds ?? [hub.id]).map((id, index) => ({
    url: osmUrl(id),
    label: parkNames?.[index] ?? t(message("surfaceSource")),
  }));
}

function statusLabel(place: LeisurePanelPlace): string {
  return place.transit.status === "ready"
    ? t(message("transit"), { time: (place.transit.estimated ? "≈ " : "") + duration(place.transit.elapsedSeconds) })
    : t(message("accessStatus." + place.transit.status));
}

function focusKey(id?: string): string {
  return id ? "leisure:" + encodeURIComponent(id) : "leisure:all";
}

function parseFocus(focus: string | undefined): string | undefined {
  if (focus === "leisure:all") return "all";
  if (!focus?.startsWith("leisure:")) return;
  try { return decodeURIComponent(focus.slice("leisure:".length)); } catch { return; }
}

function selectPlace(id: string): void {
  if (!props.places.some(place => place.hub.id === id)) return;
  selectedId.value = id;
  emit("update:focus", focusKey(id));
}

function showAll(): void {
  if (!selectedId.value) {
    userCameraChanged = false;
    manuallyMoved = false;
    fitAll(260);
  }
  selectedId.value = undefined;
  emit("update:focus", focusKey());
}

function moveSelection(delta: number): void {
  if (!visiblePlaces.value.length) return;
  const next = selectedIndex.value < 0 ? 0 : (selectedIndex.value + delta + visiblePlaces.value.length) % visiblePlaces.value.length;
  selectPlace(visiblePlaces.value[next]!.hub.id);
}

function handlePlaceKeydown(event: KeyboardEvent): void {
  if (event.key === "ArrowDown" || event.key === "ArrowRight") {
    event.preventDefault();
    moveSelection(1);
  } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
    event.preventDefault();
    moveSelection(-1);
  }
}

const pointData = computed(() => ({
  type: "FeatureCollection" as const,
  features: mapPlaces.value.flatMap(place => {
    if (!validPoint(place.hub)) return [];
    const index = Math.max(0, (markerById.value.get(place.hub.id) ?? 1) - 1);
    return [{
      type: "Feature" as const,
      properties: {
        id: place.hub.id,
        marker: String(index + 1),
        color: colors[index % colors.length]!,
        selected: place.hub.id === selectedId.value,
      },
      geometry: { type: "Point" as const, coordinates: [place.hub.lon, place.hub.lat] },
    }];
  }),
}));
const hoverData = computed(() => {
  const place = props.places.find(entry => entry.hub.id === hoveredId.value);
  return {
    type: "FeatureCollection" as const,
    features: place && validPoint(place.hub) ? [{
      type: "Feature" as const,
      properties: { id: place.hub.id },
      geometry: { type: "Point" as const, coordinates: [place.hub.lon, place.hub.lat] },
    }] : [],
  };
});

const routeData = computed(() => ({
  type: "FeatureCollection" as const,
  features: [
    ...(selectedJourneyPreview.value?.paths.map(path => ({
        type: "Feature" as const,
        properties: {
          id: selectedJourneyPreview.value!.id,
          mode: path.kind === "walk" ? "walking" : "transit",
          color: path.color,
          selected: true,
        },
        geometry: {
          type: "LineString" as const,
          coordinates: path.coordinates.map(point => [point.lon, point.lat] as [number, number]),
        },
      })) ?? []),
    ...(selectedJourneyPreview.value?.points.map(point => ({
      type: "Feature" as const,
      properties: { id: selectedJourneyPreview.value!.id, mode: "stop", color: "#334155", selected: true },
      geometry: { type: "Point" as const, coordinates: [point.lon, point.lat] },
    })) ?? []),
  ],
}));

let map: MapLibreMap | undefined;
let resizeObserver: ResizeObserver | undefined;
let manuallyMoved = false;
let userCameraChanged = false;
let mapGeneration = 0;
let hoverPulseAnimationFrame: number | undefined;
let hoverPulseStartedAt = 0;
let hoverPulseLastPaintAt = 0;
let mapReadyFallbackTimer: number | undefined;
let additionalDataRequested = false;
let appliedPointDataKey = "";

function allBounds(): LngLatBounds | undefined {
  const bounds = new LngLatBounds();
  if (validPoint(props.origin)) bounds.extend([props.origin.lon, props.origin.lat]);
  for (const place of mapPlaces.value) {
    if (validPoint(place.hub)) bounds.extend([place.hub.lon, place.hub.lat]);
  }
  return bounds.isEmpty() ? undefined : bounds;
}

function fitAll(durationMs = 0): void {
  if (!map || !mapHost.value?.clientWidth || mapHost.value.clientHeight < 100) return;
  const bounds = allBounds();
  if (bounds) map.fitBounds(bounds, {
    padding: { top: 58, right: 48, bottom: 48, left: 48 },
    maxZoom: 14.5,
    duration: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : durationMs,
  });
  else if (validPoint(props.origin)) map.setCenter([props.origin.lon, props.origin.lat]);
}

function focusSelectedPlace(durationMs = 420): void {
  if (!map || !mapHost.value?.clientWidth || mapHost.value.clientHeight < 100 || !selected.value || !validPoint(selected.value.hub)) return;
  manuallyMoved = true;
  const bounds = new LngLatBounds([selected.value.hub.lon, selected.value.hub.lat], [selected.value.hub.lon, selected.value.hub.lat]);
  if (validPoint(props.origin)) bounds.extend([props.origin.lon, props.origin.lat]);
  for (const path of selectedJourneyPreview.value?.paths ?? []) {
    for (const point of path.coordinates) if (validPoint(point)) bounds.extend([point.lon, point.lat]);
  }
  for (const point of selectedJourneyPreview.value?.points ?? []) if (validPoint(point)) bounds.extend([point.lon, point.lat]);
  const hasJourneyGeometry = (selectedJourneyPreview.value?.paths.length ?? 0) > 0;
  if (hasJourneyGeometry && !bounds.isEmpty()) {
    map.fitBounds(bounds, {
      padding: { top: 72, right: 72, bottom: 72, left: 72 },
      maxZoom: 14.8,
      duration: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : durationMs,
    });
    return;
  }
  map.easeTo({
    center: [selected.value.hub.lon, selected.value.hub.lat],
    zoom: Math.max(map.getZoom(), 15.3),
    duration: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : durationMs,
  });
}

function originData() {
  const point = props.origin;
  return {
    type: "FeatureCollection" as const,
    features: validPoint(point) ? [{
      type: "Feature" as const,
      properties: {},
      geometry: { type: "Point" as const, coordinates: [point.lon, point.lat] },
    }] : [],
  };
}

function updateOriginMarker(): void {
  const source = map?.getSource("leisure-origin") as GeoJSONSource | undefined;
  if (!source || !map) return;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 72;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(36, 36, 33, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = props.originColor || "#5146ff";
  const icon = (props.originIcon ?? "").toLowerCase();
  const glyphs: Record<string, string> = {
    home: "⌂", house: "⌂", building: "▦", building2: "▦", work: "▣",
    briefcase: "▣", star: "★", parking: "P", school: "▥", hospital: "+",
    coffee: "☕", shopping: "▤", restaurant: "♨",
  };
  ctx.font = "bold 44px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(glyphs[icon] ?? "●", 36, 38);
  const image = ctx.getImageData(0, 0, 72, 72);
  if (map.hasImage("leisure-origin-icon")) map.updateImage("leisure-origin-icon", image);
  else map.addImage("leisure-origin-icon", image, { pixelRatio: 2 });
  source.setData(originData());
}

function pointDataKey(data: typeof pointData.value): string {
  return data.features.map(feature => {
    const [lon, lat] = feature.geometry.coordinates;
    return [feature.properties.id, lon, lat, feature.properties.selected].join(":");
  }).join("|");
}

function stopHoverPulse(clear = true): void {
  if (hoverPulseAnimationFrame !== undefined) window.cancelAnimationFrame(hoverPulseAnimationFrame);
  hoverPulseAnimationFrame = undefined;
  if (clear) (map?.getSource("leisure-hover-pulse-source") as GeoJSONSource | undefined)?.setData({
    type: "FeatureCollection", features: [],
  });
}

function updateHoverPulse(): void {
  const source = map?.getSource("leisure-hover-pulse-source") as GeoJSONSource | undefined;
  if (!source) return;
  stopHoverPulse(false);
  source.setData(hoverData.value);
  if (!hoverData.value.features.length) return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    map?.setPaintProperty("leisure-hover-pulse", "circle-radius", 15);
    map?.setPaintProperty("leisure-hover-pulse", "circle-stroke-opacity", 0.82);
    return;
  }
  hoverPulseStartedAt = performance.now();
  hoverPulseLastPaintAt = 0;
  const animate = (time: number) => {
    if (!map || !hoveredId.value) {
      stopHoverPulse();
      return;
    }
    if (time - hoverPulseLastPaintAt >= 33) {
      const phase = ((time - hoverPulseStartedAt) % 1_250) / 1_250;
      map.setPaintProperty("leisure-hover-pulse", "circle-radius", 11 + phase * 19);
      map.setPaintProperty("leisure-hover-pulse", "circle-stroke-opacity", 0.82 * (1 - phase));
      hoverPulseLastPaintAt = time;
    }
    hoverPulseAnimationFrame = window.requestAnimationFrame(animate);
  };
  hoverPulseAnimationFrame = window.requestAnimationFrame(animate);
}

function requestAdditionalData(): void {
  if (!open.value || additionalDataRequested) return;
  additionalDataRequested = true;
  emit("additional-open", true);
}

function addLayers(instance: MapLibreMap): void {
  if (instance.getSource("leisure-places")) return;
  instance.addSource("leisure-places", { type: "geojson", data: pointData.value, cluster: true, clusterRadius: 42, clusterMaxZoom: 14 });
  instance.addSource("leisure-hover-pulse-source", { type: "geojson", data: hoverData.value });
  instance.addLayer({
    id: "leisure-cluster-circles",
    type: "circle",
    source: "leisure-places",
    filter: ["has", "point_count"],
    paint: { "circle-color": "#0f766e", "circle-radius": ["step", ["get", "point_count"], 18, 10, 22, 35, 27], "circle-stroke-width": 2, "circle-stroke-color": "#fff" },
  });
  instance.addLayer({
    id: "leisure-cluster-labels",
    type: "symbol",
    source: "leisure-places",
    filter: ["has", "point_count"],
    layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 12, "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"] },
    paint: { "text-color": "#fff" },
  });
  instance.addLayer({
    id: "leisure-place-circles",
    type: "circle",
    source: "leisure-places",
    filter: ["!", ["has", "point_count"]],
    paint: {
      "circle-color": ["case", ["get", "selected"], "#0f766e", ["get", "color"]],
      "circle-radius": ["case", ["get", "selected"], 12, 9],
      "circle-stroke-width": ["case", ["get", "selected"], 4, 2],
      "circle-stroke-color": "#fff",
    },
  });
  instance.addLayer({
    id: "leisure-place-labels",
    type: "symbol",
    source: "leisure-places",
    filter: ["!", ["has", "point_count"]],
    layout: { "text-field": ["get", "marker"], "text-size": 10, "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"] },
    paint: { "text-color": "#fff" },
  });
  instance.addLayer({
    id: "leisure-hover-pulse",
    type: "circle",
    source: "leisure-hover-pulse-source",
    paint: {
      "circle-color": "#0f766e",
      "circle-opacity": 0,
      "circle-radius": 11,
      "circle-stroke-color": "#0f766e",
      "circle-stroke-width": 3,
      "circle-stroke-opacity": 0.82,
    },
  });
  instance.moveLayer("leisure-hover-pulse", "leisure-place-labels");
  instance.addSource("leisure-origin", { type: "geojson", data: originData() });
  instance.addLayer({
    id: "leisure-origin-icon",
    type: "symbol",
    source: "leisure-origin",
    layout: { "icon-image": "leisure-origin-icon", "icon-allow-overlap": true, "icon-ignore-placement": true },
  });
  instance.addSource("leisure-routes", { type: "geojson", data: routeData.value });
  instance.addLayer({
    id: "leisure-route-casing",
    type: "line",
    source: "leisure-routes",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#fff", "line-width": ["case", ["get", "selected"], 8, 5], "line-opacity": 0.94 },
  });
  instance.addLayer({
    id: "leisure-routes-transit",
    type: "line",
    source: "leisure-routes",
    filter: ["==", ["get", "mode"], "transit"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": ["case", ["get", "selected"], "#111827", ["get", "color"]],
      "line-width": ["case", ["get", "selected"], 5.5, 3.5],
    },
  });
  instance.addLayer({
    id: "leisure-routes-walking",
    type: "line",
    source: "leisure-routes",
    filter: ["==", ["get", "mode"], "walking"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": ["case", ["get", "selected"], "#111827", ["get", "color"]],
      "line-width": ["case", ["get", "selected"], 5, 3],
      "line-dasharray": [1.2, 1.1],
    },
  });
  instance.addLayer({
    id: "leisure-route-stops",
    type: "circle",
    source: "leisure-routes",
    filter: ["==", ["get", "mode"], "stop"],
    paint: { "circle-radius": 4.5, "circle-color": "#334155", "circle-stroke-width": 2, "circle-stroke-color": "#fff" },
  });
  instance.moveLayer("leisure-route-stops", "leisure-cluster-circles");
  instance.moveLayer("leisure-routes-walking", "leisure-cluster-circles");
  instance.moveLayer("leisure-routes-transit", "leisure-cluster-circles");
  instance.moveLayer("leisure-route-casing", "leisure-cluster-circles");
  instance.on("click", "leisure-cluster-circles", event => {
    const feature = event.features?.[0];
    if (!feature || feature.geometry.type !== "Point") return;
    userCameraChanged = true;
    manuallyMoved = true;
    map?.easeTo({ center: feature.geometry.coordinates as [number, number], zoom: Math.min((map?.getZoom() ?? 10) + 2, 15) });
  });
  instance.on("click", "leisure-place-circles", event => {
    const id = event.features?.[0]?.properties?.id;
    if (typeof id === "string") selectPlace(id);
  });
  instance.on("mousemove", "leisure-place-circles", event => {
    const id = event.features?.[0]?.properties?.id;
    if (typeof id === "string") hoveredId.value = id;
  });
  instance.on("mouseleave", "leisure-place-circles", () => { hoveredId.value = undefined; });
  for (const layer of ["leisure-cluster-circles", "leisure-place-circles"]) {
    instance.on("mouseenter", layer, () => { if (map) map.getCanvas().style.cursor = "pointer"; });
    instance.on("mouseleave", layer, () => { if (map) map.getCanvas().style.cursor = ""; });
  }
}

function destroyMap(): void {
  mapGeneration += 1;
  userCameraChanged = false;
  manuallyMoved = false;
  hoveredId.value = undefined;
  if (mapReadyFallbackTimer !== undefined) window.clearTimeout(mapReadyFallbackTimer);
  mapReadyFallbackTimer = undefined;
  stopHoverPulse();
  resizeObserver?.disconnect();
  resizeObserver = undefined;
  map?.remove();
  map = undefined;
  appliedPointDataKey = "";
}

function finishMapSetup(instance: MapLibreMap, generation: number): void {
  if (generation !== mapGeneration || map !== instance || mapStatus.value === "ready") return;
  if (mapReadyFallbackTimer !== undefined) window.clearTimeout(mapReadyFallbackTimer);
  mapReadyFallbackTimer = undefined;
  try {
    addLayers(instance);
    appliedPointDataKey = pointDataKey(pointData.value);
    updateOriginMarker();
    updateHoverPulse();
    mapStatus.value = "ready";
    if (selected.value) focusSelectedPlace(0);
    else fitAll();
  } catch {
    mapStatus.value = "unavailable";
  }
  requestAdditionalData();
}

async function createMap(): Promise<void> {
  await nextTick();
  if (!open.value || !mapHost.value || map) return;
  const generation = ++mapGeneration;
  mapStatus.value = "loading";
  baseUnavailable.value = false;
  noCoordinates.value = missingCoordinates.value;
  try {
    setWorkerUrl(workerUrl);
    const instance = new MapLibreMap({
      container: mapHost.value,
      style: streetStyle,
      center: validPoint(props.origin) ? [props.origin.lon, props.origin.lat] : [2.35, 48.86],
      zoom: 10,
      scrollZoom: true,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      attributionControl: { compact: true },
      canvasContextAttributes: { contextType: "webgl2", antialias: false, powerPreference: "high-performance" },
    });
    map = instance;
    instance.touchZoomRotate.disableRotation();
    instance.on("style.load", () => finishMapSetup(instance, generation));
    instance.on("load", () => finishMapSetup(instance, generation));
    const preserveUserCamera = (event: { originalEvent?: unknown }) => {
      if (!event.originalEvent) return;
      userCameraChanged = true;
      manuallyMoved = true;
    };
    instance.on("movestart", preserveUserCamera);
    instance.on("zoomstart", preserveUserCamera);
    instance.on("move", preserveUserCamera);
    instance.on("error", event => {
      if ("sourceId" in event && event.sourceId === "streets") baseUnavailable.value = true;
    });
    instance.on("webglcontextlost", () => { mapStatus.value = "unavailable"; });
    instance.on("webglcontextrestored", () => { mapStatus.value = "ready"; });
    mapReadyFallbackTimer = window.setTimeout(() => {
      if (generation !== mapGeneration || map !== instance || mapStatus.value !== "loading") return;
      if (instance.isStyleLoaded()) finishMapSetup(instance, generation);
      else {
        mapStatus.value = "unavailable";
        requestAdditionalData();
      }
    }, 5_000);
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => { instance.resize(); if (!manuallyMoved) fitAll(); });
      resizeObserver.observe(mapHost.value);
    }
  } catch {
    destroyMap();
    mapStatus.value = "unavailable";
    requestAdditionalData();
  }
}

watch(open, isOpen => {
  emit("update:focus", isOpen ? focusKey(selectedId.value) : undefined);
  if (isOpen) {
    additionalDataRequested = false;
    void createMap();
  } else {
    emit("additional-open", false);
    additionalDataRequested = false;
    destroyMap();
  }
});

watch([() => props.focus, () => props.places], ([focus]) => {
  if (!focus) {
    if (props.focus === undefined && selectedId.value && !open.value) selectedId.value = undefined;
    return;
  }
  if (!focus.startsWith("leisure:")) {
    if (open.value) open.value = false;
    return;
  }
  const placeId = parseFocus(focus);
  if (placeId === undefined) {
    selectedId.value = undefined;
    open.value = false;
    return;
  }
  if (placeId === "all") {
    selectedId.value = undefined;
    if (!props.places.length) return;
    open.value = true;
    return;
  }
  if (!props.places.some(place => place.hub.id === placeId)) {
    selectedId.value = undefined;
    open.value = false;
    return;
  }
  selectedId.value = placeId;
  open.value = true;
}, { immediate: true });

watch(pointData, data => {
  const key = pointDataKey(data);
  if (key === appliedPointDataKey) return;
  appliedPointDataKey = key;
  (map?.getSource("leisure-places") as GeoJSONSource | undefined)?.setData(data);
  if (!manuallyMoved && !selected.value) fitAll();
});
watch(hoveredId, updateHoverPulse);
watch(routeData, data => {
  (map?.getSource("leisure-routes") as GeoJSONSource | undefined)?.setData(data);
  if (!userCameraChanged && selected.value && (selectedJourneyPreview.value?.paths.length ?? 0) > 0) focusSelectedPlace(360);
});
watch(selectedId, id => {
  userCameraChanged = false;
  if (id) {
    emit("prepare", id);
    if (map) focusSelectedPlace();
  } else {
    hoveredId.value = undefined;
    manuallyMoved = false;
    if (map) fitAll(260);
  }
});
watch([() => selected.value?.transit.status === "ready" ? selected.value.transit.journey : undefined, () => props.network], ([journey]) => {
  if (journey && selectedId.value) emit("prepare", selectedId.value);
}, { flush: "post" });
watch(showFurtherAwayPlacesExceptImportantOnes, () => {
  if (userCameraChanged) return;
  if (selected.value) { focusSelectedPlace(220); return; }
  manuallyMoved = false;
  if (map) fitAll(260);
});
watch(() => [props.origin?.lon, props.origin?.lat, props.originIcon, props.originColor, props.originLabel], () => {
  updateOriginMarker();
  if (userCameraChanged) return;
  if (selected.value) focusSelectedPlace(220);
  else {
    manuallyMoved = false;
    if (map) fitAll(220);
  }
});
watch(() => props.places.map(place => place.hub.id).join("|"), () => {
  noCoordinates.value = missingCoordinates.value;
  if (userCameraChanged) return;
  if (selected.value) focusSelectedPlace(220);
  else { manuallyMoved = false; if (map) fitAll(220); }
});

onBeforeUnmount(() => {
  if (open.value) emit("additional-open", false);
  destroyMap();
});
</script>

<template>
  <VerdictPanel v-model="open" :title="t(message('title'))" :expand-label="t(message('expand'))" :disabled="!places.length">
    <template #controls>
      <section class="leisure-panel__controls" :aria-label="t(message('places'))">
        <p class="leisure-panel__intro">{{ t(message('intro'), { count: n(places.length) }) }}</p>
        <label class="leisure-panel__search">
          <span>{{ t(message('searchAdditional')) }}</span>
          <input v-model="search" type="search" :placeholder="t(message('searchAdditional'))" />
        </label>
        <div class="leisure-panel__navigation">
          <button type="button" :aria-pressed="!selectedId" @click="showAll">
            <Gamepad2 :size="15" aria-hidden="true" /> {{ t(message('allPlaces')) }}
          </button>
          <span>{{ selectedIndex < 0 ? n(places.length) : (selectedIndex + 1) + " / " + n(visiblePlaces.length) }}</span>
          <button type="button" :disabled="selectedIndex <= 0" :aria-label="t(message('previous'))" @click="moveSelection(-1)">
            <ChevronLeft :size="16" aria-hidden="true" />
          </button>
          <button type="button" :disabled="selectedIndex < 0 || selectedIndex >= visiblePlaces.length - 1"
            :aria-label="t(message('next'))" @click="moveSelection(1)">
            <ChevronRight :size="16" aria-hidden="true" />
          </button>
        </div>
        <ul class="leisure-panel__list" @keydown="handlePlaceKeydown">
          <li v-for="place in visiblePlaces" :key="place.hub.id"
            @mouseenter="hoveredId = place.hub.id"
            @mouseleave="hoveredId === place.hub.id && (hoveredId = undefined)">
            <button type="button" class="leisure-panel__place" :class="{ 'leisure-panel__place--selected': selectedId === place.hub.id }"
              :aria-label="t(message('selectPlace'), { name: place.hub.name })"
              :aria-pressed="selectedId === place.hub.id" @click="selectPlace(place.hub.id)">
              <span class="leisure-panel__marker" :style="{ '--marker-color': colors[((markerById.get(place.hub.id) ?? 1) - 1) % colors.length] }">
                {{ markerById.get(place.hub.id) }}
              </span>
              <span class="leisure-panel__summary">
                <strong>{{ place.hub.name }}</strong>
                <small>{{ t(message("categories." + place.hub.category)) }}<template v-if="place.hub.city"> · {{ place.hub.city }}</template></small>
                <small>{{ statusLabel(place) }}<template v-if="place.walk?.status === 'ready'"> · {{ t(message("walk"), { time: duration(place.walk.seconds) }) }}</template></small>
                <small>{{ displayArea(place.hub.area) }} · {{ straightLineDistance(place.distanceMeters) }}</small>
              </span>
            </button>
          </li>
        </ul>
        <p v-if="!visiblePlaces.length" class="leisure-panel__empty" role="status">{{ t(message("noAdditionalMatch")) }}</p>
        <article v-if="selected" class="leisure-panel__detail" aria-live="polite">
          <h3>{{ selected.hub.name }}</h3>
          <p>{{ t(message("categories." + selected.hub.category)) }}<template v-if="selected.hub.city"> · {{ selected.hub.city }}</template></p>
          <p>{{ straightLineDistance(selected.distanceMeters) }}</p>
          <p data-testid="leisure-panel-surface">{{ displayArea(selected.hub.area) }}</p>
          <p v-if="selected.hub.activities?.length">{{ selected.hub.activities.map(activity => t(message("activities." + activity))).join(" · ") }}</p>
          <p v-if="selected.hub.subsites?.length">{{ selected.hub.subsites.join(" · ") }}</p>
          <template v-if="selected.transit.status === 'ready'">
            <p>{{ t(message("accessKind." + selected.transit.access.kind)) }}<template v-if="selected.transit.access.name"> · {{ selected.transit.access.name }}</template></p>
            <p v-if="selected.transit.estimated">{{ t(message("estimated")) }}</p>
            <p>{{ t(message("journeyDetails")) }} · {{ statusLabel(selected) }}</p>
            <MiniTravelDisplay :journey="selected.transit.journey" />
          </template>
          <p v-else>{{ statusLabel(selected) }}</p>
          <p v-if="selected.walk?.status === 'ready'">{{ t(message("walk"), { time: duration(selected.walk.seconds) }) }}</p>
          <p v-else-if="selected.walk && selected.walk.status !== 'loading'">{{ t(message("walkingUnavailable")) }}</p>
          <div v-if="areaSources(selected.hub).length" class="leisure-panel__sources">
            <a v-for="source in areaSources(selected.hub)" :key="source.url" :href="source.url" target="_blank" rel="noopener noreferrer">{{ source.label }}</a>
          </div>
          <div class="leisure-panel__sources">
            <a v-if="selected.hub.website" :href="selected.hub.website" target="_blank" rel="noopener noreferrer">{{ t(message("officialWebsite")) }}</a>
            <a :href="osmUrl(selected.hub.id)" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>
          </div>
        </article>
      </section>
    </template>
    <div class="leisure-panel__map">
      <div ref="mapHost" class="leisure-panel__canvas" :aria-label="t(message('mapLabel'))"></div>
      <p v-if="mapStatus !== 'ready'" class="leisure-panel__map-notice" role="status">
        {{ t(message(mapStatus === "loading" ? "mapLoading" : "mapUnavailable")) }}
      </p>
      <p v-else-if="baseUnavailable" class="leisure-panel__map-notice" role="status">{{ t(message("baseUnavailable")) }}</p>
      <p v-if="noCoordinates" class="leisure-panel__map-note">{{ t(message("noCoordinates")) }}</p>
      <p class="leisure-panel__map-note leisure-panel__map-note--routes">
        {{ t(message("mapPointNote")) }}
        <template v-if="reliableRouteCount"> · {{ t(message("routeMapAvailable")) }}</template>
        <template v-else> · {{ t(message(selected ? "routeMapUnavailable" : "routeMapSelect")) }}</template>
      </p>
      <label class="leisure-panel__distance-toggle">
        <input v-model="showFurtherAwayPlacesExceptImportantOnes" type="checkbox" role="switch"
          :aria-label="t(message('fartherPlacesToggle'))" />
        <span>{{ t(message("fartherPlacesToggle")) }}</span>
      </label>
    </div>
  </VerdictPanel>
</template>

<style scoped>
.leisure-panel__controls { display: grid; gap: .55rem; padding: 12px; color: var(--ink); }
.leisure-panel__intro { margin: 0; color: var(--muted); font-size: .8rem; line-height: 1.4; }
.leisure-panel__search { display: grid; gap: 3px; color: var(--muted); font-size: .72rem; }
.leisure-panel__search input { box-sizing: border-box; width: 100%; min-height: 36px; padding: 5px 8px; border: 1px solid var(--border); border-radius: 7px; color: var(--ink); background: var(--surface); font: inherit; }
.leisure-panel__navigation { display: flex; align-items: center; justify-content: space-between; gap: 4px; color: var(--muted); font-size: .74rem; }
.leisure-panel__navigation button { display: inline-flex; align-items: center; gap: 4px; min-height: 34px; padding: 4px 7px; border: 0; border-radius: 6px; color: var(--ink); background: transparent; cursor: pointer; }
.leisure-panel__navigation button:disabled { opacity: .4; cursor: default; }
.leisure-panel__navigation button:focus-visible, .leisure-panel__place:focus-visible { outline: 3px solid #5146ff; outline-offset: 2px; }
.leisure-panel__list { display: grid; gap: 3px; max-height: min(40vh, 29rem); overflow: auto; margin: 0; padding: 0 3px 0 0; list-style: none; scrollbar-width: thin; }
.leisure-panel__place { display: grid; grid-template-columns: 28px minmax(0, 1fr); gap: 7px; align-items: center; width: 100%; min-height: 53px; padding: 5px; border: 1px solid transparent; border-radius: 7px; color: inherit; background: transparent; text-align: start; cursor: pointer; }
.leisure-panel__place--selected { border-color: #0f766e; background: #e8f5f1; }
.leisure-panel__marker { display: grid; place-items: center; width: 26px; height: 26px; border: 2px solid #fff; border-radius: 50%; color: #fff; background: var(--marker-color, #2563eb); box-shadow: 0 1px 4px #10233d66; font-size: .69rem; font-weight: 800; }
.leisure-panel__summary { display: grid; gap: 2px; min-width: 0; }
.leisure-panel__summary strong { overflow-wrap: anywhere; font-size: .8rem; }
.leisure-panel__summary small { display: block; overflow-wrap: anywhere; color: var(--muted); font-size: .68rem; line-height: 1.3; }
.leisure-panel__empty { margin: 0; color: var(--muted); font-size: .8rem; }
.leisure-panel__detail { display: grid; gap: 4px; margin: 3px 0 0; padding: 9px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-soft); font-size: .74rem; line-height: 1.4; overflow-wrap: anywhere; }
.leisure-panel__detail h3, .leisure-panel__detail p { margin: 0; }
.leisure-panel__detail h3 { font-size: .88rem; }
.leisure-panel__sources { display: flex; flex-wrap: wrap; gap: 8px; }
.leisure-panel__sources a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
.leisure-panel__map { position: relative; width: 100%; height: 100%; min-height: 250px; overflow: hidden; background: #edf1ef; }
.leisure-panel__canvas { position: absolute; inset: 0; }
.leisure-panel__map-notice, .leisure-panel__map-note { position: absolute; inset: auto 10px 10px; z-index: 1; width: fit-content; max-width: min(34rem, calc(100% - 20px)); margin: 0; padding: 7px 10px; border-radius: 7px; color: #202240; background: #ffffffed; box-shadow: 0 1px 5px #10233d33; font-size: .76rem; }
.leisure-panel__map-notice { inset-block-start: 10px; inset-block-end: auto; }
.leisure-panel__map-note--routes { inset-block-end: 10px; }
.leisure-panel__map-note:not(.leisure-panel__map-note--routes) { inset-block-end: 44px; }
.leisure-panel__distance-toggle { position: absolute; inset: 10px 10px auto auto; z-index: 3; display: flex; align-items: center; gap: 7px; max-width: min(19rem, calc(100% - 20px)); padding: 8px 10px; border: 1px solid #d8e0e7; border-radius: 9px; color: #202240; background: #ffffffed; box-shadow: 0 1px 5px #10233d33; font-size: .74rem; line-height: 1.3; cursor: pointer; }
.leisure-panel__distance-toggle input { flex: 0 0 auto; width: 17px; height: 17px; margin: 0; accent-color: #0f766e; }
@media (max-width: 680px) {
  .leisure-panel__controls { padding: 8px; }
  .leisure-panel__list { max-height: 24vh; }
  .leisure-panel__map-note { font-size: .68rem; }
  .leisure-panel__distance-toggle { font-size: .68rem; max-width: min(15rem, calc(100% - 20px)); }
}
</style>
