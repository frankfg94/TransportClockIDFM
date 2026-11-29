import { describe, expect, it } from "vitest";
import { isAutoDashboardEligible } from "../src/features/auto-dashboard/eligibility";
import { DEFAULT_AUTO_DASHBOARD_DETECTION } from "../src/features/auto-dashboard/detectionSettings";
import { collectAutoDashboardCandidates, selectAutoDashboardRouteStations } from "../src/features/auto-dashboard/candidates";
import type { NearbyStationEntry } from "../src/features/nearby-stations/nearbyStations";

describe("automatic dashboard walking eligibility", () => {
  it.each([
    ["BUS", 300], ["NOCTILIEN", 300], ["TRAM", 600], ["RER", 900],
  ] as const)("includes the %s limit and excludes longer walks", (mode, limit) => {
    expect(isAutoDashboardEligible(mode, limit)).toBe(true);
    expect(isAutoDashboardEligible(mode, limit + 1)).toBe(false);
  });

  it("does not apply a rail limit to buses or accept an unavailable time", () => {
    expect(isAutoDashboardEligible("BUS", 600)).toBe(false);
    expect(isAutoDashboardEligible("RER", undefined)).toBe(false);
    expect(isAutoDashboardEligible("METRO", 1)).toBe(false);
    expect(isAutoDashboardEligible("BUS", Number.NaN)).toBe(false);
  });

  it("keeps each mode attached to its physical stop and removes duplicate entries", () => {
    const bus = { id: "bus", mode: "BUS" };
    const rer = { id: "rer", mode: "RER" };
    const metro = { id: "metro", mode: "METRO" };
    const entry = {
      lines: [bus, rer, metro],
      memberStations: [
        { id: "platform-a", lat: 48, lon: 2, lineIds: ["bus", "metro"] },
        { id: "platform-b", lat: 48.001, lon: 2, lineIds: ["rer"] },
      ],
    } as unknown as NearbyStationEntry;
    const candidates = collectAutoDashboardCandidates([entry, entry], { lat: 48, lon: 2 }, 200);
    expect(candidates.map(({ station, line }) => [station.id, line.id])).toEqual([
      ["platform-a", "bus"], ["platform-b", "rer"],
    ]);
    expect(collectAutoDashboardCandidates([entry], { lat: 48, lon: 2 }, 50)).toHaveLength(1);
  });

  it("accepts a longer walk only for the mode whose setting was increased", () => {
    const detection = {
      ...DEFAULT_AUTO_DASHBOARD_DETECTION,
      walkingMinutes: { ...DEFAULT_AUTO_DASHBOARD_DETECTION.walkingMinutes, BUS: 8 },
    };
    expect(isAutoDashboardEligible("BUS", 480, detection)).toBe(true);
    expect(isAutoDashboardEligible("NOCTILIEN", 480, detection)).toBe(false);
  });

  it("includes nearby tram stops even when more than 64 bus stops are closer", () => {
    const bus = { id: "bus", mode: "BUS" };
    const tram = { id: "tram", mode: "TRAM" };
    const entry = {
      lines: [bus, tram],
      memberStations: [
        ...Array.from({ length: 70 }, (_, index) => ({
          id: `bus-${index}`, lat: 48 + index / 100_000, lon: 2, lineIds: ["bus"],
        })),
        { id: "tram-1", lat: 48.002, lon: 2, lineIds: ["tram"] },
      ],
    } as unknown as NearbyStationEntry;
    const selected = selectAutoDashboardRouteStations(
      collectAutoDashboardCandidates([entry], { lat: 48, lon: 2 }, 1500), new Set(),
    );
    expect(selected).toHaveLength(64);
    expect(selected).toContainEqual({ id: "tram-1", lat: 48.002, lon: 2 });
  });
});
