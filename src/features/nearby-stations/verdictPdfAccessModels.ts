import { healthAccessRouteSegments, reliableJourneyGeometry } from "./accessRouteGeometry";
export { reliableJourneyGeometry } from "./accessRouteGeometry";
import type { Feature, FeatureCollection, LineString } from "geojson";
import type { GreenMapReference, GreenPoint } from "../../../shared/natureInCity";
import type { NeighborhoodFact, NeighborhoodGreenSpaceJourney, NeighborhoodScoreResult } from "./neighborhood/contracts";
import type { NearbyJourney, NearbyJourneyPoint, NearbyJourneySection } from "./nearbyHeavyTransports";
import { analyzeNearbyJourneyTiming, isNearbyJourneyTransitSection, isNearbyJourneyWalkingSection,
  isNearbyJourneyWaitingSection } from "./nearbyJourneyTiming";
import { collectHealthCareAccesses, type HealthCareAccess } from "./healthCareModel";
import type { NearbyWalkingRoute } from "./nearbyWalkingRoutes";
import { WOODLAND_ACCESS_RULE } from "./neighborhood/criteria/greenSpaceFactRules";

export interface VerdictPdfGreenAccess {
  id: string;
  marker: number;
  reference: Extract<GreenMapReference, { scope: "park" | "woodland" }>;
  name: string;
  point?: GreenPoint;
  woodlandEdgeOnly?: boolean;
  walking?: { durationSeconds: number; estimated: boolean; route?: NearbyWalkingRoute };
  transit?: { durationSeconds: number; elapsedSeconds: number; journey: NearbyJourney; station?: string; lines: readonly string[]; estimated: boolean };
  sourceName?: string;
  sourceUrl?: string;
}

export interface VerdictPdfEmploymentHub {
  id: string;
  marker: number;
  name: string;
  station?: string;
  status: "ready" | "unavailable";
  journey?: NearbyJourney;
  destination?: GreenPoint;
  durationSeconds?: number;
  elapsedSeconds?: number;
  initialWaitSeconds?: number;
  walkingSeconds?: number;
  transfers?: number;
  stops: readonly string[];
  reason?: string;
}

export function collectVerdictPdfGreenAccesses(
  result: NeighborhoodScoreResult,
  greenJourneys: readonly NeighborhoodGreenSpaceJourney[] = [],
): VerdictPdfGreenAccess[] {
  const facts = result.categories.filter(category => category.id === "nature-leisure")
    .flatMap(category => [
      ...category.positiveFacts.filter(fact => fact.greenMap?.scope === "park" || fact.greenMap?.scope === "woodland"),
      ...(category.neutralFacts ?? []).filter(fact => fact.kind === "woodlandWalking" && fact.greenMap?.scope === "woodland"
        && typeof fact.labelValues?.minutes === "number" && fact.labelValues.minutes >= 0
        && fact.labelValues.minutes <= WOODLAND_ACCESS_RULE.walkingMaxMinutes),
    ]);
  const stateById = new Map<string, NeighborhoodGreenSpaceJourney>();
  for (const state of greenJourneys) {
    const id = state.greenSpace.woodlandMap?.id ?? state.greenSpace.parkMap?.id ?? state.greenSpace.id;
    if (!stateById.has(id)) stateById.set(id, state);
    for (const alias of state.greenSpace.parkAliases ?? []) if (!stateById.has(alias)) stateById.set(alias, state);
  }
  const byId = new Map<string, { reference: VerdictPdfGreenAccess["reference"]; name: string; fact: NeighborhoodFact;
    walk?: VerdictPdfGreenAccess["walking"]; transit?: VerdictPdfGreenAccess["transit"]; point?: GreenPoint }>();
  for (const fact of facts) {
    const reference = fact.greenMap;
    if (!reference || (reference.scope !== "park" && reference.scope !== "woodland")) continue;
    const id = reference.id;
    const state = stateById.get(id);
    const name = String(fact.greenSpaceAccess?.name ?? fact.labelValues?.name ?? fact.labelValues?.park
      ?? state?.greenSpace.name ?? fact.label ?? id).trim();
    if (!name) continue;
    const current = byId.get(id);
    const woodlandEdgeOnly = fact.polarity === "neutral";
    if (woodlandEdgeOnly && current) continue;
    const access = fact.greenSpaceAccess;
    const labelMinutes = fact.labelValues?.minutes;
    const labelDescribesWalk = reference.scope !== "woodland" || fact.kind === "woodlandWalking" || fact.kind === "woodlandMainWalking";
    const factWalk = access?.walkingMinutes ?? (labelDescribesWalk && typeof labelMinutes === "number" ? labelMinutes : undefined);
    const stateWalk = state?.greenSpace.walkingMinutes;
    const walkMinutes = reference.scope === "woodland" ? factWalk : stateWalk ?? factWalk;
    const gardenRoute = state?.garden?.entranceRoute;
    const walking = typeof walkMinutes === "number" && Number.isFinite(walkMinutes) && walkMinutes >= 0
      ? { durationSeconds: gardenRoute?.durationSeconds ?? walkMinutes * 60,
        estimated: access?.estimated ?? (stateWalk === undefined && !fact.evidence.sourceKey),
        ...(gardenRoute ? { route: gardenRoute } : {}) }
      : current?.walk;
    const journey = woodlandEdgeOnly ? undefined : state?.journeys[0] ?? fact.travel?.journey ?? current?.transit?.journey;
    const timing = journey ? analyzeNearbyJourneyTiming(journey) : undefined;
    const summaryTransit = journey?.sections.filter(isNearbyJourneyTransitSection) ?? [];
    const transit = journey && timing ? {
      durationSeconds: timing.scoreSeconds,
      elapsedSeconds: timing.elapsedSeconds,
      journey,
      station: summaryTransit.at(-1)?.toName,
      lines: [...new Set(summaryTransit.map(section => section.lineCode || section.lineId).filter((line): line is string => Boolean(line)))],
      estimated: journey.sections.some(section => section.timingSource === "estimated"
        || isNearbyJourneyWalkingSection(section) && (section.walkingProvider === "straight-line" || section.finalLineAccess?.status === "estimated")),
    } : current?.transit;
    const sectionPoint = [...(journey?.sections ?? [])].reverse().flatMap(section => {
      const point = section.toPoint ?? section.geometry?.at(-1);
      return point && validPoint(point) ? [point] : [];
    })[0];
    const point = sectionPoint ?? gardenRoute?.coordinates.at(-1) ?? state?.greenSpace
      ?? (reference.scope === "woodland" ? reference.mainAccess
        : "lat" in reference && "lon" in reference ? reference : undefined) ?? current?.point;
    if (!current) byId.set(id, { reference, name, fact, walk: walking, transit, point });
    else {
      current.walk = fasterAccess(walking, current.walk);
      current.transit = fasterJourney(transit, current.transit);
      current.point ??= point;
      if (current.fact.evidence.proof === "derived" && fact.evidence.proof === "direct") current.fact = fact;
    }
  }
  const ordered = [...byId.entries()].map(([id, value]) => ({ id, ...value }))
    .sort((a, b) => greenAccessRank(a.walk, a.transit) - greenAccessRank(b.walk, b.transit)
      || greenBestDuration(a.walk, a.transit) - greenBestDuration(b.walk, b.transit)
      || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id));
  return ordered.map((entry, index) => ({ id: entry.id, marker: index + 1, reference: entry.reference, name: entry.name,
    ...(entry.fact.polarity === "neutral" ? { woodlandEdgeOnly: true } : {}),
    ...(entry.point ? { point: entry.point } : {}), ...(entry.walk ? { walking: entry.walk } : {}),
    ...(entry.transit ? { transit: entry.transit } : {}),
    ...(entry.fact.evidence.sourceName ? { sourceName: entry.fact.evidence.sourceName } : {}),
    ...(entry.fact.evidence.sourceUrl ? { sourceUrl: entry.fact.evidence.sourceUrl } : {}),
  }));
}

export function collectVerdictPdfEmploymentHubs(result: NeighborhoodScoreResult): VerdictPdfEmploymentHub[] {
  const transport = result.categories.find(category => category.id === "transport");
  const categoryFacts = transport ? [...(transport.positiveFacts ?? []), ...(transport.negativeFacts ?? []), ...transport.neutralFacts] : [];
  const facts = [...new Map([...categoryFacts, ...result.neutralFacts]
    .filter(fact => fact.kind === "employmentHubContext" || fact.kind === "employmentHubUnavailable" || fact.family === "chatelet-access")
    .map(fact => [fact.family, fact])).values()];
  const sorted = facts.map(fact => {
    const journey = fact.travel?.journey;
    const chatelet = fact.family === "chatelet-access";
    const timing = journey ? analyzeNearbyJourneyTiming(journey) : undefined;
    const transitSections = journey?.sections.filter(isNearbyJourneyTransitSection) ?? [];
    const stops = uniqueConsecutive((journey?.sections ?? []).flatMap(section => [section.fromName, section.toName]
      .filter((name): name is string => Boolean(name?.trim()))));
    const points = [...(journey?.sections ?? [])].reverse().flatMap(section => {
      const point = section.toPoint ?? section.geometry?.at(-1);
      return point && validPoint(point) ? [point] : [];
    });
    const walkingSeconds = journey?.sections.filter(isNearbyJourneyWalkingSection)
      .reduce((total, section) => total + Math.max(0, section.durationSeconds), 0);
    const durationSeconds = timing?.scoreSeconds ?? numericValue(fact.labelValues?.duration) * 60;
    return {
      id: fact.family.replace(/^employment-hub:/u, ""), marker: 0,
      name: chatelet ? "Châtelet" : String(fact.labelValues?.destination ?? fact.label ?? fact.family),
      station: typeof fact.labelValues?.station === "string" ? fact.labelValues.station
        : chatelet ? transitSections.at(-1)?.toName : undefined,
      status: journey ? "ready" as const : "unavailable" as const,
      ...(journey ? { journey } : {}), ...(points[0] ? { destination: points[0] } : {}),
      ...(Number.isFinite(durationSeconds) ? { durationSeconds } : {}),
      ...(timing ? { elapsedSeconds: timing.elapsedSeconds, initialWaitSeconds: timing.initialWaitSeconds } : {}),
      ...(walkingSeconds !== undefined ? { walkingSeconds } : {}),
      ...(journey ? { transfers: Number.isFinite(journey.transferCount) ? journey.transferCount : Math.max(0, transitSections.length - 1) } : {}),
      stops,
      ...(fact.kind === "employmentHubUnavailable" ? { reason: fact.label ?? (typeof fact.labelValues?.reason === "string" ? fact.labelValues.reason : undefined) } : {}),
    };
  }).sort((a, b) => (a.durationSeconds ?? Infinity) - (b.durationSeconds ?? Infinity) || a.id.localeCompare(b.id));
  return sorted.map((entry, index) => ({ ...entry, marker: index + 1 }));
}

export function createVerdictPdfHealthAccessFeatures(accesses: readonly HealthCareAccess[]): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = [];
  for (const [index, access] of accesses.entries()) {
    const color = healthAccessRouteColors[index % healthAccessRouteColors.length]!;
    for (const segment of healthAccessRouteSegments(access)) {
      features.push({ type: "Feature", properties: { id: access.id, mode: segment.mode, marker: access.marker, color },
        geometry: { type: "LineString", coordinates: segment.points.map(point => [point.lon, point.lat]) } });
    }
  }
  return { type: "FeatureCollection", features };
}

export function createVerdictPdfGreenAccessFeatures(accesses: readonly VerdictPdfGreenAccess[]): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = [];
  for (const access of accesses) {
    const color = healthAccessRouteColors[(access.marker - 1) % healthAccessRouteColors.length]!;
    if (access.walking?.route?.provider !== "straight-line") {
      const coordinates = access.walking?.route?.coordinates.filter(validPoint).map(point => [point.lon, point.lat] as [number, number]) ?? [];
      if (coordinates.length > 1) features.push({ type: "Feature", properties: { id: access.id, mode: "walking", marker: access.marker, color },
        geometry: { type: "LineString", coordinates } });
    }
    if (access.transit?.journey) for (const section of access.transit.journey.sections) {
      if (!reliableJourneyGeometry(access.transit.journey, section)) continue;
      const coordinates = section.geometry!.filter(validPoint).map(point => [point.lon, point.lat] as [number, number]);
      if (coordinates.length > 1) features.push({ type: "Feature", properties: { id: access.id,
        mode: isNearbyJourneyWalkingSection(section) ? "walking" : "transit", marker: access.marker, color }, geometry: { type: "LineString", coordinates } });
    }
  }
  return { type: "FeatureCollection", features };
}

export type VerdictPdfEmploymentTransitPathResolver = (section: NearbyJourneySection) => readonly NearbyJourneyPoint[] | undefined;

export function createVerdictPdfEmploymentFeatures(hubs: readonly VerdictPdfEmploymentHub[],
  transitPath?: VerdictPdfEmploymentTransitPathResolver): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = [];
  for (const [index, hub] of hubs.entries()) {
    const journey = hub.journey;
    if (!journey) continue;
    for (const [sectionIndex, section] of journey.sections.entries()) {
      if (isNearbyJourneyWaitingSection(section) || section.durationSeconds <= 0) continue;
      const walking = isNearbyJourneyWalkingSection(section);
      const transit = isNearbyJourneyTransitSection(section);
      if (!walking && !transit) continue;
      const reliable = reliableJourneyGeometry(journey, section);
      const shape = reliable ? section.geometry : transit ? transitPath?.(section) : undefined;
      if (!shape || shape.length < 2 || !shape.every(validPoint)) continue;
      const coordinates = shape.map(point => [point.lon, point.lat]);
      features.push({ type: "Feature", properties: { id: hub.id, marker: hub.marker,
        color: employmentRouteColors[index % employmentRouteColors.length], offset: (index - (hubs.length - 1) / 2) * 1.2,
        mode: walking ? "walking" : "transit", sectionIndex }, geometry: { type: "LineString", coordinates } });
    }
  }
  return { type: "FeatureCollection", features };
}

export const employmentRouteColors = ["#165D9C", "#9D174D", "#8A4B08", "#087E6D", "#673AB7", "#C2410C"] as const;
export const healthAccessRouteColors = ["#1769aa", "#b42358", "#9a5a0a", "#087e6d", "#6842b8", "#c24b16", "#4f6f18"] as const;

function greenAccessRank(walking: VerdictPdfGreenAccess["walking"], transit: VerdictPdfGreenAccess["transit"]): number {
  if (walking && !walking.estimated || transit && !transit.estimated) return 0;
  if (walking || transit) return 1;
  return 2;
}
function greenBestDuration(walking: VerdictPdfGreenAccess["walking"], transit: VerdictPdfGreenAccess["transit"]): number {
  const measured = [walking && !walking.estimated ? walking.durationSeconds : Infinity,
    transit && !transit.estimated ? transit.elapsedSeconds : Infinity];
  const reliable = Math.min(...measured);
  return Number.isFinite(reliable) ? reliable : Math.min(walking?.durationSeconds ?? Infinity, transit?.elapsedSeconds ?? Infinity);
}
function fasterAccess<T extends { durationSeconds: number }>(candidate: T | undefined, current: T | undefined): T | undefined {
  if (!candidate) return current;
  if (!current || candidate.durationSeconds < current.durationSeconds
    || (candidate.durationSeconds === current.durationSeconds && "estimated" in candidate && candidate.estimated === false)) return candidate;
  return current;
}
function fasterJourney<T extends { elapsedSeconds: number }>(candidate: T | undefined, current: T | undefined): T | undefined {
  return !candidate || current && current.elapsedSeconds <= candidate.elapsedSeconds ? current : candidate;
}
function numericValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : Infinity;
}
function validPoint(point: GreenPoint | undefined): point is GreenPoint {
  return !!point && Number.isFinite(point.lon) && Number.isFinite(point.lat)
    && Math.abs(point.lon) <= 180 && Math.abs(point.lat) <= 90;
}
function uniqueConsecutive(values: readonly string[]): string[] {
  return values.reduce<string[]>((result, value) => { if (result.at(-1) !== value) result.push(value); return result; }, []);
}
