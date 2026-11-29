import type { NearbyStationEntry } from "../nearby-stations/nearbyStations";
import { getCoordinatesDistanceMeters } from "../../services/distance";
import type { GlobalMapDashboardTarget } from "../transport-map/adapters/dashboard";
import { autoDashboardLimitSeconds } from "./eligibility";

export interface AutoDashboardCandidate extends GlobalMapDashboardTarget {
  key: string;
  straightLineMeters: number;
}

/** A walking matrix accepts 64 destinations. Reserve room for nearby modes
 * that would otherwise be crowded out by bus stops in dense areas. */
export function selectAutoDashboardRouteStations(
  candidates: readonly AutoDashboardCandidate[],
  previouslyVisible: ReadonlySet<string>,
): Array<{ id: string; lat: number; lon: number }> {
  const stations = new Map<string, { id: string; lat: number; lon: number }>();
  const nearestByMode = new Map<GlobalMapDashboardTarget["line"]["mode"], Set<string>>();
  for (const { line, station } of candidates) {
    const nearest = nearestByMode.get(line.mode) ?? new Set<string>();
    if (nearest.size >= 2) continue;
    nearest.add(station.id);
    nearestByMode.set(line.mode, nearest);
    stations.set(station.id, { id: station.id, lat: station.lat, lon: station.lon });
  }
  for (const { station } of candidates) {
    if (previouslyVisible.has(station.id)) {
      stations.set(station.id, { id: station.id, lat: station.lat, lon: station.lon });
    }
  }
  for (const { station } of candidates) {
    if (stations.size >= 64) break;
    stations.set(station.id, { id: station.id, lat: station.lat, lon: station.lon });
  }
  return [...stations.values()];
}

/** Select an actual physical stop for each supported line, independently. */
export function collectAutoDashboardCandidates(
  entries: readonly NearbyStationEntry[],
  origin: { lat: number; lon: number },
  maxDistanceMeters: number,
): AutoDashboardCandidate[] {
  const candidates = new Map<string, AutoDashboardCandidate>();
  for (const entry of entries) {
    for (const line of entry.lines) {
      if (autoDashboardLimitSeconds(line.mode) === undefined) continue;
      for (const station of entry.memberStations) {
        if (!station.lineIds.includes(line.id)) continue;
        const distance = getCoordinatesDistanceMeters(origin.lat, origin.lon, station.lat, station.lon);
        if (!Number.isFinite(distance) || distance > maxDistanceMeters) continue;
        const key = JSON.stringify([station.id, line.id]);
        candidates.set(key, { key, line, station, straightLineMeters: distance });
      }
    }
  }
  return [...candidates.values()].sort((a, b) =>
    a.straightLineMeters - b.straightLineMeters || a.key.localeCompare(b.key),
  );
}
