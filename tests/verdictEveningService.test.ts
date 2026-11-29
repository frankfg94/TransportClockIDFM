import { describe, expect, it } from "vitest";
import { assessEveningService, eveningServiceDates, getEveningServiceDisplayDepartures, loadEveningService, type EveningServiceDay } from "../shared/gtfs/eveningService";
import type { GtfsLineTimetableCall, GtfsLineTimetableTrip } from "../src/types/lineFrequencyTimetable";
import type { LineTopology } from "../server/services/topology/types";
import { buildEveningServiceFacts, type EveningServiceObservation } from "../src/features/nearby-stations/neighborhood/verdict-transport-facts/eveningServices";

const service = (weekday: number, seconds: number | undefined): EveningServiceDay[] => [1, 2].map(week => ({
  date: "2026110" + week,
  weekday,
  status: seconds === undefined ? "no-departures" : "ready",
  departures: seconds === undefined ? [] : [{ seconds, direction: "0", destination: "Destination" }],
  returns: [],
}));
const next = (hours: number, minutes: number) => (24 + hours) * 3600 + minutes * 60;

describe("Verdict evening timetable", () => {
  it.each([
    [next(0, 31), next(1, 10), "late", 1, 0],
    [next(0, 10), next(1, 26), "late", 0, 1],
    [next(0, 45), next(1, 40), "late", 1, 1],
    [next(0, 30), next(1, 25), "neutral", 0, 0],
    [23 * 3600 + 50 * 60, next(0, 50), "neutral", 0, 0],
    [next(0, 40), undefined, "late", 1, 0],
    [undefined, undefined, "unknown", 0, 0],
  ] as const)("checks strict thresholds, an inclusive OR and incomplete data (%s / %s)", (weekday, weekend, amplitude, week, end) => {
    const data = [0, 1, 2, 3, 4, 5, 6].flatMap(day => service(day, day === 1 ? weekday : day === 6 ? weekend : 23 * 3600 + 60));
    const result = assessEveningService(data);
    expect(result.amplitude).toBe(amplitude);
    expect(result.late.week).toHaveLength(week);
    expect(result.late.weekend).toHaveLength(end);
  });

  it("penalizes 23:00 inclusive only with coverage across the studied days", () => {
    const all = [0, 1, 2, 3, 4, 5, 6].flatMap(day => service(day, 23 * 3600));
    expect(assessEveningService(all).amplitude).toBe("early");
    expect(assessEveningService(all.slice(1)).amplitude).toBe("unknown");
    all[0]!.departures[0]!.seconds += 1;
    expect(assessEveningService(all).amplitude).toBe("neutral");
  });

  it("keeps occasional late trips and different directions from becoming regular", () => {
    const days = service(2, next(0, 40));
    days[0]!.departures[0]!.direction = "1";
    expect(assessEveningService(days).late.week).toEqual([]);
    days[0]!.departures[0]!.direction = "0";
    days[0]!.departures[0]!.seconds = next(0, 30);
    expect(assessEveningService(days).late.week).toEqual([]);
  });

  it("scores both late conditions once and absorbs an early line's cadence penalty", () => {
    const dates = [0, 1, 2, 3, 4, 5, 6].flatMap(day => service(day, day === 1 ? next(0, 31) : day === 6 ? next(1, 26) : 23 * 3600));
    const late: EveningServiceObservation = {
      key: "line-station",
      line: { id: "A", index: 0, code: "A", label: "A", mode: "RER", aliases: [], color: "", textColor: "", stationIds: [], geometryIds: [] },
      station: { id: "branch", name: "Branch" },
      amplitude: true, frequency: true, status: "ready",
      service: { days: dates, ...assessEveningService(dates) },
    };
    expect(buildEveningServiceFacts([late], 7)).toMatchObject({ score: 7.4, facts: { positiveFacts: [{ kind: "eveningLate" }] } });
    const early = { ...late, service: { ...late.service!, amplitude: "early", cadence: "low" } } as const;
    const result = buildEveningServiceFacts([early], 7);
    expect(result.facts.negativeFacts.map(fact => fact.kind)).toEqual(["eveningEarly"]);
    expect(result.replacedEarlyLines.has("A")).toBe(true);
    expect(buildEveningServiceFacts([{ ...early, amplitude: false }], 7).facts.negativeFacts).toEqual([]);
  });

  it("uses only covered service dates without losing the two weekend nights", () => {
    expect(eveningServiceDates("20261125", { startDate: "20261114", endDate: "20261216" }))
      .toEqual(Array.from({ length: 14 }, (_, i) => i < 12 ? "202611" + (19 + i) : "2026120" + (i - 11)));
    expect(eveningServiceDates("20270103", { startDate: "20261114", endDate: "20261216" }).at(-1)).toBe("20261216");
  });

  it("counts only direct Paris trips reaching this branch and excludes terminal arrivals from amplitude", async () => {
    const shape = [
      { id: "Paris", name: "Paris Hub", city: "Paris", degree: 2 },
      { id: "Branch", name: "Branch station", city: "Suburb", degree: 1 },
    ];
    const topology: LineTopology = {
      line: { id: "line", name: "Test", shortName: "Test", mode: "RER", aliases: [] },
      stations: shape, patterns: [], branches: [], branchPoints: [], segments: [], terminals: [], loops: [],
    };
    const stops = [...shape, { id: "Other", name: "Other branch" }]
      .map(stop => ({ ...stop, topologyId: stop.id }));
    const dates = ["20261121", "20261128"];
    const call = (stopId: string, time: number, sequence: number, pickupType = 0, dropOffType = 0): GtfsLineTimetableCall =>
      ({ stopId, departure: time, arrival: time, sequence, pickupType, dropOffType });
    const result = await loadEveningService({ dates, station: shape[1]!, topology, loadDay: async date => {
      const trips: GtfsLineTimetableTrip[] = [];
      function add(...calls: GtfsLineTimetableCall[]) {
        trips.push({ id: String(trips.length), directionId: "0", calls, serviceDate: date });
      }
      for (let minute = 0; minute < 150; minute += 10) {
        const start = 21 * 3600 + minute * 60;
        add(call("Paris", start, 0), call(minute % 30 === 0 ? "Branch" : "Other", start + 1200, 1));
      }
      add(call("Paris", next(1, 35), 0), call("Branch", next(1, 55), 1));
      add(call("Branch", next(1, 50), 0, 1), call("Paris", next(2, 10), 1));
      add(call("Branch", 23 * 3600, 0), call("Paris", 23 * 3600 + 1200, 1));
      return { status: "ready", stops, trips };
    } });
    expect(result.days.map(day => day.departures)).toEqual(dates.map(() => [
      { destination: "Paris Hub", direction: "0", seconds: 23 * 3600 },
    ]));
    expect(result.lowCadence).toEqual([expect.objectContaining({ from: "Paris Hub", weekday: 6, medianSeconds: 1800, gaps: 4 })]);
  });

  it("shows the last train serving a destination while keeping terminal departures for scoring", async () => {
    const date = "20261124";
    const stops = [
      { id: "origin", name: "La Croix de Berny" },
      { id: "massy", name: "Massy - Palaiseau" },
      { id: "saint-remy", name: "Saint-Rémy-lès-Chevreuse" },
    ];
    const call = (stopId: string, time: number, sequence: number): GtfsLineTimetableCall =>
      ({ stopId, departure: time, arrival: time, sequence, pickupType: 0, dropOffType: 0 });
    const result = await loadEveningService({
      dates: [date],
      station: { id: "origin", name: "La Croix de Berny" },
      loadDay: async serviceDate => ({
        status: "ready",
        stops,
        trips: [
          { id: "terminus-massy", serviceDate, directionId: "south", calls: [
            call("origin", 23 * 3600 + 5 * 60, 0), call("massy", 23 * 3600 + 14 * 60, 1),
          ] },
          { id: "through-saint-remy", serviceDate, directionId: "south", calls: [
            call("origin", 24 * 3600 + 13 * 60, 0), call("massy", 24 * 3600 + 22 * 60, 1),
            call("saint-remy", 25 * 3600, 2),
          ] },
        ],
      }),
    });

    expect(result.days[0]!.departures).toEqual([
      { direction: "south", destination: "Massy - Palaiseau", seconds: 23 * 3600 + 5 * 60 },
      { direction: "south", destination: "Saint-Rémy-lès-Chevreuse", seconds: 24 * 3600 + 13 * 60 },
    ]);
    expect(getEveningServiceDisplayDepartures(result.days[0]!)).toEqual([
      { direction: "south", destination: "Massy - Palaiseau", seconds: 24 * 3600 + 13 * 60 },
      { direction: "south", destination: "Saint-Rémy-lès-Chevreuse", seconds: 24 * 3600 + 13 * 60 },
    ]);
  });
});
