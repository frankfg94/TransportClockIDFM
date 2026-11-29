import type { GlobalMapLine, GlobalMapMode, GlobalMapStation } from "../../../transport-map/contracts/manifest";
import { getNearbyHeavyAccessContributionWeight, NEARBY_HEAVY_BUS_ACCESS_MAX_SECONDS, NEARBY_HEAVY_TOTAL_MAX_SECONDS } from "../../nearbyHeavyTransportRules";
import type { NearbyHeavyTransportCandidate, NearbyJourney, NearbyJourneySection } from "../../nearbyHeavyTransports";
import { getNearbyHeavyAccessTravelSeconds } from "../../nearbyHeavyTransports";
import { isNearbyJourneyTransitSection } from "../../nearbyJourneyTiming";
import type { PublicFutureGpeStation } from "../../neighborhoodVerdictApi";
import type { NeighborhoodFact, NeighborhoodFactKind, NeighborhoodScoreInput } from "../contracts";
import { HEAVY_SCORE_MODES } from "../contracts";
import { makeFact } from "../facts";
import { RULE_KEYS, SOURCE_KEYS } from "../i18nKeys";
import { commercialDistanceMeters } from "../places";
import { normalizeScoreText } from "../primitives";
import type { TransportFactsContext } from "./context";
import { resolveTransportSection, type NeighborhoodTransportSection } from "../transportSections";

export interface NeighborhoodTransportAccessSignal {
  line: GlobalMapLine;
  lineName: string;
  section?: NeighborhoodTransportSection;
  /** The final station matters when a future hub covers only one access. */
  station?: Pick<GlobalMapStation, "id" | "name" | "lon" | "lat">;
  /** Present when this line came from a GPE target resolved by the heavy router. */
  futureProject?: PublicFutureGpeStation;
  source: "route" | "map";
  accessKind: "walking" | "connection" | "map";
  /** Physical proximity survives replacement of a map estimate by a route. */
  atAddress?: boolean;
  /** Elapsed route duration, retained for eligibility and provenance. */
  totalSeconds: number;
  /** Display duration: walking and riding sections, excluding waits. */
  travelSeconds: number;
  minutes: number;
  distanceMeters: number;
  via?: string;
  journey?: NearbyJourney;
  /** Independent access choices to the same station, not sequential transfers. */
  accessOptions?: readonly NeighborhoodTransportAccessOption[];
  /** Reduced bus accesses contribute half as much as short accesses. */
  contributionWeight?: number;
}

export interface NeighborhoodTransportAccessOption {
  via: string;
  minutes: number;
  travelSeconds: number;
  journey: NearbyJourney;
}

// Shared bonus threshold. The verdict may retain longer approaches as neutral
// context, independently of the map radius and the resolver's default filter.
export const NEIGHBORHOOD_ROUTED_TRANSPORT_LIMIT_SECONDS = NEARBY_HEAVY_TOTAL_MAX_SECONDS;
export const NEIGHBORHOOD_TRANSPORT_ACCESS_LIMIT_SECONDS = 15 * 60;
const NEIGHBORHOOD_TRANSPORT_AT_FOOT_METERS = 400;
const KNOWN_LINE_LABELS_BY_CODE: Readonly<Record<string, string>> = {
  C01728: "D",
  C01729: "E",
  C01730: "P",
  C01731: "R",
  C01736: "N",
  C01737: "H",
  C01738: "K",
  C01739: "J",
  C01740: "L",
  C01741: "U",
  C01742: "A",
  C01743: "B",
  C02528: "T10",
  C02711: "V",
};

export function listTransportAccessSignals(input: NeighborhoodScoreInput, onSignal?: (signal: NeighborhoodTransportAccessSignal) => void): NeighborhoodTransportAccessSignal[] {
  const byLine = new Map<string, NeighborhoodTransportAccessSignal>();
  const knownLines = [
    ...input.stations.flatMap((entry) => entry.lines),
    ...(input.heavyCandidates ?? []).flatMap((candidate) => [
      ...candidate.lines, ...(candidate.correspondenceLines ?? []),
    ]),
  ];
  const matches = new Map<string, GlobalMapLine | undefined>();
  const findLine = (section: NearbyJourneySection) => {
    const key = JSON.stringify([section.lineMode, section.lineId, section.lineCode, section.lineAliases]);
    if (!matches.has(key)) matches.set(key, knownLines.find(line => journeySectionMatchesLine(section, line)));
    return matches.get(key);
  };

  for (const entry of input.stations) {
    if (!entry.insideRadius) continue;
    for (const line of entry.lines) {
      if (!HEAVY_SCORE_MODES.has(line.mode)) continue;
      const distanceMeters = entry.lineDistanceMeters?.[line.id] ?? entry.distanceMeters;
      if (!Number.isFinite(distanceMeters) || distanceMeters < 0) continue;
      const signal: NeighborhoodTransportAccessSignal = {
        line,
        lineName: formatTransportLineName(line),
        station: { ...entry.station, id: entry.id },
        source: "map",
        accessKind: distanceMeters <= NEIGHBORHOOD_TRANSPORT_AT_FOOT_METERS ? "walking" : "map",
        totalSeconds: Math.max(60, Math.round(distanceMeters / 80) * 60),
        travelSeconds: Math.max(60, Math.round(distanceMeters / 80) * 60),
        distanceMeters: Math.round(distanceMeters),
        minutes: Math.max(1, Math.round(distanceMeters / 80)),
        atAddress: distanceMeters <= NEIGHBORHOOD_TRANSPORT_AT_FOOT_METERS && Math.round(distanceMeters / 80) <= 2,
      };
      onSignal?.(signal);
      keepBestTransportSignal(byLine, signal);
    }
  }

  for (const candidate of input.heavyCandidates ?? []) {
    const station = candidate.station ?? candidate.entry?.station;
    for (const line of candidate.lines) {
      if (!HEAVY_SCORE_MODES.has(line.mode)) continue;
      const access = accessForHeavyLine(candidate, line);
      if (!Number.isFinite(access.totalSeconds) || access.totalSeconds < 0) continue;
      const eligibilitySeconds = access.journey?.source === "gtfs" ? getNearbyHeavyAccessTravelSeconds(access) : access.totalSeconds;
      if (!Number.isFinite(eligibilitySeconds) || eligibilitySeconds < 0) continue;
      // A current-line access cannot be created by riding that same line.
      if (!candidate.futureProjectsByLine?.[line.id] && access.journey?.sections
        .filter(isNearbyJourneyTransitSection).some(section => journeySectionMatchesLine(section, line))) continue;
      const signal: NeighborhoodTransportAccessSignal = {
        line,
        lineName: formatTransportLineName(line),
        station: station ? { ...station, id: candidate.entry?.id ?? station.id } : undefined,
        futureProject: candidate.futureProjectsByLine?.[line.id],
        source: "route",
        accessKind: access.kind === "direct" ? "walking" : "connection",
        totalSeconds: access.totalSeconds,
        travelSeconds: getNearbyHeavyAccessTravelSeconds(access),
        minutes: formatTransportMinutes(
          getNearbyHeavyAccessTravelSeconds(access),
          access.kind === "direct",
        ),
        distanceMeters: Math.max(0, Math.round(candidate.distanceMeters)),
        via: access.kind === "connection"
          ? formatJourneyTransitRoute(findLine, access.journey, line) ?? formatFeederLineName(input, access)
          : undefined,
        journey: access.journey,
        accessOptions: access.kind === "connection"
          ? transportAccessOptions(input, candidate, line, findLine)
          : undefined,
        contributionWeight: getNearbyHeavyAccessContributionWeight(access),
      };
      onSignal?.(signal);
      keepBestTransportSignal(byLine, signal);
    }
  }

  const signals = [...byLine.values()].map(signal => ({ ...signal,
    section: signal.futureProject || !signal.station ? undefined : resolveTransportSection(
      input.lineTopologies?.get(signal.line.id) ?? input.lineTopologies?.get(signal.line.sourceLineId ?? ""), signal.station, signal.journey,
    ),
  }));
  const immediateByLine = new Map<string, NeighborhoodTransportAccessSignal>();
  for (const signal of signals.filter(signal => signal.atAddress && !signal.futureProject)) {
    const key = transportAccessGroupKey(signal), previous = immediateByLine.get(key);
    if (!previous || signal.distanceMeters < previous.distanceMeters) immediateByLine.set(key, signal);
  }
  return signals.filter(signal => signal.futureProject || !immediateByLine.has(transportAccessGroupKey(signal))
    || immediateByLine.get(transportAccessGroupKey(signal)) === signal).sort(compareTransportAccessSignalsForDisplay);
}

function transportAccessOptions(
  input: NeighborhoodScoreInput,
  candidate: NearbyHeavyTransportCandidate,
  line: GlobalMapLine,
  findLine: (section: NearbyJourneySection) => GlobalMapLine | undefined,
): NeighborhoodTransportAccessOption[] {
  const options = new Map<string, NeighborhoodTransportAccessOption>();
  // Older line-only results describe proximity. Longer alternatives are
  // displayed as context when their destination station is known.
  const maxSeconds = candidate.station || candidate.entry?.station ? Infinity : NEIGHBORHOOD_ROUTED_TRANSPORT_LIMIT_SECONDS;
  for (const access of candidate.accessAlternativesByLine?.[line.id] ?? [accessForHeavyLine(candidate, line)]) {
    if (access.kind !== "connection" || !access.journey) continue;
    const seconds = getNearbyHeavyAccessTravelSeconds(access);
    const eligibility = access.journey.source === "gtfs" ? seconds : access.totalSeconds;
    if (!Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(eligibility) || eligibility < 0 || eligibility > maxSeconds) continue;
    const via = formatJourneyTransitRoute(findLine, access.journey, line) ?? formatFeederLineName(input, access);
    if (!via) continue;
    const key = normalizeScoreText(via);
    const previous = options.get(key);
    if (!previous || seconds < previous.travelSeconds) options.set(key, {
      via, minutes: formatTransportMinutes(seconds, false), travelSeconds: seconds, journey: access.journey,
    });
  }
  return [...options.values()].sort((a, b) => a.travelSeconds - b.travelSeconds || a.via.localeCompare(b.via, "fr-FR"));
}

function keepBestTransportSignal(
  byLine: Map<string, NeighborhoodTransportAccessSignal>,
  signal: NeighborhoodTransportAccessSignal,
): void {
  const key = signal.futureProject
    ? `future:${signal.futureProject.id}`
    : transportAccessSignalKey(signal);
  const current = byLine.get(key);
  if (!current) { byLine.set(key, signal); return; }
  const winner = compareTransportAccessSignals(signal, current) < 0 ? signal : current;
  // Merge alternatives only for the same line and final station.
  const options = new Map<string, NeighborhoodTransportAccessOption>();
  for (const option of [...(current.accessOptions ?? []), ...(signal.accessOptions ?? [])]) {
    const optionKey = normalizeScoreText(option.via), previous = options.get(optionKey);
    if (!previous || option.travelSeconds < previous.travelSeconds) options.set(optionKey, option);
  }
  const accessOptions = [...options.values()].sort((a, b) => a.travelSeconds - b.travelSeconds || a.via.localeCompare(b.via, "fr-FR"));
  byLine.set(key, { ...winner, atAddress: current.atAddress || signal.atAddress, ...(accessOptions.length ? { accessOptions } : {}) });
}

function compareTransportAccessSignals(
  left: NeighborhoodTransportAccessSignal,
  right: NeighborhoodTransportAccessSignal,
): number {
  const unverified = (signal: NeighborhoodTransportAccessSignal) => Number(Boolean(signal.journey?.sections.some(section => section.finalLineAccess && section.finalLineAccess.status !== "documented")));
  return unverified(left) - unverified(right) || Number(right.source === "route") - Number(left.source === "route")
    || left.travelSeconds - right.travelSeconds
    || left.totalSeconds - right.totalSeconds
    || left.minutes - right.minutes
    || left.distanceMeters - right.distanceMeters
    || left.lineName.localeCompare(right.lineName, "fr-FR");
}

function compareTransportAccessSignalsForDisplay(
  left: NeighborhoodTransportAccessSignal,
  right: NeighborhoodTransportAccessSignal,
): number {
  return left.minutes - right.minutes
    || Number(right.source === "route") - Number(left.source === "route")
    || left.travelSeconds - right.travelSeconds
    || left.distanceMeters - right.distanceMeters
    || left.lineName.localeCompare(right.lineName, "fr-FR");
}

function accessForHeavyLine(
  candidate: NearbyHeavyTransportCandidate,
  line: GlobalMapLine,
): NearbyHeavyTransportCandidate["access"] {
  return candidate.accessAlternativesByLine?.[line.id]?.[0]
    ?? candidate.accessByLine?.[line.id]
    ?? candidate.access;
}

export function formatTransportLineName(line: Pick<GlobalMapLine, "id" | "code" | "label" | "mode" | "sourceLineId" | "aliases">): string {
  const directLabel = line.label.trim();
  const knownLabel = [line.code, line.sourceLineId ?? "", line.id, ...line.aliases]
    .map(lineIdentityCode)
    .filter((code): code is string => Boolean(code))
    .map((code) => KNOWN_LINE_LABELS_BY_CODE[code])
    .find((label): label is string => Boolean(label));
  const lineLabel = !isOpaqueTransportLineLabel(directLabel)
    ? directLabel
    : (knownLabel ?? (directLabel || line.code.trim()));
  if (!lineLabel) return transportModeLabel(line.mode);
  return /^(?:métro|metro|rer|train|transilien|tram|tramway|cable|câble)\b/iu.test(lineLabel)
    ? lineLabel
    : `${transportModeLabel(line.mode)} ${lineLabel}`;
}

function formatFeederLineName(
  input: NeighborhoodScoreInput,
  access: NearbyHeavyTransportCandidate["access"],
): string | undefined {
  const references = [access.feederLineId, access.feederLineCode]
    .map((reference) => reference?.trim())
    .filter((reference): reference is string => Boolean(reference));
  const reference = references[0];
  if (!reference) return undefined;
  const feederLines = input.stations.flatMap((entry) => entry.lines);
  const exactFeeder = feederLines.find((line) => references.some((candidateReference) => [
    line.id,
    line.code,
    line.label,
    line.sourceLineId ?? "",
    ...line.aliases,
  ].some((value) => value.trim() === candidateReference)));
  const feeder = exactFeeder ?? feederLines.find((line) => [
    line.id,
    line.code,
    line.label,
    line.sourceLineId ?? "",
    ...line.aliases,
  ].some((value) => transportLineReferencesMatch(value, reference)));
  if (feeder) return formatTransportLineName(feeder);
  const mode = access.feederMode ? transportModeLabel(access.feederMode) : "transport";
  return `${mode} ${reference}`;
}

function formatJourneyTransitRoute(
  findLine: (section: NearbyJourneySection) => GlobalMapLine | undefined,
  journey: NearbyJourney | undefined,
  targetLine: GlobalMapLine,
): string | undefined {
  if (!journey) return undefined;
  const routeLabels: string[] = [];
  const seenLabels = new Set<string>();

  for (const section of journey.sections.filter(isNearbyJourneyTransitSection)) {
    const line = findLine(section);
    if (line && journeySectionMatchesLine(section, targetLine)) continue;
    const label = line
      ? formatTransportLineName(line)
      : formatJourneySectionLineName(section);
    if (!label) continue;
    const key = normalizeScoreText(label);
    if (seenLabels.has(key)) continue;
    seenLabels.add(key);
    routeLabels.push(label);
  }

  return routeLabels.join(" → ") || undefined;
}

export function journeySectionMatchesLine(section: NearbyJourneySection, line: GlobalMapLine): boolean {
  if (section.lineMode && section.lineMode !== line.mode) return false;
  const sectionReferences = [section.lineId, section.lineCode, ...(section.lineAliases ?? [])]
    .filter((value): value is string => Boolean(value?.trim()));
  const lineReferences = [line.id, line.code, line.label, line.sourceLineId, ...line.aliases]
    .filter((value): value is string => Boolean(value?.trim()));
  return sectionReferences.some((sectionReference) => lineReferences.some((lineReference) =>
    transportLineReferencesMatch(sectionReference, lineReference),
  ));
}

function formatJourneySectionLineName(section: NearbyJourneySection): string | undefined {
  const reference = [section.lineCode, ...(section.lineAliases ?? []), section.lineId]
    .find((value) => value?.trim() && !isOpaqueTransportLineLabel(value));
  if (!reference) return undefined;
  const mode = section.lineMode ?? journeySectionMode(section.mode);
  return mode ? `${transportModeLabel(mode)} ${reference.trim()}` : reference.trim();
}

function journeySectionMode(mode?: string): GlobalMapMode | undefined {
  switch ((mode ?? "").trim().toLocaleLowerCase("fr-FR")) {
    case "metro":
    case "métro": return "METRO";
    case "rer": return "RER";
    case "train": return "TRAIN";
    case "transilien": return "TRANSILIEN";
    case "tram":
    case "tramway": return "TRAM";
    case "noctilien": return "NOCTILIEN";
    case "cable":
    case "câble": return "CABLE";
    case "bus": return "BUS";
    default: return undefined;
  }
}

function formatTransportMinutes(seconds: number, directWalking: boolean): number {
  const rounded = directWalking ? Math.round(seconds / 60) : Math.ceil(seconds / 60);
  return Math.max(1, rounded);
}

export function coLocatedCurrentLines(
  input: NeighborhoodScoreInput,
  project: { lon: number; lat: number; coLocatedCurrentLineCodes?: readonly string[] },
  accessibleLineKeys: ReadonlySet<string>,
): GlobalMapLine[] {
  const linesByKey = new Map<string, GlobalMapLine>();
  const declaredCodes = project.coLocatedCurrentLineCodes ?? [];
  const addLine = (line: GlobalMapLine, nearProject: boolean): void => {
    if (!HEAVY_SCORE_MODES.has(line.mode)) return;
    const declared = declaredCodes.some((code) => transportLineReferencesMatch(line.code || line.label, code));
    if (!declared && (!nearProject || !accessibleLineKeys.has(lineKey(line)))) return;
    if (!declared && !accessibleLineKeys.has(lineKey(line))) return;
    linesByKey.set(lineKey(line), line);
  };
  for (const entry of input.stations) {
    const members = entry.memberStations.length > 0 ? entry.memberStations : [entry.station];
    const nearProject = members.some((station) => commercialDistanceMeters(station, project) <= 100);
    if (!nearProject) continue;
    for (const line of entry.lines) addLine(line, true);
  }
  for (const candidate of input.heavyCandidates ?? []) {
    if (commercialDistanceMeters(candidate.station, project) > 100) continue;
    for (const line of [
      ...candidate.lines,
      ...(candidate.correspondenceLines ?? []),
      ...(candidate.coLocatedHeavyLines ?? []),
    ]) {
      addLine(line, true);
    }
  }
  return [...linesByKey.values()];
}

export function transportLineReferencesMatch(left: string, right: string): boolean {
  const normalize = (value: string) => normalizeScoreText(value).replace(/[^a-z0-9]+/gu, "");
  const normalizedLeft = normalize(left);
  const normalizedRight = normalize(right);
  if (!normalizedLeft || !normalizedRight) return false;
  return normalizedLeft === normalizedRight
    || normalizedLeft.endsWith(normalizedRight)
    || normalizedRight.endsWith(normalizedLeft);
}

function lineIdentityCode(value: string): string | undefined {
  const match = value.match(/C\d{5}/iu);
  return match?.[0]?.toUpperCase();
}

export function isOpaqueTransportLineLabel(value: string): boolean {
  return /^(?:line:)?(?:IDFM:)?C\d{5}$/iu.test(value);
}

function transportModeLabel(mode: GlobalMapMode): string {
  switch (mode) {
    case "METRO": return "Métro";
    case "RER": return "RER";
    case "TRAIN": return "Train";
    case "TRANSILIEN": return "Transilien";
    case "TRAM": return "Tramway";
    case "CABLE": return "Câble";
    default: return mode;
  }
}

function stationAccessValues(signal: NeighborhoodTransportAccessSignal) {
  const options = signal.accessOptions ?? [];
  const via = options.length > 1 ? options.map(option => option.via).join(", ") : signal.via;
  const estimated = signal.journey?.sections.some(section => section.finalLineAccess?.status === "estimated");
  return {
    line: signal.lineName,
    minutes: estimated ? `≈${signal.minutes}` : signal.minutes,
    meters: signal.distanceMeters,
    via: signal.accessKind === "walking" ? " à pied" : via ? ` via ${via}` : "",
    station: signal.station?.name ?? "",
  };
}

export function makeTransportAccessFact(signal: NeighborhoodTransportAccessSignal): NeighborhoodFact {
  const contributionWeight = signal.contributionWeight ?? 1;
  const contextOnly = signal.travelSeconds > NEIGHBORHOOD_ROUTED_TRANSPORT_LIMIT_SECONDS;
  const finalStatus = signal.journey?.sections.find(section => section.finalLineAccess && section.finalLineAccess.status !== "documented")?.finalLineAccess?.status;
  const unclassified = signal.section?.kind === "unclassified";
  const reduced = contributionWeight === 0.5;
  const atAddress = signal.atAddress || signal.accessKind === "walking" && signal.minutes <= 2;
  const kind: NeighborhoodFactKind = atAddress
    ? "transportLineAtAddress"
    : signal.source === "route"
      ? "transportLineNearby"
      : signal.distanceMeters <= NEIGHBORHOOD_TRANSPORT_AT_FOOT_METERS
        ? "transportLineAtFoot"
        : "transportLineDistance";
  const options = signal.accessOptions ?? [];
  const values = stationAccessValues(signal);
  const fact = makeFact({
    id: `transport-line-${encodeURIComponent(transportAccessGroupKey(signal))}`,
    kind,
    category: "transport",
    polarity: contextOnly || contributionWeight === 0 ? "neutral" : "positive",
    contributionWeight: contextOnly ? 0 : contributionWeight,
    family: `transport-proximity:${transportAccessGroupKey(signal)}`,
    priority: (atAddress
      ? 13
      : signal.source === "route" ? 12 : signal.distanceMeters <= NEIGHBORHOOD_TRANSPORT_AT_FOOT_METERS ? 11 : 10) * contributionWeight,
    values,
    sourceKey: signal.source === "route" ? SOURCE_KEYS.heavyRoutes : SOURCE_KEYS.stations,
    proof: signal.source === "route" ? "direct" : "derived",
    ruleKey: finalStatus ? "nearbyStations.neighborhoodScore.rules.transportFinalAccessUnverified" : contextOnly ? "nearbyStations.neighborhoodScore.rules.transportAccessContext" : unclassified ? "nearbyStations.neighborhoodScore.rules.transportAccessUnclassified" : atAddress ? "nearbyStations.neighborhoodScore.rules.transportAtAddress" : reduced ? RULE_KEYS.transportBusReduced : signal.accessKind === "connection" && signal.journey?.sections.some(section => section.lineMode === "BUS" || section.lineMode === "NOCTILIEN")
      ? RULE_KEYS.transportBusAccess : signal.source === "route" ? RULE_KEYS.transportProximity : RULE_KEYS.transportDistance,
    ruleValues: { threshold: reduced ? NEARBY_HEAVY_BUS_ACCESS_MAX_SECONDS / 60 : signal.source === "route" ? NEIGHBORHOOD_ROUTED_TRANSPORT_LIMIT_SECONDS / 60 : 1_500, maximum: NEARBY_HEAVY_TOTAL_MAX_SECONDS / 60 },
    emphasis: atAddress && !contextOnly && contributionWeight > 0 ? "exceptional" : undefined,
    travel: signal.journey ? { journey: signal.journey,
      routes: options.length > 1 ? options.map(option => ({ line: option.via, accessMinutes: option.minutes, journey: option.journey })) : undefined,
    } : undefined,
  });
  fact.transportSection = signal.section;
  if (signal.station) {
    fact.transportMapAccess = {
      station: { id: signal.station.id, name: signal.station.name, lon: signal.station.lon, lat: signal.station.lat },
      lines: [signal.line],
      minutes: signal.minutes,
      via: signal.via,
      estimated: signal.source === "map" || Boolean(finalStatus),
    };
  }
  if (signal.station && signal.source === "route" && !atAddress) {
    fact.labelKey = "nearbyStations.neighborhoodScore.facts.transportStationNearby.label";
  }
  if (atAddress && signal.source === "route") fact.tooltipKey = "nearbyStations.neighborhoodScore.facts.transportLineAtAddressRouted.tooltip";
  // The tooltip describes the recommended route; its list details the choices.
  return options.length > 1
    ? { ...fact, tooltipValues: { ...values, via: signal.via ? ` via ${signal.via}` : "" } }
    : fact;
}

export function transportAccessSignalKey(signal: NeighborhoodTransportAccessSignal): string {
  return `${lineKey(signal.line)}${signal.station ? `:station:${signal.station.id}` : ""}`;
}

export function lineKey(line: Pick<GlobalMapLine, "id" | "code">): string {
  return line.code.trim()
    ? `code:${line.code.trim().toLocaleLowerCase("fr-FR")}`
    : `id:${line.id}`;
}

export function transportAccessGroupKey(signal: NeighborhoodTransportAccessSignal): string {
  return signal.futureProject ? `future:${signal.futureProject.id}`
    : `${lineKey(signal.line)}${signal.section ? `:${signal.section.id}` : ""}`;
}

/** One winning station per physical section; retain station signals for GPE destinations. */
export function selectBestTransportAccessSignals(signals: readonly NeighborhoodTransportAccessSignal[]): NeighborhoodTransportAccessSignal[] {
  const best = new Map<string, NeighborhoodTransportAccessSignal>();
  for (const signal of signals) {
    const key = transportAccessGroupKey(signal), previous = best.get(key);
    const unverified = (value: NeighborhoodTransportAccessSignal) => Number(Boolean(value.journey?.sections.some(section => section.finalLineAccess && section.finalLineAccess.status !== "documented")));
    if (!previous || unverified(signal) < unverified(previous) || unverified(signal) === unverified(previous) && (signal.travelSeconds < previous.travelSeconds
      || signal.travelSeconds === previous.travelSeconds && compareTransportAccessSignals(signal, previous) < 0)) best.set(key, signal);
  }
  return [...best.values()].sort(compareTransportAccessSignalsForDisplay);
}

export function buildHeavyTransportFacts(context: TransportFactsContext): NeighborhoodFact[] {
  const { accessSignals, scoredAccessSignals, hubCoveredAccessKeys } = context;
  const scoredKeys = new Set(scoredAccessSignals.map(transportAccessGroupKey));
  // Select before hub suppression, so a slower station of the same branch
  // does not reappear merely because its winner is described by a GPE fact.
  return selectBestTransportAccessSignals(accessSignals)
    .filter(signal => !hubCoveredAccessKeys.has(transportAccessSignalKey(signal)))
    .map(signal => {
      const group = transportAccessGroupKey(signal);
      const fact = makeTransportAccessFact(signal.section?.kind === "unclassified" && !scoredKeys.has(group)
        ? { ...signal, contributionWeight: 0 } : signal);
      if (fact.polarity !== "neutral" || signal.futureProject || signal.source !== "route") return fact;
      // A faster but more distant station need not displace a useful closer
      // approach. Keep each improvement in travel time as distance increases.
      const closer = accessSignals.filter(s => s.source === "route" && s.station && s.station.name !== signal.station?.name
        && s.distanceMeters < signal.distanceMeters && transportAccessGroupKey(s) === group
        && !hubCoveredAccessKeys.has(transportAccessSignalKey(s)))
        .sort((a, b) => a.distanceMeters - b.distanceMeters || compareTransportAccessSignals(a, b));
      let bestSeconds = Infinity;
      const alternatives = closer.filter(s => {
        if (s.travelSeconds >= bestSeconds) return false;
        bestSeconds = s.travelSeconds;
        return true;
      });
      if (alternatives.length) fact.nearerStationAccesses = alternatives.map(stationAccessValues);
      return fact;
    });
}
