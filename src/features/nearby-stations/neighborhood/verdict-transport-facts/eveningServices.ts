import type { EveningService, EveningStation } from "../../../../../shared/gtfs/eveningService";
import { NEARBY_HEAVY_TRANSPORT_MODES } from "../../nearbyHeavyTransportRules";
import type { NeighborhoodFact, NeighborhoodScoreDetailGroup, NeighborhoodScoreInput } from "../contracts";
import { makeFact } from "../facts";
import { SOURCE_KEYS } from "../i18nKeys";
import { clamp } from "../primitives";
import { selectScoredTransportAccessSignals } from "./context";
import { formatTransportLineName, listTransportAccessSignals } from "./heavyTransports";
import { createTransportFactCollection } from "./types";

export function selectEveningServiceTargets(input: NeighborhoodScoreInput) {
  const accessible = selectScoredTransportAccessSignals(listTransportAccessSignals(input))
    .filter(signal => !signal.futureProject && signal.station);
  const primary = accessible[0];
  const heavy = accessible.find(signal => NEARBY_HEAVY_TRANSPORT_MODES.includes(signal.line.mode));
  const frequencyTargets = accessible.filter(signal => heavy && NEARBY_HEAVY_TRANSPORT_MODES.includes(signal.line.mode)
    && signal.station?.id === heavy.station?.id);
  const targets = new Map<string, {
    key: string; line: NonNullable<typeof primary>["line"]; station: EveningStation;
    branch?: string; amplitude: boolean; frequency: boolean;
  }>();
  for (const signal of new Set([primary, heavy, ...frequencyTargets])) {
    if (!signal?.station) continue;
    const physical = input.stations.flatMap(entry => entry.id === signal.station!.id
      ? entry.memberStations.filter(member => member.lineIds.includes(signal.line.id)) : [])[0];
    const station = physical ?? signal.station;
    const key = JSON.stringify([signal.line.id, station.id]);
    const previous = targets.get(key);
    targets.set(key, {
      key, line: signal.line, station: { id: station.id, name: station.name, lon: station.lon, lat: station.lat },
      branch: previous?.branch ?? signal.section?.label,
      amplitude: previous?.amplitude === true || signal === primary || signal === heavy,
      frequency: previous?.frequency === true || frequencyTargets.includes(signal),
    });
  }
  return [...targets.values()];
}

export type EveningServiceObservation = ReturnType<typeof selectEveningServiceTargets>[number] & {
  status: "loading" | "error" | "ready";
  service?: EveningService;
};

const SCORE_POINTS = 0.4;
export function buildEveningServiceFacts(observations: readonly EveningServiceObservation[], baseScore: number) {
  const facts = createTransportFactCollection();
  const replacedEarlyLines = new Set<string>();
  const rows: NeighborhoodScoreDetailGroup["rows"] = [];
  for (const observation of observations) {
    if (observation.status === "loading") continue;
    const { line, station, service, key } = observation;
    const values = { line: formatTransportLineName(line), station: station.name };
    const amplitude = service?.amplitude;
    const early = observation.amplitude && amplitude === "early";
    const late = observation.amplitude && amplitude === "late";
    const slow = observation.frequency && service?.cadence === "low" && amplitude !== "early";
    const add = (kind: "eveningLate" | "eveningEarly" | "eveningInfo" | "eveningFrequency",
      polarity: NeighborhoodFact["polarity"], adjustment = 0) => {
      const frequency = kind === "eveningFrequency";
      const fact = makeFact({
        id: `evening-service:${kind}:${key}`, kind, category: "transport", polarity,
        family: `evening-service:${frequency ? "cadence" : "amplitude"}:${key}`, priority: polarity === "neutral" ? 4 : 8,
        values, sourceKey: SOURCE_KEYS.frequency, proof: "direct",
        ruleKey: frequency ? "nearbyStations.neighborhoodScore.eveningService.frequencyRule"
          : "nearbyStations.neighborhoodScore.eveningService.amplitudeRule", ruleValues: {},
      });
      fact.eveningService = observation;
      (polarity === "positive" ? facts.positiveFacts : polarity === "negative" ? facts.negativeFacts : facts.neutralFacts).push(fact);
      if (adjustment) rows.push({
        labelKey: frequency ? "nearbyStations.neighborhoodScore.scoreHelp.detail.transportEveningFrequency"
          : "nearbyStations.neighborhoodScore.scoreHelp.detail.transportAmplitude",
        label: `${values.line} · ${values.station}`,
        points: adjustment,
      });
    };
    if (late) add("eveningLate", "positive", SCORE_POINTS);
    if (early) {
      add("eveningEarly", "negative", -SCORE_POINTS);
      replacedEarlyLines.add(line.id);
    }
    if (slow) add("eveningFrequency", "negative", -SCORE_POINTS);
    if (observation.amplitude && !late && !early) add("eveningInfo", "neutral");
  }
  const delta = rows.reduce((sum, row) => sum + row.points!, 0);
  const score = clamp(baseScore + delta);
  if (delta && score !== baseScore + delta) {
    for (const row of rows) row.points = row.points! * (score - baseScore) / delta;
  }
  const group: NeighborhoodScoreDetailGroup | undefined = rows.length ? {
    labelKey: "nearbyStations.neighborhoodScore.scoreHelp.detail.transportEvening",
    method: "adjustment", rows, score: score - baseScore,
  } : undefined;
  return { facts, replacedEarlyLines, score, group };
}
