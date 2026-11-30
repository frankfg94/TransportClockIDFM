import type { Map as MapLibreMap } from "maplibre-gl";

type MapLibreDeckCompatibility = MapLibreMap & {
  painter?: { transform?: unknown };
  transform?: unknown;
};

/**
 * @deck.gl/mapbox reads the Mapbox-compatible `map.transform` field from its
 * interleaved custom-layer callback. MapLibre 6 keeps the same transform on
 * its painter instead. Expose a getter only on the local MapLibre instance so
 * Deck can keep the shared WebGL2 context without changing MapLibre's normal
 * camera, tile-cache, or rendering defaults.
 */
export function installDeckMapLibreCompatibility(activeMap: MapLibreMap): void {
  const compatibleMap = activeMap as MapLibreDeckCompatibility;
  if (compatibleMap.transform || !compatibleMap.painter?.transform) return;
  Object.defineProperty(compatibleMap, "transform", {
    configurable: true,
    enumerable: false,
    get: () => compatibleMap.painter?.transform,
  });
}
