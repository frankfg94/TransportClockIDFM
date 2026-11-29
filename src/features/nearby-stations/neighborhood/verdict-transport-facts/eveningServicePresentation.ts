import { EVENING_SERVICE_RULES, getEveningServiceDisplayDepartures, type EveningService, type EveningServiceDay } from "../../../../../shared/gtfs/eveningService";

export interface EveningServiceDisplayNight {
  weekday: number;
  /** Dates are exposed when a weekday varies or has only one sample in a multiweek set. */
  date?: string;
  observedDates: readonly string[];
  isVariation: boolean;
  weekBucket?: string;
  day: EveningServiceDay;
}

export interface EveningServiceDisplayGroup {
  key: string;
  nights: readonly EveningServiceDisplayNight[];
  status: EveningServiceDay["status"];
  departures: EveningServiceDay["departures"];
  thresholdSeconds?: number;
  nightCount: number;
}

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

function orderOfWeekday(weekday: number): number {
  return weekday === 0 ? 7 : weekday;
}

function scheduleSignature(day: EveningServiceDay): string {
  const departures = [...getEveningServiceDisplayDepartures(day)]
    .sort((left, right) => left.direction.localeCompare(right.direction)
      || left.destination.localeCompare(right.destination)
      || left.seconds - right.seconds)
    .map(({ direction, destination, seconds }) => [direction, destination, seconds]);
  return JSON.stringify([day.status, departures]);
}

function serviceWeek(date: string): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(4, 6)) - 1;
  const day = Number(date.slice(6, 8));
  const value = new Date(Date.UTC(year, month, day));
  const daysSinceMonday = (value.getUTCDay() + 6) % 7;
  value.setUTCDate(value.getUTCDate() - daysSinceMonday);
  return value.toISOString().slice(0, 10);
}

function thresholdFor(weekday: number): number | undefined {
  if (weekday >= 1 && weekday <= 4) return EVENING_SERVICE_RULES.weekdayLate;
  if (weekday === 5 || weekday === 6) return EVENING_SERVICE_RULES.weekendLate;
  return undefined;
}

/**
 * Compresses repeat observations without hiding a date-specific timetable change.
 * A weekday is collapsed only when every sampled service date has the exact same
 * status, directions, destinations and departure seconds.
 */
export function buildEveningServiceDisplayGroups(service?: Pick<EveningService, "days">): EveningServiceDisplayGroup[] {
  if (!service?.days.length) return [];

  const byWeekday = new Map<number, EveningServiceDay[]>();
  for (const day of service.days) {
    const nights = byWeekday.get(day.weekday) ?? [];
    nights.push(day);
    byWeekday.set(day.weekday, nights);
  }
  const hasRepeatedWeekdays = [...byWeekday.values()].some(nights => nights.length > 1);

  const displayNights: EveningServiceDisplayNight[] = [];
  for (const weekday of WEEKDAY_ORDER) {
    const samples = (byWeekday.get(weekday) ?? []).slice().sort((left, right) => left.date.localeCompare(right.date));
    if (!samples.length) continue;
    const signatures = new Set(samples.map(scheduleSignature));
    if (signatures.size === 1) {
      displayNights.push({
        weekday,
        date: samples.length === 1 && hasRepeatedWeekdays ? samples[0]!.date : undefined,
        observedDates: samples.map(sample => sample.date),
        isVariation: false,
        weekBucket: samples.length === 1 && hasRepeatedWeekdays ? serviceWeek(samples[0]!.date) : undefined,
        day: samples[0]!,
      });
      continue;
    }
    for (const day of samples) {
      displayNights.push({
        weekday,
        date: day.date,
        observedDates: [day.date],
        isVariation: true,
        weekBucket: serviceWeek(day.date),
        day,
      });
    }
  }

  const grouped = new Map<string, EveningServiceDisplayNight[]>();
  for (const night of displayNights) {
    const context = night.date
      ? `dated:${night.weekBucket}`
      : `stable:${night.observedDates.length}`;
    const key = JSON.stringify([
      thresholdFor(night.weekday) ?? "no-threshold",
      scheduleSignature(night.day),
      context,
    ]);
    const nights = grouped.get(key) ?? [];
    nights.push(night);
    grouped.set(key, nights);
  }

  return [...grouped.entries()].map(([key, nights]) => {
    const ordered = nights.slice().sort((left, right) => orderOfWeekday(left.weekday) - orderOfWeekday(right.weekday)
      || (left.date ?? "").localeCompare(right.date ?? ""));
    return {
      key,
      nights: ordered,
      status: ordered[0]!.day.status,
      departures: getEveningServiceDisplayDepartures(ordered[0]!.day),
      thresholdSeconds: thresholdFor(ordered[0]!.weekday),
      nightCount: ordered.length,
    };
  }).sort((left, right) => {
    const weekdayDelta = orderOfWeekday(left.nights[0]!.weekday) - orderOfWeekday(right.nights[0]!.weekday);
    if (weekdayDelta) return weekdayDelta;
    return (left.nights[0]!.date ?? "").localeCompare(right.nights[0]!.date ?? "");
  });
}
