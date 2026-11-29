import { describe, expect, it } from "vitest";
import type { EveningService, EveningServiceDay } from "../shared/gtfs/eveningService";
import { buildEveningServiceDisplayGroups } from "../src/features/nearby-stations/neighborhood/verdict-transport-facts/eveningServicePresentation";

const departure = (direction: string, destination: string, seconds: number) => ({ direction, destination, seconds });
const day = (date: string, weekday: number, departures: EveningServiceDay["departures"], status: EveningServiceDay["status"] = "ready"): EveningServiceDay => ({
  date,
  weekday,
  status,
  departures,
  returns: [],
});
const weekdayTrips = [departure("0", "Châtillon – Montrouge", 90_363), departure("1", "Viroflay – Rive Droite", 88_518)];
const weekendTrips = [departure("0", "Châtillon – Montrouge", 93_963), departure("1", "Viroflay – Rive Droite", 92_118)];

describe("evening service presentation groups", () => {
  it("compresses matching weekday schedules across two weeks and keeps Friday/Saturday separate", () => {
    const dates: [string, number][] = [
      ["20261123", 1], ["20261124", 2], ["20261125", 3], ["20261126", 4], ["20261127", 5], ["20261128", 6],
      ["20261130", 1], ["20261201", 2], ["20261202", 3], ["20261203", 4], ["20261204", 5], ["20261205", 6],
    ];
    const service: EveningService = {
      days: dates.map(([date, weekday]) => day(date, weekday, weekday < 5 ? weekdayTrips : weekendTrips)),
      amplitude: "late",
      late: { week: [], weekend: [] },
      cadence: "unknown",
      lowCadence: [],
    };

    const groups = buildEveningServiceDisplayGroups(service);
    expect(groups).toHaveLength(2);
    expect(groups.map(group => group.nights.map(night => night.weekday))).toEqual([[1, 2, 3, 4], [5, 6]]);
    expect(groups.map(group => group.nightCount)).toEqual([4, 2]);
    expect(groups.map(group => group.departures.map(entry => entry.seconds))).toEqual([
      [90_363, 88_518], [93_963, 92_118],
    ]);
  });

  it("does not merge identical schedules when their thresholds differ", () => {
    const same = [departure("0", "Terminus", 90_000)];
    const groups = buildEveningServiceDisplayGroups({ days: [
      day("20261123", 1, same), day("20261127", 5, same),
    ] } as EveningService);
    expect(groups).toHaveLength(2);
    expect(groups.map(group => group.thresholdSeconds)).toEqual([88_200, 91_500]);
  });

  it("keeps one-second weekly differences and their dates visible", () => {
    const groups = buildEveningServiceDisplayGroups({ days: [
      day("20261123", 1, [departure("0", "Terminus", 90_360)]),
      day("20261130", 1, [departure("0", "Terminus", 90_361)]),
    ] } as EveningService);
    expect(groups).toHaveLength(2);
    expect(groups.map(group => group.nights[0]?.date)).toEqual(["20261123", "20261130"]);
    expect(groups.map(group => group.departures[0]?.seconds)).toEqual([90_360, 90_361]);
  });

  it("dates a weekday that has only one sample when other weekdays span multiple weeks", () => {
    const same = [departure("0", "Terminus", 90_360)];
    const groups = buildEveningServiceDisplayGroups({ days: [
      day("20261123", 1, same), day("20261130", 1, same), day("20261124", 2, same),
    ] } as EveningService);
    expect(groups).toHaveLength(2);
    expect(groups.find(group => group.nights[0]?.weekday === 1)?.nights[0]?.date).toBeUndefined();
    expect(groups.find(group => group.nights[0]?.weekday === 2)?.nights[0]?.date).toBe("20261124");
  });

  it("keeps a confirmed no-departure night distinct from unavailable timetable data", () => {
    const groups = buildEveningServiceDisplayGroups({ days: [
      day("20261123", 1, [], "no-departures"),
      day("20261130", 1, [], "unavailable"),
    ] } as EveningService);
    expect(groups.map(group => group.status)).toEqual(["no-departures", "unavailable"]);
  });

  it("groups nonconsecutive matching weekdays without adding the intervening day", () => {
    const trips = [departure("0", "Terminus", 90_363)];
    const groups = buildEveningServiceDisplayGroups({ days: [
      day("20261123", 1, trips),
      day("20261124", 2, [departure("0", "Autre terminus", 90_363)]),
      day("20261125", 3, trips),
      day("20261126", 4, trips),
    ] } as EveningService);
    expect(groups.find(group => group.departures[0]?.destination === "Terminus")?.nights.map(night => night.weekday)).toEqual([1, 3, 4]);
  });
});
