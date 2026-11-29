import { getCoordinatesDistanceMeters } from "../../services/distance";
import type { UserGeolocationCoordinates } from "../../services/userGeolocationRuntime";
import { createStraightLineWalkingRoute, type NearbyWalkingRoute } from "../nearby-stations/nearbyWalkingRoutes";

export interface AutoDashboardFix {
  lat: number;
  lon: number;
  accuracy: number;
  timestamp: number;
}

type Point = Pick<AutoDashboardFix, "lat" | "lon">;

function distance(left: Point, right: Point): number {
  return getCoordinatesDistanceMeters(left.lat, left.lon, right.lat, right.lon);
}

export function readAutoDashboardFix(
  position: UserGeolocationCoordinates | undefined,
  now: number,
  maxAgeMs: number,
): AutoDashboardFix | undefined {
  if (!position) return undefined;
  const { latitude: lat, longitude: lon, accuracy, timestamp } = position;
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180 ||
      accuracy === null || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100 ||
      !Number.isFinite(timestamp) || timestamp > now || now - timestamp >= maxAgeMs) return undefined;
  return { lat, lon, accuracy, timestamp };
}

export function isAutoDashboardMovement(origin: AutoDashboardFix, point: AutoDashboardFix): boolean {
  return distance(origin, point) >= Math.max(100, Math.hypot(origin.accuracy, point.accuracy));
}

export function walkingMetrics(route: NearbyWalkingRoute, origin: Point, point: Point, station: Point) {
  if (route.fallback || route.provider === "straight-line") {
    const fallback = createStraightLineWalkingRoute(point, station);
    return { meters: fallback.distanceMeters, minutes: Math.ceil(fallback.durationSeconds / 60), estimated: true, straightLine: true };
  }
  const moved = distance(origin, point) >= 1;
  if (!moved) {
    return { meters: Math.round(route.distanceMeters), minutes: Math.ceil(route.durationSeconds / 60), estimated: false, straightLine: false };
  }
  // Between routed scans, adjust both metrics with the change in distance to
  // the stop. Mark the pair as estimated until a new route is calculated.
  const straightMeters = distance(point, station);
  const adjustedMeters = Math.max(straightMeters, route.distanceMeters + straightMeters - distance(origin, station));
  const secondsPerMeter = route.distanceMeters > 0 ? route.durationSeconds / route.distanceMeters : 60 / 80;
  return { meters: Math.round(adjustedMeters), minutes: Math.ceil(adjustedMeters * secondsPerMeter / 60), estimated: true, straightLine: false };
}
