import type { GtfsLineTimetableResponse, GtfsLineTimetableStop } from "../../src/types/lineFrequencyTimetable";
import { canonicalGtfsTimetableStationId } from "../../src/features/line-map/lineFrequencyTimetableIntervals";

export interface GtfsLastService { seconds: number; stopName?: string; destinationName?: string }

/** Latest ordinary boarding that actually reaches a later alighting stop. */
export function findGtfsLastDeparture(
  timetable: Pick<GtfsLineTimetableResponse, "status" | "stops" | "trips">,
  stationId: string,
  destinationId?: string,
  arriveBy?: number,
): GtfsLastService | undefined {
  if (timetable.status !== "ready") return;
  const boarding = new Set(timetable.stops.filter(stop => stopMatchesStation(stop, stationId)).map(stop => stop.id));
  const destination = destinationId
    ? new Set(timetable.stops.filter(stop => stopMatchesStation(stop, destinationId)).map(stop => stop.id)) : undefined;
  if (!boarding.size || destination?.size === 0) return;
  const names = new Map(timetable.stops.map(stop => [stop.id, stop.name]));
  let latest: GtfsLastService | undefined;
  for (const trip of timetable.trips) {
    let alighting: string | undefined;
    for (let i = trip.calls.length - 1; i >= 0; i--) {
      const call = trip.calls[i]!;
      if (alighting && boarding.has(call.stopId) && call.pickupType === 0
        && call.departure !== null && Number.isFinite(call.departure) && call.departure > (latest?.seconds ?? -1)) {
        latest = { seconds: call.departure, stopName: names.get(call.stopId), destinationName: names.get(alighting) };
      }
      if (!alighting && call.dropOffType === 0 && !boarding.has(call.stopId)
        && (!destination || destination.has(call.stopId))
        && (arriveBy === undefined || (call.arrival !== null && call.arrival <= arriveBy))) alighting = call.stopId;
    }
  }
  return latest;
}
export function findGtfsLastService(timetable: Pick<GtfsLineTimetableResponse, "status" | "stops" | "trips">, stationId?: string): GtfsLastService | undefined {
  if (timetable.status !== "ready") return undefined;
  const matchingStops = stationId ? timetable.stops.filter(stop => stopMatchesStation(stop, stationId)) : timetable.stops;
  const stopIds = new Set(matchingStops.map(stop => stop.id));
  if (stopIds.size === 0 && stationId) return undefined;
  let latest: GtfsLastService | undefined;
  for (const trip of timetable.trips) for (const call of trip.calls) {
    if (!stopIds.has(call.stopId)) continue;
    // An arrival-only terminal or a no-pickup call is not a usable departure.
    if (call.pickupType === 1) continue;
    const seconds = call.departure;
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) continue;
    if (!latest || seconds > latest.seconds) latest = { seconds, stopName: timetable.stops.find(stop => stop.id === call.stopId)?.name };
  }
  return latest;
}
function stopMatchesStation(stop: GtfsLineTimetableStop, stationId: string): boolean {
  const wanted = canonicalGtfsTimetableStationId(stationId);
  return [stop.id, stop.parentId, stop.topologyId].filter((value): value is string => Boolean(value))
    .some(value => canonicalGtfsTimetableStationId(value) === wanted);
}
