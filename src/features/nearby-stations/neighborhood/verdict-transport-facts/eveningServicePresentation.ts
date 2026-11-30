import { EVENING_SERVICE_RULES, getEveningServiceDisplayDepartures, type EveningService, type EveningServiceDay, type EveningServiceDeparture } from "../../../../../shared/gtfs/eveningService";

interface SummaryDeparture extends EveningServiceDeparture {
  latestSeconds: number;
  occasional: boolean;
}

export interface EveningServiceDisplayGroup {
  key: string;
  weekdays: number[];
  status: EveningServiceDay["status"];
  departures: SummaryDeparture[];
  thresholdSeconds?: number;
  nightCount: number;
  varies: boolean;
}

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
export const EVENING_SERVICE_DISPLAY_TOLERANCE = 5 * 60;

export function buildEveningServiceDisplayGroups(service?: Pick<EveningService, "days">): EveningServiceDisplayGroup[] {
  const groups: EveningServiceDisplayGroup[] = [];
  for (const weekday of WEEKDAY_ORDER) {
    const days = service?.days.filter(day => day.weekday === weekday) ?? [];
    if (!days.length) continue;

    const observed = days.filter(day => day.status === "ready" || day.status === "no-departures");
    const departuresByKey = new Map<string, SummaryDeparture & { nightCount: number }>();
    for (const day of observed) {
      for (const departure of getEveningServiceDisplayDepartures(day)) {
        const key = JSON.stringify([departure.direction, departure.destination]);
        const previous = departuresByKey.get(key);
        departuresByKey.set(key, {
          ...departure,
          seconds: Math.min(previous?.seconds ?? departure.seconds, departure.seconds),
          latestSeconds: Math.max(previous?.latestSeconds ?? departure.seconds, departure.seconds),
          nightCount: (previous?.nightCount ?? 0) + 1,
          occasional: false,
        });
      }
    }
    const departures = [...departuresByKey.values()]
      .map(({ nightCount, ...departure }) => ({ ...departure, occasional: nightCount < observed.length }))
      .sort((a, b) => a.direction.localeCompare(b.direction) || a.destination.localeCompare(b.destination));

    const status = departures.length ? "ready" : observed.length === days.length ? "no-departures" : "unavailable";
    const thresholdSeconds = weekday === 0 ? undefined
      : weekday >= 5 ? EVENING_SERVICE_RULES.weekendLate : EVENING_SERVICE_RULES.weekdayLate;
    const varies = observed.length !== days.length || departures.some(entry => entry.occasional || entry.latestSeconds !== entry.seconds);

    const match = groups.find(group => group.status === status && group.thresholdSeconds === thresholdSeconds
      && group.departures.length === departures.length && departures.every((entry, index) => {
        const other = group.departures[index]!;
        return entry.direction === other.direction && entry.destination === other.destination && entry.occasional === other.occasional
          && (Math.max(entry.latestSeconds, other.latestSeconds) - Math.min(entry.seconds, other.seconds) <= EVENING_SERVICE_DISPLAY_TOLERANCE
            || (entry.seconds === other.seconds && entry.latestSeconds === other.latestSeconds))
          && (thresholdSeconds === undefined || (entry.seconds > thresholdSeconds) === (other.seconds > thresholdSeconds));
      }));
    if (!match) {
      groups.push({ key: String(weekday), weekdays: [weekday], status, departures, thresholdSeconds, nightCount: days.length, varies });
      continue;
    }
    match.weekdays.push(weekday);
    match.nightCount += days.length;
    match.varies ||= varies;
    departures.forEach((entry, index) => {
      const previous = match.departures[index]!;
      previous.seconds = Math.min(previous.seconds, entry.seconds);
      previous.latestSeconds = Math.max(previous.latestSeconds, entry.latestSeconds);
      match.varies ||= previous.seconds !== previous.latestSeconds;
    });
  }
  return groups;
}
