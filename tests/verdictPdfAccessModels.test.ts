import { describe, expect, it } from "vitest";
import type { NeighborhoodFact, NeighborhoodScoreResult } from "../src/features/nearby-stations/neighborhood/contracts";
import type { NearbyJourney } from "../src/features/nearby-stations/nearbyHeavyTransports";
import type { HealthCareAccess } from "../src/features/nearby-stations/healthCareModel";
import { collectVerdictPdfEmploymentHubs, collectVerdictPdfGreenAccesses,
  createVerdictPdfEmploymentFeatures, createVerdictPdfGreenAccessFeatures, createVerdictPdfHealthAccessFeatures } from "../src/features/nearby-stations/verdictPdfAccessModels";

const origin = { lon: 2.3, lat: 48.8 };
const point = (offset: number) => ({ lon: origin.lon + offset, lat: origin.lat + offset / 2 });
const walking = (to: string, offset: number) => ({ type: "walking", mode: "pedestrian", durationSeconds: 180,
  walkingProvider: "ign-bdtopo", fromName: "Adresse", toName: to, geometry: [origin, point(offset)] });
const transit = (line: string, mode: "RER" | "METRO", from: string, to: string, start: number, end: number) => ({
  type: "public_transport", mode: "public_transport", lineId: line, lineCode: line, lineMode: mode, durationSeconds: 900,
  fromName: from, toName: to, geometry: [point(start), point(end)],
});
const journey = (destination: string, station: string, lines: readonly string[], offset: number): NearbyJourney => ({
  durationSeconds: 1_500 + offset * 60,
  transferCount: lines.length - 1,
  sections: [walking("Gare", 0.001), ...lines.map((line, index) => transit(line, index ? "METRO" : "RER",
    index ? station : "Gare", index ? destination : station, index * 0.01 + 0.001, index * 0.01 + 0.006))],
});
function fact(id: string, overrides: Partial<NeighborhoodFact>): NeighborhoodFact {
  return { id, kind: "employmentHubContext", category: "transport", polarity: "neutral", family: `employment-hub:${id}`,
    priority: 1, evidence: { proof: "direct", observedAt: 0 }, ...overrides };
}

describe("Verdict PDF access models", () => {
  it("collects three already-computed employment journeys and unavailable hubs without routing", () => {
    const facts = [
      fact("west", { labelValues: { destination: "Pôle Ouest", station: "Massy-Palaiseau · quai B", duration: 26 },
        travel: { journey: journey("Pôle Ouest", "Massy-Palaiseau", ["RER B", "M18"], 1) } }),
      fact("east", { labelValues: { destination: "Pôle Est", station: "Les Peintres", duration: 34 },
        travel: { journey: journey("Pôle Est", "Les Peintres", ["RER C", "M14"], 2) } }),
      fact("north", { labelValues: { destination: "Pôle Nord", station: "Gare du Nord", duration: 41 },
        travel: { journey: journey("Pôle Nord", "Gare du Nord", ["RER B"], 3) } }),
      fact("closed", { kind: "employmentHubUnavailable", label: "Trajet indisponible", labelValues: { destination: "Pôle sans accès" } }),
    ];
    const result = { neutralFacts: facts, categories: [{ id: "transport", neutralFacts: facts }] } as unknown as NeighborhoodScoreResult;
    const hubs = collectVerdictPdfEmploymentHubs(result);
    expect(hubs.map(hub => [hub.id, hub.marker, hub.status])).toEqual([
      ["west", 1, "ready"], ["east", 2, "ready"], ["north", 3, "ready"], ["closed", 4, "unavailable"],
    ]);
    expect(hubs[0]).toMatchObject({ station: "Massy-Palaiseau · quai B",
      stops: ["Adresse", "Gare", "Massy-Palaiseau", "Pôle Ouest"], transfers: 1 });
    const features = createVerdictPdfEmploymentFeatures(hubs);
    expect(new Set(features.features.map(feature => feature.properties?.id))).toEqual(new Set(["west", "east", "north"]));
    expect(new Set(features.features.map(feature => feature.properties?.color)).size).toBe(3);
    expect(new Set(features.features.map(feature => feature.properties?.offset)).size).toBeGreaterThan(1);
  });

  it("includes the selected Châtelet fact alongside employment benchmark facts", () => {
    const chatelet = { ...fact("chatelet", {}), family: "chatelet-access", kind: "chateletUnder45", polarity: "positive" };
    const west = fact("west", { labelValues: { destination: "Pôle Ouest" } });
    const result = { neutralFacts: [west], categories: [{ id: "transport", positiveFacts: [chatelet],
      negativeFacts: [], neutralFacts: [west] }] } as unknown as NeighborhoodScoreResult;
    expect(collectVerdictPdfEmploymentHubs(result).map(hub => hub.name)).toEqual(["Châtelet", "Pôle Ouest"]);
  });

  it("uses available line shapes and omits endpoint-only employment links", () => {
    const start = point(0.001);
    const interchange = point(0.01);
    const destination = point(0.02);
    const gtfsJourney: NearbyJourney = { source: "gtfs", durationSeconds: 1_500, transferCount: 0, sections: [
      { type: "walking", mode: "pedestrian", durationSeconds: 120, walkingProvider: "ign-bdtopo",
        fromPoint: origin, toPoint: start, geometry: [origin, start], fromName: "Adresse", toName: "Gare" },
      { type: "public_transport", mode: "public_transport", lineId: "IDFM:C01743", lineCode: "B", lineMode: "RER",
        durationSeconds: 900, fromPoint: start, toPoint: interchange, fromName: "Gare", toName: "Correspondance" },
      { type: "public_transport", mode: "public_transport", lineId: "IDFM:C01742", lineCode: "A", lineMode: "RER",
        durationSeconds: 600, fromPoint: interchange, toPoint: destination, fromName: "Correspondance", toName: "Pôle" },
    ] };
    const result = { neutralFacts: [fact("west", { labelValues: { destination: "Pôle Ouest", station: "La Défense" },
      travel: { journey: gtfsJourney } })], categories: [{ id: "transport", neutralFacts: [] }] } as unknown as NeighborhoodScoreResult;
    const [hub] = collectVerdictPdfEmploymentHubs(result);
    expect(hub).toBeDefined();

    const shape = [start, point(0.004), interchange];
    const calculated = createVerdictPdfEmploymentFeatures([hub!], section => section.lineCode === "B" ? shape : undefined);
    expect(calculated.features.map(feature => feature.properties?.sectionIndex)).toEqual([0, 1]);
    expect(calculated.features.find(feature => feature.properties?.sectionIndex === 1)?.geometry.coordinates).toEqual(
      shape.map(({ lon, lat }) => [lon, lat]));
    expect(calculated.features.some(feature => feature.properties?.sectionIndex === 2)).toBe(false);

    const withoutTransitShape = createVerdictPdfEmploymentFeatures([hub!]);
    expect(withoutTransitShape.features.map(feature => feature.properties?.sectionIndex)).toEqual([0]);
  });

  it("keeps green places linked to structured facts and ranks measured accesses before estimated ones", () => {
    const estimated = { id: "park-estimated", scope: "park", version: "v1" } as const;
    const measured = { id: "park-measured", scope: "woodland", version: "v1", lon: 2.31, lat: 48.805 } as const;
    const facts = [
      { greenMap: estimated, greenSpaceAccess: { name: "Square estimé", walkingMinutes: 2, estimated: true },
        evidence: { proof: "derived", observedAt: 0 } },
      { greenMap: measured, greenSpaceAccess: { name: "Bois mesuré", walkingMinutes: 12, estimated: false },
        evidence: { proof: "direct", observedAt: 0, sourceName: "Nature" } },
    ] as unknown as NeighborhoodFact[];
    const result = { categories: [{ id: "nature-leisure", positiveFacts: facts }] } as unknown as NeighborhoodScoreResult;
    const accesses = collectVerdictPdfGreenAccesses(result);
    expect(accesses.map(access => [access.id, access.marker])).toEqual([["park-measured", 1], ["park-estimated", 2]]);
    expect(accesses[0]?.sourceName).toBe("Nature");
    expect(createVerdictPdfGreenAccessFeatures(accesses).features).toHaveLength(0);
  });

  it("maps a nearby woodland edge when access to the main woodland is unconfirmed", () => {
    const edge = fact("verrieres-edge", { kind: "woodlandWalking", category: "nature-leisure",
      greenMap: { scope: "woodland", id: "verrieres", version: "v1", ...origin },
      labelValues: { name: "Forêt de Verrières", minutes: 8 } });
    const far = { ...edge, greenMap: { ...edge.greenMap, id: "far" }, labelValues: { minutes: 65 } };
    const category = { id: "nature-leisure", positiveFacts: [] as NeighborhoodFact[], neutralFacts: [edge, far] };
    const accesses = collectVerdictPdfGreenAccesses({ categories: [category] } as unknown as NeighborhoodScoreResult);
    expect(accesses).toHaveLength(1);
    expect(accesses[0]).toMatchObject({ id: "verrieres", woodlandEdgeOnly: true, walking: { durationSeconds: 480 } });
    expect(accesses[0]?.point).toBeUndefined();
    const main = { ...edge, kind: "woodlandMainWalking", polarity: "positive", labelValues: { ...edge.labelValues, minutes: 20 } };
    category.positiveFacts.push(main as NeighborhoodFact);
    const confirmed = collectVerdictPdfGreenAccesses({ categories: [category] } as unknown as NeighborhoodScoreResult);
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]?.woodlandEdgeOnly).toBeUndefined();
    expect(confirmed[0]?.walking?.durationSeconds).toBe(1200);
  });

  it("retains only reliable geometry for health and green access paths", () => {
    const synthetic = journey("Pôle", "Gare", ["RER B"], 1);
    const gtfsJourney = { ...synthetic, source: "gtfs" as const };
    const access = (id: string, route: NearbyJourney): HealthCareAccess => ({ id, factId: id, name: "Hôpital", kind: "hospital",
      lon: 2.31, lat: 48.805, minutes: 20, durationSeconds: 1_200, mode: "transit", estimated: false,
      marker: id === "navitia" ? 1 : 2, proof: "direct", journey: route });
    const features = createVerdictPdfHealthAccessFeatures([access("navitia", synthetic), access("gtfs", gtfsJourney)]);
    expect(features.features.filter(feature => feature.properties?.mode === "transit").map(feature => feature.properties?.id)).toEqual(["navitia"]);
    expect(features.features.filter(feature => feature.properties?.mode === "walking")).toHaveLength(2);
    expect(collectVerdictPdfGreenAccesses({ categories: [] } as unknown as NeighborhoodScoreResult)).toEqual([]);
  });
});
