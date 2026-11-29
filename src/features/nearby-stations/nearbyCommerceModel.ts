import { scorePlace } from "./neighborhood/places";
import type { TranslationKey } from "../../i18n";
import type { NearbyPlace } from "./nearbyPlaces";
import type { NeighborhoodWalkingMetrics } from "./neighborhood/contracts";
import {
  isNearbyPlaceCommerce,
  nearbyPlaceDisplayName,
  nearbyPlaceMarkerColor,
  nearbyPlaceMarkerIconId,
  nearbyPlaceTypeKey,
  resolveNearbyPlaceGroupId,
} from "./nearbyPlacePresentation";

export const NEARBY_COMMERCE_RADIUS_METERS = 1_200;
export const NEARBY_COMMERCE_MAX_SECONDS = 15 * 60;

export interface NearbyCommercePoint {
  id: string;
  lon: number;
  lat: number;
  name: string;
  category: NearbyPlace["category"];
  groupId: ReturnType<typeof resolveNearbyPlaceGroupId>;
  iconId: ReturnType<typeof nearbyPlaceMarkerIconId>;
  color: string;
  typeKey: TranslationKey;
  walkingSeconds: number;
  estimated: boolean;
  band: NearbyCommerceBand;
}

export type NearbyCommerceBand = 5 | 10 | 15;

export interface NearbyCommerceBandSummary {
  minutes: NearbyCommerceBand;
  total: number;
  categories: {
    id: string;
    labelKey: TranslationKey;
    iconId: NearbyCommercePoint["iconId"];
    color: string;
    count: number;
  }[];
}

export interface NearbyCommerceModel {
  status: "ready" | "unavailable";
  radiusMeters: number;
  points: NearbyCommercePoint[];
  bands: NearbyCommerceBandSummary[];
  routedCount: number;
  estimatedCount: number;
  unknownCount: number;
  sourceCoverage: "nearby-communes" | "unavailable";
}

export function nearbyCommerceBandForSeconds(seconds: number): NearbyCommerceBand | undefined {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > NEARBY_COMMERCE_MAX_SECONDS) return undefined;
  return seconds <= 300 ? 5 : seconds <= 600 ? 10 : 15;
}

/** One address-scoped source for the local map, totals and walking-time legend. */
export function buildNearbyCommerceModel(input: {
  places: readonly NearbyPlace[];
  walkingRoutes: Readonly<Record<string, NeighborhoodWalkingMetrics | undefined>>;
  routesMatchOrigin: boolean;
  placesLoaded: boolean;
  radiusMeters?: number;
}): NearbyCommerceModel {
  const radiusMeters = Math.max(0, input.radiusMeters ?? NEARBY_COMMERCE_RADIUS_METERS);
  const bands: NearbyCommerceBandSummary[] = ([5, 10, 15] as const).map(minutes => ({ minutes, total: 0, categories: [] }));
  if (!input.placesLoaded) return {
    status: "unavailable", radiusMeters, points: [], bands, routedCount: 0, estimatedCount: 0, unknownCount: 0,
    sourceCoverage: "unavailable",
  };

  const unique = new Map<string, NearbyPlace>();
  for (const place of input.places) {
    if (isNearbyPlaceCommerce(place) && !unique.has(place.id)) unique.set(place.id, place);
  }
  const points: NearbyCommercePoint[] = [];
  let routedCount = 0;
  let estimatedCount = 0;
  let unknownCount = 0;
  for (const place of unique.values()) {
    if (!Number.isFinite(place.lon) || !Number.isFinite(place.lat) || !Number.isFinite(place.distanceMeters) || place.distanceMeters < 0) {
      unknownCount += 1;
      continue;
    }
    const candidate = input.routesMatchOrigin ? input.walkingRoutes[place.id] : undefined;
    const walking = scorePlace(place, candidate);
    const isRouted = walking.routed;
    if (!isRouted && place.distanceMeters > radiusMeters) continue;
    const walkingSeconds = walking.durationSeconds ?? walking.minutes * 60;
    const band = nearbyCommerceBandForSeconds(walkingSeconds);
    if (!band) continue;
    if (isRouted) routedCount += 1;
    else estimatedCount += 1;
    points.push({
      id: place.id,
      lon: place.lon,
      lat: place.lat,
      name: nearbyPlaceDisplayName(place, () => ""),
      category: place.category,
      groupId: resolveNearbyPlaceGroupId(place),
      iconId: nearbyPlaceMarkerIconId(place),
      color: nearbyPlaceMarkerColor(place.category),
      typeKey: nearbyPlaceTypeKey(place),
      walkingSeconds,
      estimated: !isRouted,
      band,
    });
  }
  points.sort((left, right) => left.walkingSeconds - right.walkingSeconds || left.id.localeCompare(right.id));
  for (const point of points) {
    const band = bands.find(candidate => candidate.minutes === point.band)!;
    band.total += 1;
    const id = `${point.typeKey}:${point.iconId}`;
    const category = band.categories.find(candidate => candidate.id === id);
    if (category) category.count += 1;
    else band.categories.push({ id, labelKey: point.typeKey, iconId: point.iconId, color: point.color, count: 1 });
  }
  for (const band of bands) band.categories.sort((left, right) => right.count - left.count || left.labelKey.localeCompare(right.labelKey));
  return {
    status: "ready", radiusMeters, points, bands, routedCount, estimatedCount, unknownCount,
    sourceCoverage: "nearby-communes",
  };
}
