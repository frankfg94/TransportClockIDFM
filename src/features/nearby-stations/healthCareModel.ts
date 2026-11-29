import type { NeighborhoodFact, NeighborhoodFactPlaceAccess } from "./neighborhood/contracts";
import type { NearbyWalkingRoute } from "./nearbyWalkingRoutes";

export interface HealthCareAccess extends NeighborhoodFactPlaceAccess {
  marker: number;
  proof: NeighborhoodFact["evidence"]["proof"];
  sourceName?: string;
  sourceUrl?: string;
  walkingRoute?: NearbyWalkingRoute;
}

/** Keep only structured positive facts and deduplicate by the stable place ID. */
export function collectHealthCareAccesses(
  facts: readonly NeighborhoodFact[],
  walkingRoutes: Readonly<Record<string, NearbyWalkingRoute | undefined>> = {},
): HealthCareAccess[] {
  const byPlaceAndMode = new Map<string, HealthCareAccess>();
  for (const fact of facts) {
    if (fact.category !== "health" || fact.polarity !== "positive") continue;
    for (const access of fact.healthPlaceAccesses ?? []) {
      if (!access.id.trim()) continue;
      const key = `${access.id}\u0000${access.mode}`;
      const candidate: HealthCareAccess = {
        ...access,
        ...(access.mode === "walking" && walkingRoutes[access.id] ? { walkingRoute: walkingRoutes[access.id] } : {}),
        factId: access.factId || fact.id,
        marker: 0,
        proof: fact.evidence.proof,
        ...(fact.evidence.sourceName ? { sourceName: fact.evidence.sourceName } : {}),
        ...(fact.evidence.sourceUrl ? { sourceUrl: fact.evidence.sourceUrl } : {}),
      };
      const current = byPlaceAndMode.get(key);
      if (!current || compareAccess(candidate, current) < 0) byPlaceAndMode.set(key, candidate);
    }
  }
  return [...byPlaceAndMode.values()]
    .sort(compareAccess)
    .map((access, index) => ({ ...access, marker: index + 1 }));
}

export function healthCareDurationSeconds(access: Pick<HealthCareAccess, "durationSeconds" | "minutes">): number | undefined {
  const seconds = access.durationSeconds ?? (access.minutes !== undefined ? access.minutes * 60 : undefined);
  return seconds !== undefined && Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

function compareAccess(left: HealthCareAccess, right: HealthCareAccess): number {
  return (healthCareDurationSeconds(left) ?? Infinity) - (healthCareDurationSeconds(right) ?? Infinity)
    || left.id.localeCompare(right.id, undefined, { numeric: true })
    || left.mode.localeCompare(right.mode);
}
