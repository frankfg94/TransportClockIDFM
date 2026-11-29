import { describe, expect, it } from "vitest";
import { buildNearbyCommerceModel, nearbyCommerceBandForSeconds } from "../src/features/nearby-stations/nearbyCommerceModel";
import { scorePlaces } from "../src/features/nearby-stations/neighborhood/places";
import type { NearbyPlace } from "../src/features/nearby-stations/nearbyPlaces";
import type { NearbyWalkingRoute } from "../src/features/nearby-stations/nearbyWalkingRoutes";

function place(id: string, distanceMeters = 100): NearbyPlace {
  return { id, name: id, lon: 2.35, lat: 48.85, category: "shop", kind: "bakery", rankingCategory: "commerce", distanceMeters };
}

function route(id: string, durationSeconds: number, fallback = false): NearbyWalkingRoute {
  return { id, provider: fallback ? "straight-line" : "openrouteservice", distanceMeters: 200, durationSeconds,
    coordinates: [{ lon: 2.35, lat: 48.85 }, { lon: 2.351, lat: 48.851 }], fallback };
}

describe("nearby commerce walking model", () => {
  it.each([
    [299, 5], [300, 5], [301, 10], [599, 10], [600, 10], [601, 15], [899, 15], [900, 15], [901, undefined],
  ] as const)("assigns %i seconds to exactly one exclusive band", (seconds, expected) => {
    expect(nearbyCommerceBandForSeconds(seconds)).toBe(expected);
  });

  it("uses current-origin routes first and clearly estimates only missing routes", () => {
    const places = [place("routed"), place("estimated", 400), place("far", 1_300)];
    const model = buildNearbyCommerceModel({
      places,
      walkingRoutes: { routed: route("routed", 301), estimated: route("estimated", 600, true) },
      routesMatchOrigin: true,
      placesLoaded: true,
    });
    expect(model).toMatchObject({ status: "ready", radiusMeters: 1_200, routedCount: 1, estimatedCount: 1, unknownCount: 0 });
    expect(model.points.map(point => [point.id, point.band, point.estimated])).toEqual([
      ["estimated", 5, true], ["routed", 10, false],
    ]);
    expect(model.bands.map(band => band.total)).toEqual([1, 1, 0]);
  });

  it("puts Lidl in the same walking band as the Verdict fact when the route is estimated", () => {
    const places = [place("Lidl", 450)];
    const walkingRoutes = { Lidl: { ...route("Lidl", 360, true), distanceMeters: 312 } };
    const [factPlace] = scorePlaces({ places, walkingRoutes }, () => true);
    const model = buildNearbyCommerceModel({ places, walkingRoutes, routesMatchOrigin: true, placesLoaded: true });
    expect(factPlace?.minutes).toBe(4);
    expect(model.points).toMatchObject([{ name: "Lidl", walkingSeconds: factPlace!.minutes * 60, band: 5, estimated: true }]);
  });

  it("ignores route results left over from another address", () => {
    const model = buildNearbyCommerceModel({
      places: [place("shop", 400)], walkingRoutes: { shop: route("shop", 901) },
      routesMatchOrigin: false, placesLoaded: true,
    });
    expect(model.points).toHaveLength(1);
    expect(model.points[0]).toMatchObject({ id: "shop", band: 5, estimated: true });
  });

  it("distinguishes an unavailable source from a covered zero", () => {
    expect(buildNearbyCommerceModel({ places: [], walkingRoutes: {}, routesMatchOrigin: true, placesLoaded: false }))
      .toMatchObject({ status: "unavailable", sourceCoverage: "unavailable", points: [] });
    expect(buildNearbyCommerceModel({ places: [], walkingRoutes: {}, routesMatchOrigin: true, placesLoaded: true }))
      .toMatchObject({ status: "ready", sourceCoverage: "nearby-communes", points: [], bands: [{ total: 0 }, { total: 0 }, { total: 0 }] });
  });
});
