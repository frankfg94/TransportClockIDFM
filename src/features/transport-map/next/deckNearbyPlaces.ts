import { COORDINATE_SYSTEM } from "@deck.gl/core";
import { IconLayer } from "@deck.gl/layers";
import { h, render } from "vue";
import type { NearbyPlace } from "../../nearby-stations/nearbyPlaces";
import { isNearbyPlaceCommerce, isNearbyPlaceVisibleForGlobalLine, nearbyPlaceMarkerIconId, type NearbyPlaceMarkerIconId } from "../../nearby-stations/nearbyPlacePresentation";
import { PLACE_ICON_COMPONENTS } from "../../nearby-stations/useNearbyPlacePresenter";

export const NEARBY_PLACES_LAYER_ID = "transport-nearby-places";
export const DECK_NEARBY_PLACE_SIZE = 44;
export interface DeckNearbyPlace {
  place: NearbyPlace;
  position: [number, number];
  iconId: NearbyPlaceMarkerIconId;
}

// No camera dependency: Deck projects these geographic positions on the GPU.
export function prepareDeckNearbyPlaces(places: readonly NearbyPlace[], commerceOnly = false): DeckNearbyPlace[] {
  return places.filter(commerceOnly ? isNearbyPlaceCommerce : isNearbyPlaceVisibleForGlobalLine)
    .filter(place => Number.isFinite(place.lon) && Number.isFinite(place.lat))
    .map(place => ({ place, position: [place.lon, place.lat], iconId: nearbyPlaceMarkerIconId(place) }));
}

const icons = new Map<string, { url: string; width: number; height: number; mask: false }>();
export function deckNearbyPlaceIcon(id: NearbyPlaceMarkerIconId, color = "#4b5563") {
  const key = `${id}:${color}`;
  let icon = icons.get(key);
  if (!icon) {
    // Read the Lucide geometry once and paint it into a raster atlas entry.
    const container = document.createElement("div");
    render(h(PLACE_ICON_COMPONENTS[id]), container);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 88;
    const context = canvas.getContext("2d");
    if (context) {
      context.scale(2, 2);
      const face = context.createLinearGradient(0, 10, 0, 34);
      face.addColorStop(0, "#fff");
      face.addColorStop(.72, "#fff");
      face.addColorStop(1, "#edf0f5");
      context.fillStyle = face;
      context.shadowColor = "rgba(15,23,42,.30)";
      context.shadowBlur = 8;
      context.shadowOffsetY = 4;
      context.beginPath();
      context.arc(22, 22, 11.5, 0, Math.PI * 2);
      context.fill();
      context.shadowColor = "transparent";
      context.strokeStyle = "rgba(51,65,85,.22)";
      context.lineWidth = 1;
      context.stroke();
      context.translate(15, 15);
      context.scale(14 / 24, 14 / 24);
      context.strokeStyle = color;
      context.lineWidth = 2;
      context.lineCap = context.lineJoin = "round";
      for (const node of container.querySelector("svg")?.children ?? []) {
        const number = (name: string) => Number(node.getAttribute(name) ?? 0);
        if (node.localName === "path") {
          context.stroke(new Path2D(node.getAttribute("d") ?? ""));
          continue;
        }
        context.beginPath();
        switch (node.localName) {
          case "line": context.moveTo(number("x1"), number("y1")); context.lineTo(number("x2"), number("y2")); break;
          case "circle": context.arc(number("cx"), number("cy"), number("r"), 0, Math.PI * 2); break;
          case "ellipse": context.ellipse(number("cx"), number("cy"), number("rx"), number("ry"), 0, 0, Math.PI * 2); break;
          case "rect": context.roundRect(number("x"), number("y"), number("width"), number("height"), number("rx")); break;
          case "polygon":
          case "polyline": {
            const points = (node.getAttribute("points") ?? "").trim().split(/[\s,]+/u).map(Number);
            if (points.length < 4) continue;
            context.moveTo(points[0]!, points[1]!);
            for (let i = 2; i + 1 < points.length; i += 2) context.lineTo(points[i]!, points[i + 1]!);
            if (node.localName === "polygon") context.closePath();
            break;
          }
          default: continue;
        }
        context.stroke();
      }
    }
    render(null, container);
    icon = { url: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height, mask: false };
    icons.set(key, icon);
  }
  return icon;
}

export function createDeckNearbyPlacesLayer(data: readonly DeckNearbyPlace[]) {
  return new IconLayer<DeckNearbyPlace>({
    id: NEARBY_PLACES_LAYER_ID,
    data,
    coordinateSystem: COORDINATE_SYSTEM.LNGLAT,
    getPosition: record => record.position,
    getIcon: record => deckNearbyPlaceIcon(record.iconId),
    getSize: DECK_NEARBY_PLACE_SIZE,
    alphaCutoff: .025,
    sizeUnits: "pixels",
    billboard: true,
    pickable: true,
    parameters: { depthCompare: "always" },
  });
}
