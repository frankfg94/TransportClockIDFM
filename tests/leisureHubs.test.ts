import { describe, expect, it, vi } from "vitest";
import actualCatalogue from "../public/data/leisure-hubs.json";
import {
  fastestLeisureTransit, leisureCoverage, probeLeisureTransit, selectLeisureHubs, sortLeisureByJourney,
  type LeisureAccessPoint, type LeisureCatalogue, type LeisureTransit,
} from "../src/features/nearby-stations/neighborhood/criteria/leisureHubs";
import type { NearbyJourney } from "../src/features/nearby-stations/nearbyHeavyTransports";
import { NeighborhoodGtfsCoverageError } from "../src/features/nearby-stations/neighborhoodJourneys";

const origin = { lat: 48.87, lon: 2.34 };
const access: LeisureAccessPoint = { ...origin, id: "node:1", kind: "entrance" };
const datetime = "20261125T090000";
const nearHub = { ...origin, id: "node:1", name: "Independent arcade", category: "arcade", accesses: [access] } satisfies LeisureCatalogue["hubs"][number];
const catalogue: LeisureCatalogue = {
  schemaVersion: 1,
  sources: [
    { region: "idf", osmTimestamp: "2026-11-28T00:00:00Z" },
    { region: "picardie", osmTimestamp: "2026-11-28T00:00:00Z" },
  ],
  hubs: [
    { ...nearHub },
    { ...nearHub, id: "node:2", lat: 49.12, accesses: [] },
    { ...nearHub, id: "way:3", category: "theme-park", lat: 49.12, accesses: [{ ...access, lat: 49.12, id: "node:4" }] },
  ],
};

function publicTransport(durationSeconds: number, waitingSeconds: number): NearbyJourney {
  return { durationSeconds, sections: [
    { type: "walking", durationSeconds: 10 },
    { type: "waiting", durationSeconds: waitingSeconds },
    { type: "public_transport", lineCode: "A", durationSeconds: 180 },
  ] };
}

describe("major leisure destinations", () => {
  it("keeps local venues and regional parks in independent search scopes", () => {
    const { candidates, detected } = selectLeisureHubs(origin, catalogue);
    expect(detected).toEqual({ local: 1, parks: 1 });
    expect(candidates.map(item => item.hub.id)).toEqual(["node:1", "way:3"]);
    expect(candidates[0]?.walkTo).toEqual(access);
    expect(candidates[1]?.walkTo).toBeUndefined();
    expect(leisureCoverage(origin, catalogue)).toBe(true);
    expect(leisureCoverage({ lat: 45, lon: 5 }, catalogue)).toBe(false);
    expect(leisureCoverage(origin, { ...catalogue, sources: catalogue.sources.slice(0, 1) })).toBe(false);
  });

  it("keeps destinations beyond the automatic selection discoverable", () => {
    const nearby = Array.from({ length: 8 }, (_, i) => ({
      ...nearHub, id: `node:${100 + i}`, lat: origin.lat + i / 1000, accesses: [],
    }));
    const distant = { ...nearHub, id: "node:500", lat: 49.02, accesses: [] };
    const outside = { ...distant, id: "node:501", lat: 49.12 };
    const { candidates, additional } = selectLeisureHubs(origin, { ...catalogue, hubs: [...nearby, distant, outside] });
    expect(candidates).toHaveLength(6);
    expect(additional.map(({ hub }) => hub.id)).toEqual(["node:106", "node:107", distant.id]);
  });

  it("makes the catalogued Porte de Châtillon venue discoverable from central Paris", () => {
    const { candidates, additional } = selectLeisureHubs(origin, actualCatalogue as LeisureCatalogue);
    expect([...candidates, ...additional].some(({ hub }) => hub.id === "node:4917061287")).toBe(true);
  });

  it("compares real transit journeys by full elapsed time", () => {
    const faster = publicTransport(350, 160);
    const slower = publicTransport(550, 320);
    const walkingOnly = { durationSeconds: 100, sections: [{ type: "walking", durationSeconds: 100 }] };
    expect(fastestLeisureTransit([walkingOnly, slower, faster], access)).toMatchObject({ elapsedSeconds: 350, journey: faster });
  });

  it("orders measured destinations by the fastest available journey and leaves pending ones at the end", () => {
    const rows = [
      { id: "pending", distanceMeters: 50, transit: { status: "unmeasured" } },
      { id: "closer", distanceMeters: 300, transit: { elapsedSeconds: 600 } },
      { id: "faster", distanceMeters: 600, transit: { elapsedSeconds: 700 }, walk: { seconds: 420 } },
    ];
    expect(sortLeisureByJourney(rows).map(row => row.id)).toEqual(["faster", "closer", "pending"]);
  });

  it("routes to the mapped access and separates no route from a failure", async () => {
    const { candidates } = selectLeisureHubs(origin, catalogue);
    const findJourneys = vi.fn()
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error("route service unavailable"));
    const outcomes = new Map<string, LeisureTransit>();
    await probeLeisureTransit({ origin, datetime, candidates, signal: new AbortController().signal,
      provider: { findJourneys }, onResult: (id, result) => outcomes.set(id, result) });
    expect(findJourneys).toHaveBeenNthCalledWith(2, {
      origin, datetime, purpose: "places", independentDestination: true, destination: { id: "node:4", lat: 49.12, lon: origin.lon },
    }, expect.any(AbortSignal));
    expect(outcomes.get("node:1")).toEqual({ status: "noRoute" });
    expect(outcomes.get("way:3")).toEqual({ status: "error", error: "route service unavailable" });
  });

  it("reports limited timetable coverage and skips parks without a mapped target", async () => {
    const { candidates } = selectLeisureHubs(origin, catalogue);
    const findJourneys = vi.fn().mockRejectedValue(new NeighborhoodGtfsCoverageError("2026-11-25"));
    const outcomes = new Map<string, LeisureTransit>();
    await probeLeisureTransit({ origin, datetime, candidates: [candidates[0]!, { ...candidates[1]!, accesses: [] }],
      signal: new AbortController().signal, provider: { findJourneys }, onResult: (id, result) => outcomes.set(id, result) });
    expect(findJourneys).toHaveBeenCalledTimes(1);
    expect(outcomes.get("node:1")).toEqual({ status: "insufficient" });
    expect(outcomes.get("way:3")).toEqual({ status: "noAccess" });
  });

  it("uses the server calculator for the remaining destinations after a worker failure", async () => {
    const { candidates } = selectLeisureHubs(origin, catalogue);
    const third = { ...candidates[0]!, hub: { ...candidates[0]!.hub, id: "node:5" } };
    const primary = vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    const server = vi.fn().mockResolvedValue([publicTransport(350, 160)]);
    const outcomes = new Map<string, LeisureTransit>();
    await probeLeisureTransit({ origin, datetime, candidates: [...candidates, third],
      signal: new AbortController().signal, provider: { findJourneys: primary }, serverProvider: { findJourneys: server },
      onResult: (id, result) => outcomes.set(id, result) });
    expect(primary).toHaveBeenCalledTimes(2);
    expect(server).toHaveBeenCalledTimes(3);
    expect(server).toHaveBeenCalledWith(expect.objectContaining({ independentDestination: false }), expect.any(AbortSignal));
    expect(outcomes.get("node:5")).toMatchObject({ status: "ready", elapsedSeconds: 350, serverFallback: true });
  });

  it("ignores a result delivered after cancellation", async () => {
    const controller = new AbortController();
    const onResult = vi.fn();
    const { candidates } = selectLeisureHubs(origin, catalogue);
    await probeLeisureTransit({ origin, datetime, candidates, onResult, signal: controller.signal,
      provider: { findJourneys: async () => {
        controller.abort();
        return [publicTransport(350, 160)];
      } },
    });
    expect(onResult).not.toHaveBeenCalled();
  });

  it("keeps the reference sites in the source catalogue with correct area scopes", () => {
    const byId = new Map(actualCatalogue.hubs.map(hub => [hub.id, hub]));
    expect(byId.get("node:2769364445")?.area).toMatchObject({ kind: "indoor-reported", m2: 1500 });
    expect(byId.get("node:12367278649")?.area).toMatchObject({ kind: "indoor-reported", m2: 3900, basis: "at-least" });
    expect(byId.get("node:12400492101")?.area).toMatchObject({ kind: "indoor-reported", m2: 2000 });
    expect(byId.get("way:205732748")).toMatchObject({ category: "theme-park", area: { kind: "park-group-footprint" } });
    expect(byId.has("way:775180147")).toBe(false);
    expect(byId.get("way:19627882")).toMatchObject({ category: "theme-park" });
    expect(actualCatalogue.hubs.some(hub => !hub.area && hub.accesses.length > 0)).toBe(true);
  });
});
