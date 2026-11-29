import { describe, expect, it } from "vitest";
import type { NeighborhoodFact } from "../src/features/nearby-stations/neighborhood/contracts";
import { collectHealthCareAccesses, healthCareDurationSeconds } from "../src/features/nearby-stations/healthCareModel";

function fact(id: string, accesses: NonNullable<NeighborhoodFact["healthPlaceAccesses"]>, overrides: Partial<NeighborhoodFact> = {}): NeighborhoodFact {
  return {
    id, kind: "pharmaciesNearby", category: "health", polarity: "positive", family: id, priority: 1,
    healthPlaceAccesses: accesses,
    evidence: { proof: "direct", observedAt: 0, sourceName: "OSM" },
    ...overrides,
  };
}

describe("collectHealthCareAccesses", () => {
  it("expands an aggregate pharmacy fact into individually numbered places", () => {
    const accesses = collectHealthCareAccesses([fact("pharmacy-nearby", [
      { id: "node/8", factId: "pharmacy-nearby", name: "Pharmacie", kind: "pharmacy", lon: 2.2, lat: 48.8, minutes: 4, durationSeconds: 211, mode: "walking", estimated: false },
      { id: "way/9", factId: "pharmacy-nearby", name: "Pharmacie", kind: "pharmacy", lon: 2.3, lat: 48.9, minutes: 7, mode: "walking", estimated: true },
    ])]);
    expect(accesses.map(({ id, marker }) => [id, marker])).toEqual([["node/8", 1], ["way/9", 2]]);
    expect(accesses[0]).toMatchObject({ durationSeconds: 211, sourceName: "OSM", proof: "direct" });
    expect(healthCareDurationSeconds(accesses[1]!)).toBe(420);
  });

  it("keeps homonymous places distinct, preserves alternative access modes, and ignores negative or non-health facts", () => {
    const pharmacy = { id: "node/1", factId: "pharmacy-nearby", name: "Pharmacie Centrale", kind: "pharmacy" as const, minutes: 5, mode: "walking" as const, estimated: false };
    const accesses = collectHealthCareAccesses([
      fact("one", [pharmacy]),
      fact("duplicate", [{ ...pharmacy, factId: "duplicate", durationSeconds: 250 }]),
      fact("same-place-transit", [{ ...pharmacy, factId: "same-place-transit", mode: "transit", durationSeconds: 230 }]),
      fact("same-name", [{ ...pharmacy, id: "way/1" }]),
      fact("negative", [{ ...pharmacy, id: "negative" }], { polarity: "negative" }),
      fact("other-category", [{ ...pharmacy, id: "other" }], { category: "daily-life" }),
    ]);
    expect(accesses.map(({ id, mode }) => `${id}:${mode}`)).toEqual([
      "node/1:transit", "node/1:walking", "way/1:walking",
    ]);
    expect(accesses.find(({ mode }) => mode === "walking")).toMatchObject({ durationSeconds: 250 });
  });

  it("places unknown durations last without deriving them from translated labels", () => {
    const accesses = collectHealthCareAccesses([fact("health", [
      { id: "unknown", factId: "health", name: "Hôpital sans durée", kind: "hospital", mode: "walking", estimated: true },
      { id: "measured", factId: "health", name: "Pharmacie", kind: "pharmacy", durationSeconds: 0, mode: "walking", estimated: false },
    ])]);
    expect(accesses.map(({ id }) => id)).toEqual(["measured", "unknown"]);
  });
});
