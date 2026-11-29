import { describe, expect, it } from "vitest";
import { clusterNearbyPlaceMarkers, NEARBY_PLACE_CLUSTER_CELL_SIZE_CSS_PX } from "../src/features/nearby-stations/nearbyPlaceClustering";

function entry(id: string, order: number, worldX: number, worldY: number) {
  return { place: { id }, order, worldX, worldY };
}

describe("nearby place marker clusters", () => {
  it("combines dense markers into a countable cell and leaves isolated places intact", () => {
    const groups = clusterNearbyPlaceMarkers([
      entry("one", 0, 0.501, 0.401),
      entry("two", 1, 0.502, 0.4015),
      entry("three", 2, 0.5025, 0.402),
      entry("four", 3, 0.503, 0.4025),
      entry("five", 4, 0.5035, 0.403),
      entry("six", 5, 0.58, 0.45),
    ], 1_000);

    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ kind: "cluster", order: 0 });
    expect(groups[0]?.kind === "cluster" ? groups[0].items.map(item => item.place.id) : []).toEqual(["one", "two", "three", "four", "five"]);
    expect(groups[1]).toMatchObject({ kind: "place", item: { place: { id: "six" } } });
  });

  it("keeps one to four places individually selectable and splits a dense cell at five", () => {
    const places = [entry("west", 0, 0.45, 0.4), entry("east", 1, 0.451, 0.401),
      entry("north", 2, 0.452, 0.4), entry("south", 3, 0.451, 0.402), entry("fifth", 4, 0.453, 0.401)];
    const far = clusterNearbyPlaceMarkers(places, 1_000);
    const close = clusterNearbyPlaceMarkers(places, 20_000);

    expect(far[0]?.kind).toBe("cluster");
    expect(close.every(group => group.kind === "place")).toBe(true);
    if (far[0]?.kind === "cluster") {
      const cellStart = Math.floor(places[0]!.worldX * 1_000 / NEARBY_PLACE_CLUSTER_CELL_SIZE_CSS_PX)
        * NEARBY_PLACE_CLUSTER_CELL_SIZE_CSS_PX / 1_000;
      expect(far[0].centerWorldX).toBeGreaterThanOrEqual(cellStart);
      expect(far[0].centerWorldX).toBeLessThan(cellStart + NEARBY_PLACE_CLUSTER_CELL_SIZE_CSS_PX / 1_000);
    }
  });

  it.each([1, 2, 4])("fans out %i coincident places without losing their stable identities", count => {
    const places = Array.from({ length: count }, (_, index) => entry(`place-${index}`, index, .5, .5));
    const groups = clusterNearbyPlaceMarkers(places, 10_000);
    expect(groups).toHaveLength(count);
    expect(groups.every(group => group.kind === "place")).toBe(true);
    expect(new Set(groups.map(group => group.key)).size).toBe(count);
    const offsets = groups.flatMap(group => group.kind === "place" ? [`${group.offsetX.toFixed(2)}:${group.offsetY.toFixed(2)}`] : []);
    if (count > 1) expect(new Set(offsets).size).toBe(count);
  });

  it("keeps neighboring cells separate and retains every member near a map edge", () => {
    const groups = clusterNearbyPlaceMarkers([
      entry("west-a", 0, .055, .04), entry("west-b", 1, .0552, .0401),
      entry("east-a", 2, .057, .04), entry("east-b", 3, .0572, .0401),
    ], 1_000, 56);
    expect(groups).toHaveLength(4);
    expect(groups.every(group => group.kind === "place")).toBe(true);
    expect(groups.map(group => group.key).sort()).toEqual(["east-a", "east-b", "west-a", "west-b"]);
  });

  it("keeps input order deterministic and avoids grouping in invalid scales", () => {
    const places = [entry("late", 4, 0.9, 0.9), entry("early", 1, 0.1, 0.1)];
    expect(clusterNearbyPlaceMarkers(places, 10_000).map(group => group.order)).toEqual([1, 4]);
    expect(clusterNearbyPlaceMarkers(places, 0).map(group => group.kind)).toEqual(["place", "place"]);
  });
});
