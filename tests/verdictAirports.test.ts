import { describe, expect, it, vi } from "vitest";
import type { NearbyJourney, NearbyJourneyRequest } from "../src/features/nearby-stations/nearbyHeavyTransports";
import { selectRegionalAirports, type RegionalAirport } from "../src/features/nearby-stations/neighborhood/criteria/transport/airportCatalogue";
import { airportJourneyRequest, buildAirportAccessFacts, describeAirport, probeAirportAccesses, withAirportAccessFacts, type AirportAccessResult } from "../src/features/nearby-stations/neighborhood/criteria/transport/airports";
import { buildNeighborhoodScore } from "../src/features/nearby-stations/neighborhood";
import { getNeighborhoodFactMarker } from "../src/features/nearby-stations/neighborhood/facts";

const airports = selectRegionalAirports();
const origin = { lat: 48.764151, lon: 2.267785 };
const datetime = "20261130T090000";

function journey(elapsed: number, waiting: number, arrival: string): NearbyJourney {
  return { durationSeconds: elapsed, sections: [
    { type: "waiting", durationSeconds: waiting },
    { type: "public_transport", durationSeconds: elapsed - waiting, lineCode: "Z", toName: arrival },
  ] };
}

function airportRow(index: number, elapsed: number, transfers = 0) {
  const airport = airports[index]!;
  const access = airport.accesses[0]!;
  const sections: NearbyJourney["sections"] = transfers
    ? [
        { type: "public_transport", durationSeconds: Math.floor(elapsed / 2), lineCode: "14", lineMode: "METRO", toName: "Châtelet" },
        { type: "transfer", durationSeconds: 60 },
        { type: "public_transport", durationSeconds: elapsed - Math.floor(elapsed / 2) - 60, lineCode: "B", lineMode: "RER", toName: "Aéroport" },
      ]
    : [{ type: "public_transport", durationSeconds: elapsed, lineCode: "14", lineMode: "METRO", toName: "Aéroport" }];
  return describeAirport(airport, [{ access, status: "ready", journey: { durationSeconds: elapsed, sections, transferCount: transfers } }]);
}

describe("Verdict airport access", () => {
  it("selects eligible regional airports by source and scope", () => {
    expect(airports.map(airport => airport.id)).toEqual(["ORY", "CDG", "BVA"]);
    const outside: RegionalAirport = { ...airports[0]!, id: "NEW", department: "60" };
    expect(selectRegionalAirports([outside, { ...outside, department: "75", scheduledPassengerService: "" },
      { ...outside, department: "75", annualPassengers: 0 }])).toEqual([]);
    expect(selectRegionalAirports([{ ...outside, directRegionalLink: "https://example.test/direct" }])).toHaveLength(1);
  });

  it("uses an exact passenger access and retains the full elapsed time and alighting stop", () => {
    const airport = airports[0]!;
    const [first, second] = airport.accesses;
    expect(airportJourneyRequest(origin, first!, datetime)).toEqual({
      origin, datetime, destination: { id: first!.id, lon: first!.lon, lat: first!.lat },
      purpose: "transport-benchmark", independentDestination: true,
    });
    const slower = journey(1_300, 700, "A");
    const faster = journey(1_100, 50, "B");
    expect(describeAirport(airport, [
      { access: first!, status: "ready", journey: slower },
      { access: second!, status: "ready", journey: faster },
    ])).toMatchObject({ status: "ready", durationSeconds: 1_100, access: second, arrivalStop: "B" });
    expect(describeAirport({ ...airport, accesses: [] }, []).status).toBe("noAccess");
    expect(describeAirport(airport, [{ access: first!, status: "unavailable" }]).status).toBe("unavailable");
  });

  it("keeps at most two probes active, publishes independently and drops aborted results", async () => {
    const controller = new AbortController();
    const release: ((journeys: NearbyJourney[]) => void)[] = [];
    const fail: ((error: Error) => void)[] = [];
    const findJourneys = vi.fn((_request: NearbyJourneyRequest, _signal?: AbortSignal) => new Promise<NearbyJourney[]>((resolve, reject) => {
      release.push(resolve);
      fail.push(reject);
    }));
    const received: AirportAccessResult[] = [];
    const pending = probeAirportAccesses({
      airports, origin, datetime, provider: { findJourneys }, signal: controller.signal,
      onResult: result => received.push(result),
    });
    expect(findJourneys).toHaveBeenCalledTimes(2);
    expect(findJourneys.mock.calls.every(call => call[1] === controller.signal)).toBe(true);
    fail[1]!(new Error("Provider unavailable"));
    await Promise.resolve();
    expect(received.map(result => result.status)).toEqual(["error"]);
    expect(findJourneys).toHaveBeenCalledTimes(3);
    release[2]!([journey(3_600, 60, "C")]);
    await Promise.resolve();
    expect(received.map(result => result.status)).toEqual(["error", "ready"]);
    expect(findJourneys).toHaveBeenCalledTimes(4);
    controller.abort();
    release[0]!([]);
    release[3]!([]);
    await pending;
    expect(received).toHaveLength(2);
    expect(findJourneys).toHaveBeenCalledTimes(4);
  });

  it("applies direct and transfer markers at the requested duration bands", () => {
    const marker = (elapsed: number, transfers: number) => getNeighborhoodFactMarker(buildAirportAccessFacts([
      airportRow(0, elapsed, transfers), airportRow(1, 90 * 60), airportRow(2, 90 * 60),
    ])[0]!);
    expect(marker(15 * 60, 0)).toBe("+++");
    expect(marker(15 * 60, 1)).toBe("++");
    expect(marker(30 * 60, 0)).toBe("++");
    expect(marker(30 * 60, 1)).toBe("+");
    expect(marker(45 * 60, 0)).toBe("+");
    expect(marker(45 * 60, 1)).toBe("1/2+");
    expect(buildAirportAccessFacts([airportRow(0, 60 * 60), airportRow(1, 90 * 60), airportRow(2, 90 * 60)])[0]?.polarity).toBe("neutral");
  });

  it("replaces airport-by-airport facts with one exceptional fact for multiple airports under 30 minutes", () => {
    const facts = buildAirportAccessFacts([
      airportRow(0, 14 * 60, 1), airportRow(1, 30 * 60), airportRow(2, 90 * 60),
    ]);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ id: "airport-access-group", polarity: "positive", markerEmphasis: "exceptional", contributionWeight: 0 });
    expect(facts[0]?.travel?.routes).toHaveLength(2);
    expect(getNeighborhoodFactMarker(facts[0]!)).toBe("+++");
  });

  it("uses one negative aggregate only when every airport is known and at least 75 minutes away", () => {
    expect(buildAirportAccessFacts([airportRow(0, 76 * 60), airportRow(1, 90 * 60), airportRow(2, 90 * 60)])).toMatchObject([
      { id: "airport-access-none-under-75", polarity: "negative", contributionWeight: 0 },
    ]);
    expect(buildAirportAccessFacts([airportRow(0, 75 * 60), airportRow(1, 90 * 60), airportRow(2, 90 * 60)]))
      .toMatchObject([{ id: "airport-access-none-under-75", polarity: "negative" }]);
    expect(buildAirportAccessFacts([airportRow(0, 75 * 60), airportRow(1, 70 * 60), airportRow(2, 90 * 60)]))
      .toContainEqual(expect.objectContaining({ id: "airport-access-ORY", polarity: "neutral" }));
    expect(buildAirportAccessFacts([airportRow(0, 90 * 60), airportRow(1, 90 * 60), { airport: airports[2]!, status: "unavailable" }])).toHaveLength(0);
    expect(buildAirportAccessFacts([airportRow(0, 90 * 60), airportRow(1, 90 * 60),
      { ...airportRow(2, 90 * 60), status: "error" }])).toHaveLength(0);
  });

  it("adds facts after scoring without changing the score or creating a score category", () => {
    const result = buildNeighborhoodScore({ places: [], placesLoaded: false, stations: [], stationsLoaded: true });
    const facts = buildAirportAccessFacts([airportRow(0, 20 * 60), airportRow(1, 90 * 60), airportRow(2, 90 * 60)]);
    const augmented = withAirportAccessFacts(result, facts);
    expect(augmented.score).toBe(result.score);
    expect(augmented.categories.map(category => category.id)).toEqual(result.categories.map(category => category.id));
    expect(augmented.categories.find(category => category.id === "transport")?.positiveFacts).toContain(facts[0]);
  });
});
