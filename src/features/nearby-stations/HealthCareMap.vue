<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { LngLatBounds, Map as MapLibreMap, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { useI18n } from "../../i18n";
import type { GreenPoint } from "../../../shared/natureInCity";
import type { HealthCareAccess } from "./healthCareModel";
import { healthAccessRouteSegments } from "./accessRouteGeometry";

const props = defineProps<{ origin?: GreenPoint; accesses: readonly HealthCareAccess[]; selectedKey?: string }>();
const emit = defineEmits<{ select: [key: string] }>();
const { t } = useI18n();
const host = ref<HTMLElement>();
const status = ref<"loading" | "ready" | "unavailable">("loading");
const baseUnavailable = ref(false);
const pins = ref<{ key: string; label: string; x: number; y: number; selected: boolean }[]>([]);
const selected = computed(() => props.accesses.find(access => accessKey(access) === props.selectedKey));
let map: MapLibreMap | undefined;
let resizeObserver: ResizeObserver | undefined;
let selectionGeneration = 0;
let manuallyMoved = false;

const streetStyle = {
  version: 8 as const,
  sources: { streets: { type: "raster" as const, tileSize: 256, maxzoom: 19,
    tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' } },
  layers: [{ id: "streets", type: "raster" as const, source: "streets",
    paint: { "raster-saturation": -0.65, "raster-contrast": -0.08, "raster-brightness-min": 0.18 } }],
};

function accessKey(access: HealthCareAccess): string { return `${access.id}:${access.mode}`; }
function validPoint(point: GreenPoint | undefined): point is GreenPoint {
  return !!point && Number.isFinite(point.lon) && Number.isFinite(point.lat)
    && Math.abs(point.lon) <= 180 && Math.abs(point.lat) <= 90;
}
function accessPoint(access: HealthCareAccess): GreenPoint | undefined {
  return Number.isFinite(access.lon) && Number.isFinite(access.lat)
    ? { lon: access.lon!, lat: access.lat! } : undefined;
}
function originData() {
  return { type: "FeatureCollection" as const, features: validPoint(props.origin)
    ? [{ type: "Feature" as const, properties: {}, geometry: { type: "Point" as const, coordinates: [props.origin.lon, props.origin.lat] } }]
    : [] };
}
function entryColor(index: number): string {
  return ["#2563eb", "#c026d3", "#d97706", "#0f766e", "#dc2626", "#4f46e5", "#15803d"][index % 7]!;
}
function sourceData() {
  const features = props.accesses.flatMap((access, index) => {
    const active = accessKey(access) === props.selectedKey;
    return healthAccessRouteSegments(access).map(segment => ({ type: "Feature" as const,
      properties: { id: accessKey(access), kind: segment.mode, color: entryColor(index), active },
      geometry: { type: "LineString" as const, coordinates: segment.points.map(point => [point.lon, point.lat]) } }));
  });
  return { type: "FeatureCollection" as const, features };
}
const routeData = computed(sourceData);

function allBounds(includeSelectedOnly = false): LngLatBounds | undefined {
  const bounds = new LngLatBounds();
  if (validPoint(props.origin)) bounds.extend([props.origin.lon, props.origin.lat]);
  const accesses = includeSelectedOnly && selected.value ? [selected.value] : props.accesses;
  for (const access of accesses) {
    const point = accessPoint(access);
    if (point) bounds.extend([point.lon, point.lat]);
    for (const section of access.journey?.sections ?? []) {
      for (const point of section.geometry ?? []) if (validPoint(point)) bounds.extend([point.lon, point.lat]);
      if (validPoint(section.fromPoint)) bounds.extend([section.fromPoint.lon, section.fromPoint.lat]);
      if (validPoint(section.toPoint)) bounds.extend([section.toPoint.lon, section.toPoint.lat]);
    }
    for (const point of access.walkingRoute?.coordinates ?? []) if (validPoint(point)) bounds.extend([point.lon, point.lat]);
  }
  return bounds.isEmpty() ? undefined : bounds;
}

function updatePins(): void {
  if (!map || !host.value) return;
  pins.value = props.accesses.flatMap(access => accessPoint(access)
    ? [{ key: accessKey(access), label: access.name, ...map!.project([access.lon!, access.lat!]), selected: accessKey(access) === props.selectedKey }]
    : []);
}

function fitAll(duration = 0): void {
  if (!map || !host.value?.clientWidth || host.value.clientHeight < 100) return;
  const bounds = allBounds();
  if (bounds) map.fitBounds(bounds, { padding: { top: 62, right: 52, bottom: 52, left: 52 }, maxZoom: 15.5,
    duration: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : duration });
  else if (validPoint(props.origin)) map.setCenter([props.origin.lon, props.origin.lat]);
  updatePins();
}

function focusSelected(): void {
  if (!map || !selected.value) return;
  selectionGeneration += 1;
  map.stop();
  const generation = selectionGeneration;
  const access = selected.value;
  const hasShape = healthAccessRouteSegments(access).length > 0;
  if (hasShape) {
    const bounds = allBounds(true);
    if (bounds) map.fitBounds(bounds, { padding: 70, maxZoom: 15.8,
      duration: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 420 });
  } else if (accessPoint(access)) {
    // A place without a path remains selectable and is centred on its known location.
    map.easeTo({ center: [access.lon!, access.lat!], zoom: 15.8,
      duration: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 420 });
  }
  requestAnimationFrame(() => { if (generation === selectionGeneration) updatePins(); });
}

function addRouteLayers(instance: MapLibreMap): void {
  if (instance.getSource("health-access")) return;
  instance.addSource("health-access", { type: "geojson", data: routeData.value });
  instance.addLayer({ id: "health-access-casing", type: "line", source: "health-access",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#ffffff", "line-width": ["case", ["get", "active"], 9, 6], "line-opacity": 0.96 } });
  instance.addLayer({ id: "health-access-transit", type: "line", source: "health-access", filter: ["==", ["get", "kind"], "transit"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["case", ["get", "active"], "#111827", ["get", "color"]], "line-width": ["case", ["get", "active"], 5.5, 3.5] } });
  instance.addLayer({ id: "health-access-walk", type: "line", source: "health-access", filter: ["==", ["get", "kind"], "walking"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["case", ["get", "active"], "#111827", ["get", "color"]], "line-width": ["case", ["get", "active"], 5.5, 3.5], "line-dasharray": [1.2, 1.1] } });
  instance.addSource("health-origin", { type: "geojson", data: originData() });
  instance.addLayer({ id: "health-origin-dot", type: "circle", source: "health-origin", paint: {
    "circle-radius": 8, "circle-color": "#14765d", "circle-stroke-width": 3, "circle-stroke-color": "#ffffff" } });
}

onMounted(() => {
  if (!host.value) { status.value = "unavailable"; return; }
  try {
    setWorkerUrl(workerUrl);
    map = new MapLibreMap({ container: host.value, style: streetStyle,
      center: validPoint(props.origin) ? [props.origin.lon, props.origin.lat] : [2.35, 48.86], zoom: 12,
      scrollZoom: true, dragRotate: false, pitchWithRotate: false, touchPitch: false,
      attributionControl: { compact: true }, canvasContextAttributes: { contextType: "webgl2", antialias: true } });
    map.touchZoomRotate.disableRotation();
    map.on("load", () => {
      if (!map) return;
      addRouteLayers(map);
      status.value = "ready";
      fitAll();
    });
    map.on("move", event => { if (event.originalEvent) manuallyMoved = true; updatePins(); });
    map.on("resize", updatePins);
    map.on("error", event => {
      const sourceId = "sourceId" in event ? event.sourceId : undefined;
      if (sourceId === "streets") baseUnavailable.value = true;
    });
    map.on("webglcontextlost", () => { status.value = "unavailable"; });
    map.on("webglcontextrestored", () => { status.value = "ready"; updatePins(); });
    resizeObserver = new ResizeObserver(() => { map?.resize(); if (!manuallyMoved) fitAll(); });
    resizeObserver.observe(host.value);
  } catch {
    map?.remove();
    map = undefined;
    status.value = "unavailable";
  }
});

watch(routeData, data => (map?.getSource("health-access") as GeoJSONSource | undefined)?.setData(data));
watch(() => [props.origin?.lon, props.origin?.lat, props.accesses.map(accessKey).join("|")], () => {
  manuallyMoved = false;
  (map?.getSource("health-origin") as GeoJSONSource | undefined)?.setData(originData());
  fitAll();
});
watch(() => props.selectedKey, () => { focusSelected(); });
onBeforeUnmount(() => { selectionGeneration += 1; resizeObserver?.disconnect(); map?.remove(); map = undefined; });
</script>

<template>
  <div class="health-care-map" :data-status="status" :data-base-unavailable="baseUnavailable">
    <div ref="host" class="health-care-map__canvas" :aria-label="t('nearbyStations.neighborhoodScore.healthMap.mapLabel')" />
    <button v-for="pin in pins" :key="pin.key" type="button" class="health-care-map__pin"
      :class="{ 'health-care-map__pin--selected': pin.selected }" :style="{ left: `${pin.x}px`, top: `${pin.y}px` }"
      :aria-label="t('nearbyStations.neighborhoodScore.healthMap.selectPlace', { name: pin.label })"
      :aria-pressed="pin.selected" @click="emit('select', pin.key)">{{ accesses.find(access => accessKey(access) === pin.key)?.marker }}</button>
    <p v-if="status !== 'ready'" class="health-care-map__notice" role="status">
      {{ t(status === 'loading' ? 'nearbyStations.neighborhoodScore.healthMap.loading' : 'nearbyStations.neighborhoodScore.healthMap.unavailable') }}
    </p>
    <p v-else-if="baseUnavailable" class="health-care-map__notice" role="status">{{ t('nearbyStations.neighborhoodScore.healthMap.baseUnavailable') }}</p>
  </div>
</template>

<style scoped>
.health-care-map { position: relative; width: 100%; height: 100%; min-height: 250px; overflow: hidden; background: #edf1ef; }
.health-care-map__canvas { position: absolute; inset: 0; }
.health-care-map__pin { position: absolute; z-index: 2; transform: translate(-50%, -50%); width: 36px; height: 36px; padding: 0; border: 3px solid #fff; border-radius: 50%; color: #fff; background: #2563eb; box-shadow: 0 1px 6px #10233d88; font: 750 13px/1 system-ui, sans-serif; cursor: pointer; touch-action: manipulation; }
.health-care-map__pin::before { position: absolute; inset: -7px; content: ""; }
.health-care-map__pin:hover, .health-care-map__pin:focus-visible, .health-care-map__pin--selected { outline: 3px solid #111827; outline-offset: 2px; background: #0f766e; }
.health-care-map__notice { position: absolute; inset: auto 10px 10px; margin: 0; padding: 7px 10px; border-radius: 7px; color: #202240; background: #ffffffed; box-shadow: 0 1px 5px #10233d33; font-size: .8rem; }
</style>
