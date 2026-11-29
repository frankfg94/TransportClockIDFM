import type { NearbyJourney, NearbyJourneyPoint } from "./nearbyHeavyTransports";
import { isNearbyJourneyTransitSection, isNearbyJourneyWalkingSection } from "./nearbyJourneyTiming";
import type { NearbyWalkingRoute } from "./nearbyWalkingRoutes";

function validPoint(point: NearbyJourneyPoint): boolean {
  return !!point && Number.isFinite(point.lon) && Number.isFinite(point.lat)
    && Math.abs(point.lon) <= 180 && Math.abs(point.lat) <= 90;
}

export function reliableJourneyGeometry(journey: NearbyJourney, section: NearbyJourney["sections"][number]): boolean {
  if (!section.geometry || section.geometry.length < 2 || !section.geometry.every(validPoint)) return false;
  if (isNearbyJourneyWalkingSection(section)) return section.walkingProvider !== "straight-line" && section.finalLineAccess?.status !== "estimated";
  return isNearbyJourneyTransitSection(section) && journey.source !== "gtfs";
}

export function healthAccessRouteSegments(access: { walkingRoute?: NearbyWalkingRoute; journey?: NearbyJourney }) {
  const segments: { mode: "walking" | "transit"; points: readonly NearbyJourneyPoint[] }[] = [];
  const walk = access.walkingRoute;
  if (walk && !walk.fallback && walk.provider !== "straight-line" && walk.coordinates.length > 1 && walk.coordinates.every(validPoint)) {
    segments.push({ mode: "walking", points: walk.coordinates });
  }
  const journey = access.journey;
  if (journey) for (const section of journey.sections) {
    if (section.geometry && reliableJourneyGeometry(journey, section)) {
      segments.push({ mode: isNearbyJourneyWalkingSection(section) ? "walking" : "transit", points: section.geometry });
    }
  }
  return segments;
}
