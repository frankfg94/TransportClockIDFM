import { analyzeNearbyJourneyTiming, hasEstimatedNearbyJourney, isNearbyJourneyTransitSection } from "../../../nearbyJourneyTiming";
import type { NearbyJourney, NearbyJourneyRequest, TravelRoutesProvider } from "../../../nearbyHeavyTransports";
import { compareFacts, makeFact } from "../../facts";
import type { NeighborhoodFact, NeighborhoodScoreResult } from "../../contracts";
import type { AirportPassengerAccess, RegionalAirport } from "./airportCatalogue";

export type AirportAccessResult = {
  access: AirportPassengerAccess;
  durationMs?: number;
} & (
  { status: "loading" | "unavailable" }
  | { status: "error"; error: string }
  | { status: "ready"; journey: NearbyJourney }
);

export interface AirportRow {
  airport: RegionalAirport;
  status: "loading" | "ready" | "noAccess" | "unavailable" | "error";
  durationSeconds?: number;
  access?: AirportPassengerAccess;
  journey?: NearbyJourney;
  arrivalStop?: string;
  estimated?: boolean;
}

function elapsedSeconds(journey: NearbyJourney): number {
  return analyzeNearbyJourneyTiming(journey).elapsedSeconds;
}

function isDirectJourney(journey: NearbyJourney): boolean {
  const transitSections = journey.sections.filter(isNearbyJourneyTransitSection);
  return transitSections.length > 0 && (journey.transferCount ?? Math.max(0, transitSections.length - 1)) === 0;
}

type ReadyAirportRow = AirportRow & { status: "ready"; access: AirportPassengerAccess; journey: NearbyJourney; durationSeconds: number };

function airportFact(rows: readonly ReadyAirportRow[], options: {
  id: string;
  polarity: NeighborhoodFact["polarity"];
  labelKey?: NeighborhoodFact["labelKey"];
  values: Record<string, string | number | boolean>;
  markerEmphasis?: NeighborhoodFact["markerEmphasis"];
}): NeighborhoodFact {
  const first = rows[0]!;
  const routes = rows.map(row => ({
    line: row.airport.name,
    journey: row.journey,
    ...(row.arrivalStop ? { direction: row.arrivalStop } : {}),
    passengerAccess: row.access.name,
  }));
  const fact = makeFact({
    id: options.id,
    kind: "airportAccess",
    category: "transport",
    polarity: options.polarity,
    family: `airport-access:${options.id}`,
    priority: 6,
    values: options.values,
    sourceKey: "nearbyStations.neighborhoodScore.sources.journeys",
    proof: rows.some(row => row.estimated) ? "derived" : "direct",
    ruleKey: "nearbyStations.neighborhoodScore.rules.airportAccess",
    ruleValues: {},
    contributionWeight: 0,
    markerEmphasis: options.markerEmphasis,
    travel: { journey: first.journey, routes },
  });
  return options.labelKey ? { ...fact, labelKey: options.labelKey } : fact;
}

/** Build airport facts for display only; these facts never change the score. */
export function buildAirportAccessFacts(rows: readonly AirportRow[]): NeighborhoodFact[] {
  const ready = rows.filter((row): row is ReadyAirportRow => row.status === "ready"
    && row.access !== undefined && row.journey !== undefined && row.durationSeconds !== undefined);
  const under30 = ready.filter(row => row.durationSeconds <= 30 * 60);
  if (under30.length >= 2) {
    const maximumMinutes = Math.ceil(Math.max(...under30.map(row => row.durationSeconds)) / 60);
    return [airportFact(under30, {
      id: "airport-access-group", polarity: "positive",
      labelKey: "nearbyStations.neighborhoodScore.facts.airportAccess.groupLabel",
      values: { count: under30.length, minutes: maximumMinutes }, markerEmphasis: "exceptional",
    })];
  }

  const facts: NeighborhoodFact[] = [];
  for (const row of ready) {
    const minutes = Math.ceil(row.durationSeconds / 60);
    const direct = isDirectJourney(row.journey);
    if (row.durationSeconds <= 15 * 60) {
      facts.push(airportFact([row], {
        id: `airport-access-${row.airport.id}`, polarity: "positive",
        values: { airport: row.airport.name, minutes },
        markerEmphasis: direct ? "exceptional" : "strong",
      }));
    } else if (row.durationSeconds <= 30 * 60) {
      facts.push(airportFact([row], {
        id: `airport-access-${row.airport.id}`, polarity: "positive",
        values: { airport: row.airport.name, minutes },
        markerEmphasis: direct ? "strong" : "standard",
      }));
    } else if (row.durationSeconds <= 45 * 60) {
      facts.push(airportFact([row], {
        id: `airport-access-${row.airport.id}`, polarity: "positive",
        values: { airport: row.airport.name, minutes },
        markerEmphasis: direct ? "standard" : "half",
      }));
    } else if (row.durationSeconds <= 75 * 60) {
      facts.push(airportFact([row], {
        id: `airport-access-${row.airport.id}`, polarity: "neutral",
        values: { airport: row.airport.name, minutes },
      }));
    }
  }

  const allKnownAndOver75 = rows.length > 0 && ready.length === rows.length
    && ready.every(row => row.durationSeconds >= 75 * 60);
  if (allKnownAndOver75) {
    return [airportFact(ready, {
      id: "airport-access-none-under-75", polarity: "negative",
      labelKey: "nearbyStations.neighborhoodScore.facts.airportAccess.noneLabel",
      values: {},
    })];
  }
  return facts.sort(compareFacts);
}

/** Add display-only airport facts after scoring so the result score remains untouched. */
export function withAirportAccessFacts(
  result: NeighborhoodScoreResult,
  airportFacts: readonly NeighborhoodFact[],
): NeighborhoodScoreResult {
  if (!airportFacts.length) return result;
  const byPolarity = (polarity: NeighborhoodFact["polarity"]) => airportFacts.filter(fact => fact.polarity === polarity);
  const positives = byPolarity("positive");
  const negatives = byPolarity("negative");
  const neutrals = byPolarity("neutral");
  return {
    ...result,
    positiveFacts: [...result.positiveFacts, ...positives],
    negativeFacts: [...result.negativeFacts, ...negatives],
    neutralFacts: [...result.neutralFacts, ...neutrals],
    categories: result.categories.map(category => category.id !== "transport" ? category : ({
      ...category,
      positiveFacts: [...category.positiveFacts, ...positives],
      negativeFacts: [...category.negativeFacts, ...negatives],
      neutralFacts: [...category.neutralFacts, ...neutrals],
    })),
  };
}

export function airportJourneyRequest(
  origin: NearbyJourneyRequest["origin"], access: AirportPassengerAccess, datetime: string,
): NearbyJourneyRequest {
  const { id, lon, lat } = access;
  return {
    origin, destination: { id, lon, lat }, datetime,
    purpose: "transport-benchmark", independentDestination: true,
  };
}

export function describeAirport(airport: RegionalAirport, results: readonly AirportAccessResult[]): AirportRow {
  const best = results.filter(result => result.status === "ready")
    .sort((a, b) => elapsedSeconds(a.journey) - elapsedSeconds(b.journey))[0];
  if (best) {
    const lastTransit = best.journey.sections.filter(isNearbyJourneyTransitSection).at(-1);
    return {
      airport, status: "ready", access: best.access, journey: best.journey,
      durationSeconds: elapsedSeconds(best.journey), arrivalStop: lastTransit?.toName,
      estimated: hasEstimatedNearbyJourney(best.journey),
    };
  }
  return { airport, status: !airport.accesses.length ? "noAccess"
    : results.some(result => result.status === "loading") ? "loading"
      : results.some(result => result.status === "error") ? "error" : "unavailable" };
}

export async function probeAirportAccesses(input: {
  airports: readonly RegionalAirport[];
  origin: NearbyJourneyRequest["origin"];
  datetime: string;
  provider: TravelRoutesProvider;
  signal: AbortSignal;
  onResult: (result: AirportAccessResult) => void;
}): Promise<void> {
  // Probe the first documented access of each airport before alternative terminals.
  const tasks = input.airports.flatMap(airport => airport.accesses.map((access, rank) => ({ access, rank })))
    .sort((a, b) => a.rank - b.rank);
  let nextIndex = 0;
  async function worker(): Promise<void> {
    while (!input.signal.aborted && nextIndex < tasks.length) {
      const { access } = tasks[nextIndex++]!;
      const started = performance.now();
      try {
        const journeys = await input.provider.findJourneys(airportJourneyRequest(input.origin, access, input.datetime), input.signal);
        input.signal.throwIfAborted();
        const journey = journeys.filter(candidate => candidate.sections.length > 0
          && Number.isFinite(candidate.durationSeconds) && candidate.durationSeconds >= 0)
          .sort((a, b) => elapsedSeconds(a) - elapsedSeconds(b))[0];
        const durationMs = Math.round(performance.now() - started);
        input.onResult(journey ? { access, durationMs, status: "ready", journey }
          : { access, durationMs, status: "unavailable" });
      } catch (cause) {
        if (input.signal.aborted) return;
        input.onResult({
          access, durationMs: Math.round(performance.now() - started), status: "error",
          error: cause instanceof Error ? cause.message : String(cause),
        });
      }
    }
  }
  await Promise.all([worker(), worker()]);
}
