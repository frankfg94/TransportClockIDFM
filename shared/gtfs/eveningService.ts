import type { LineTopology } from "../../server/services/topology/types";
import type { GtfsLineTimetableResponse, GtfsLineTimetableCall } from "../../src/types/lineFrequencyTimetable";
import { canonicalGtfsTimetableStationId } from "../../src/features/line-map/lineFrequencyTimetableIntervals";
import { mapFrequencyStops } from "./frequencyTopology";
import { GTFS_FREQUENCY_WINDOWS } from "./frequencyComputation";
import { shiftGtfsDate } from "./timetableCalendar";

const DAY = 24 * 3600;
// IDFM can place overnight trips on the next calendar date with 00:xx times.
const OVERNIGHT_CUTOFF = 3 * 3600;
export const EVENING_SERVICE_RULES = {
  weekdayLate: DAY + 30 * 60,
  weekendLate: DAY + 85 * 60,
  early: 23 * 3600,
  frequencyStart: 21 * 3600,
  frequencyEnd: GTFS_FREQUENCY_WINDOWS.find(window => window.start === 19 * 3600)!.end,
  lowGap: 30 * 60,
  minimumGaps: 3,
  sampleDays: 14,
} as const;

export type EveningStation = { id: string; name: string; lon?: number; lat?: number };
type Timetable = Pick<GtfsLineTimetableResponse, "status" | "stops" | "trips" | "datasetVersion">;
export type EveningServiceDeparture = { direction: string; destination: string; seconds: number };
type LastDeparture = EveningServiceDeparture;
type ReturnCadence = { direction: string; from: string; gaps: number; medianSeconds?: number; lastSeconds: number };
export interface EveningServiceDay {
  date: string;
  weekday: number;
  status: Timetable["status"] | "station-missing" | "no-departures" | "unavailable";
  departures: LastDeparture[];
  /** Latest usable departure serving each displayed destination; excluded from score calculations. */
  displayDepartures?: LastDeparture[];
  returns: ReturnCadence[];
}
export interface EveningService {
  datasetVersion?: string;
  days: EveningServiceDay[];
  amplitude: "late" | "early" | "neutral" | "unknown";
  late: { week: (LastDeparture & { weekday: number })[]; weekend: (LastDeparture & { weekday: number })[] };
  cadence: "low" | "normal" | "unknown";
  lowCadence: (ReturnCadence & { weekday: number })[];
}
type ParisCalls = { direction: string; from: string; times: Set<number> };
type RawDay = EveningServiceDay & { parisCalls: Map<string, ParisCalls> };

export function eveningServiceDates(reference: string, coverage: { startDate: string; endDate: string }) {
  const earliest = coverage.startDate;
  const latestStart = [earliest, shiftGtfsDate(coverage.endDate, 1 - EVENING_SERVICE_RULES.sampleDays)].sort().at(-1)!;
  const start = [earliest, shiftGtfsDate(reference, -6), latestStart].sort()[1]!;
  return Array.from({ length: EVENING_SERVICE_RULES.sampleDays }, (_, offset) => shiftGtfsDate(start, offset))
    .filter(date => date <= coverage.endDate);
}

function usableBoarding(call: GtfsLineTimetableCall) {
  return call.pickupType === 0 && call.departure !== null && Number.isFinite(call.departure) && call.departure >= 0;
}

function emptyDay(date: string, status: EveningServiceDay["status"]): RawDay {
  const weekday = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6))).getUTCDay();
  return { date, weekday, status, departures: [], returns: [], parisCalls: new Map() };
}

function startsAfterMidnight(trip: Timetable["trips"][number]) {
  const start = trip.calls[0]?.departure ?? trip.calls[0]?.arrival;
  return start != null && start >= 0 && start < OVERNIGHT_CUTOFF;
}

function timetableForNight(date: string, evening: Timetable, morning?: Timetable): Timetable {
  const trips = evening.trips.filter(trip => trip.serviceDate === date && !startsAfterMidnight(trip));
  if (morning?.status !== "ready" || morning.datasetVersion !== evening.datasetVersion) return { ...evening, trips };

  const morningDate = shiftGtfsDate(date, 1);
  for (const trip of morning.trips) {
    if (trip.serviceDate !== morningDate || !startsAfterMidnight(trip)) continue;
    trips.push({
      ...trip,
      serviceDate: date,
      calls: trip.calls.map(call => ({
        ...call,
        arrival: call.arrival === null ? null : call.arrival + DAY,
        departure: call.departure === null ? null : call.departure + DAY,
      })),
    });
  }
  return { ...evening, trips };
}

function measureDay(date: string, timetable: Timetable, station: EveningStation, parisStops: ReadonlyMap<string, string>): RawDay {
  const day = emptyDay(date, timetable.status);
  if (timetable.status !== "ready") return day;
  const id = canonicalGtfsTimetableStationId(station.id);
  const matching = new Set(timetable.stops.filter(stop => [stop.id, stop.parentId, stop.topologyId]
    .some(value => value && canonicalGtfsTimetableStationId(value) === id)).map(stop => stop.id));
  if (!matching.size) return { ...day, status: "station-missing" };
  const names = new Map(timetable.stops.map(stop => [stop.id, stop.name]));
  const latest = new Map<string, LastDeparture>();
  for (const trip of timetable.trips) {
    if (trip.serviceDate !== date) continue;
    const end = trip.calls.at(-1);
    const destination = (end && names.get(end.stopId)) || trip.headsign || "";
    const direction = trip.directionId ?? destination;
    const key = JSON.stringify([direction, destination]);
    for (const [index, stop] of trip.calls.entries()) {
      if (!matching.has(stop.stopId)) continue;
      if (usableBoarding(stop) && trip.calls.slice(index + 1).some(next => next.dropOffType === 0 && !matching.has(next.stopId))) {
        const seconds = stop.departure!;
        if (seconds > (latest.get(key)?.seconds ?? -1)) latest.set(key, { direction, destination, seconds });
      }
      if (stop.dropOffType !== 0) continue;
      for (const earlier of trip.calls.slice(0, index)) {
        if (!usableBoarding(earlier) || matching.has(earlier.stopId)) continue;
        const from = parisStops.get(earlier.stopId);
        if (!from) continue;
        const origin = JSON.stringify([direction, from]);
        if (!day.parisCalls.has(origin)) day.parisCalls.set(origin, { direction, from, times: new Set() });
        day.parisCalls.get(origin)!.times.add(earlier.departure!);
      }
    }
  }
  day.departures = [...latest.values()].sort((a, b) => a.direction.localeCompare(b.direction) || a.destination.localeCompare(b.destination));
  const targets = new Map<string, LastDeparture>();
  for (const departure of day.departures) {
    if (departure.destination && !targets.has(departure.destination)) targets.set(departure.destination, departure);
  }
  const latestServing = new Map<string, LastDeparture>();
  if (targets.size) for (const trip of timetable.trips) {
    if (trip.serviceDate !== date) continue;
    for (const [index, stop] of trip.calls.entries()) {
      if (!matching.has(stop.stopId) || !usableBoarding(stop)) continue;
      const seconds = stop.departure!;
      for (const served of trip.calls.slice(index + 1)) {
        if (served.dropOffType !== 0 || matching.has(served.stopId)) continue;
        const destination = names.get(served.stopId);
        const target = destination && targets.get(destination);
        if (!target || seconds <= (latestServing.get(destination!)?.seconds ?? -1)) continue;
        latestServing.set(destination!, { ...target, seconds });
      }
    }
  }
  day.displayDepartures = [...targets].map(([destination, fallback]) => latestServing.get(destination) ?? fallback)
    .sort((a, b) => a.direction.localeCompare(b.direction) || a.destination.localeCompare(b.destination));
  day.status = day.departures.length ? "ready" : "no-departures";
  return day;
}

/** Display evidence can include through trains; business scoring remains terminal based. */
export function getEveningServiceDisplayDepartures(
  day: Pick<EveningServiceDay, "departures" | "displayDepartures">,
): EveningServiceDeparture[] {
  return day.displayDepartures ?? day.departures;
}

function measureCadence(calls: ParisCalls): ReturnCadence {
  const { times, ...details } = calls;
  const { frequencyStart, frequencyEnd, minimumGaps } = EVENING_SERVICE_RULES;
  const useful = [...times].filter(time => time >= frequencyStart && time < frequencyEnd).sort((a, b) => a - b);
  const gaps = useful.slice(1).map((time, i) => time - useful[i]!).sort((a, b) => a - b);
  const middle = Math.floor(gaps.length / 2);
  return { ...details, gaps: gaps.length, lastSeconds: Math.max(...times),
    medianSeconds: gaps.length < minimumGaps ? undefined : gaps.length % 2 ? gaps[middle]!
      : (gaps[middle - 1]! + gaps[middle]!) / 2 };
}

export async function loadEveningService(options: {
  dates: readonly string[];
  station: EveningStation;
  topology?: LineTopology;
  loadDay: (date: string) => Promise<Timetable>;
  assertCurrent?: () => void;
}): Promise<EveningService> {
  const raw: RawDay[] = [];
  let datasetVersion: string | undefined;
  let mappedStops: Map<string, string> | undefined;
  const paris = new Map(options.topology?.stations.filter(station => /^paris(?:\s+\d{1,2}(?:e|er)?)?$/iu.test(station.city?.trim() ?? ""))
    .map(station => [station.id, station.name]));
  const topologyId = options.topology && mapFrequencyStops([options.station], options.topology).get(options.station.id);
  const station = topologyId ? { ...options.station, id: topologyId } : options.station;
  let nextDate: string | undefined;
  let nextDay: Timetable | undefined;
  const loadDay = (date: string) => options.loadDay(date).catch(() => undefined);
  for (const date of options.dates) {
    options.assertCurrent?.();
    const evening = date === nextDate ? nextDay : await loadDay(date);
    options.assertCurrent?.();
    nextDate = evening?.status === "ready" ? shiftGtfsDate(date, 1) : undefined;
    nextDay = nextDate ? await loadDay(nextDate) : undefined;
    options.assertCurrent?.();
    if (!evening) {
      raw.push(emptyDay(date, "unavailable"));
      continue;
    }
    const day = timetableForNight(date, evening, nextDay);
    datasetVersion ??= day.datasetVersion;
    if (!mappedStops && day.status === "ready") {
      mappedStops = new Map(day.stops.flatMap(stop => {
        const name = stop.topologyId && paris.get(stop.topologyId);
        return name ? [[stop.id, name]] : [];
      }));
    }
    // Prefer literal station identity when present. Topology mapping also
    // resolves the compound station IDs used by the neighborhood catalogue.
    const direct = measureDay(date, day, options.station, mappedStops ?? new Map());
    raw.push(direct.status === "station-missing" && topologyId ? measureDay(date, day, station, mappedStops ?? new Map()) : direct);
  }

  // A single boarding stop per direction across dates avoids counting a train
  // twice as it crosses Paris. Prefer the stop serving most useful missions.
  const origins = new Map<string, { direction: string; observations: number }>();
  for (const day of raw) for (const [key, calls] of day.parisCalls) {
    const observations = [...calls.times].filter(time => time >= EVENING_SERVICE_RULES.frequencyStart && time < EVENING_SERVICE_RULES.frequencyEnd).length;
    origins.set(key, { direction: calls.direction, observations: (origins.get(key)?.observations ?? 0) + observations });
  }
  const directions = new Set<string>();
  const selected = [...origins].sort(([a, first], [b, second]) => second.observations - first.observations || a.localeCompare(b))
    .flatMap(([key, origin]) => {
      if (directions.has(origin.direction)) return [];
      directions.add(origin.direction);
      return [key];
    });
  const days = raw.map(({ parisCalls, ...day }) => ({
    ...day, returns: selected.flatMap(key => {
      const calls = parisCalls.get(key);
      return calls ? [measureCadence(calls)] : [];
    }),
  }));

  return { datasetVersion, days, ...assessEveningService(days) };
}

export function assessEveningService(days: EveningServiceDay[]): Pick<EveningService, "amplitude" | "late" | "cadence" | "lowCadence"> {
  const late: EveningService["late"] = { week: [], weekend: [] };
  const lowCadence: EveningService["lowCadence"] = [];
  let complete = true;
  let early = true;
  let cadenceMeasured = false;
  for (const weekday of [1, 2, 3, 4, 5, 6, 0]) {
    const nights = days.filter(day => day.weekday === weekday && day.status === "ready");
    if (nights.length < 2) complete = false;
    if (nights.some(day => day.departures.some(call => call.seconds > EVENING_SERVICE_RULES.early))) early = false;
    if (nights.length < 2) continue;
    const first = nights[0]!;
    const weekend = weekday === 5 || weekday === 6;
    const threshold = weekend ? EVENING_SERVICE_RULES.weekendLate : EVENING_SERVICE_RULES.weekdayLate;
    // Repeated evidence of the same direction/terminus on a named night.
    // Sunday is retained as evidence and participates in the early check.
    if (weekday !== 0) for (const departure of first.departures) {
      const matches = nights.flatMap(day => day.departures.filter(value => value.direction === departure.direction && value.destination === departure.destination));
      if (matches.length === nights.length && matches.every(value => value.seconds > threshold)) {
        (weekend ? late.weekend : late.week).push({ ...departure, weekday, seconds: Math.min(...matches.map(value => value.seconds)) });
      }
    }
    for (const candidate of first.returns) {
      const measured = nights.flatMap(day => day.returns.filter(value => value.direction === candidate.direction
        && value.from === candidate.from && value.medianSeconds !== undefined));
      if (measured.length !== nights.length) continue;
      cadenceMeasured = true;
      if (measured.every(value => value.medianSeconds! >= EVENING_SERVICE_RULES.lowGap)) {
        lowCadence.push({ ...candidate, weekday, medianSeconds: Math.min(...measured.map(value => value.medianSeconds!)) });
      }
    }
  }
  return {
    amplitude: late.week.length || late.weekend.length ? "late" : complete ? early ? "early" : "neutral" : "unknown",
    late,
    cadence: lowCadence.length ? "low" : cadenceMeasured ? "normal" : "unknown",
    lowCadence,
  };
}
