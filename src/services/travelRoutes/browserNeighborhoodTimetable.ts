import type { GtfsLineFrequencyResponse } from "../../types/lineFrequency";
import { findGtfsLastDeparture, findGtfsLastService, type GtfsLastService } from "../../../shared/gtfs/lastService";
import { fetchGtfsLineFrequency, getGtfsServiceDate } from "../lineFrequency";
import { fetchLineTopology } from "../lineTopology";
import { eveningServiceDates, loadEveningService, type EveningService, type EveningStation } from "../../../shared/gtfs/eveningService";
import { fetchGtfsLineTimetable } from "../lineFrequencyTimetable";
import { assertNeighborhoodTimetableAvailable } from "../../features/nearby-stations/neighborhoodJourneys";
import { canUseBrowserNeighborhoodGtfs, requestBrowserNeighborhoodGtfs } from "./browserNeighborhoodGtfs";

export async function fetchNeighborhoodGtfsFrequency(lineId: string, options: { signal?: AbortSignal; serviceDate?: string } = {}): Promise<GtfsLineFrequencyResponse> {
  if (!canUseBrowserNeighborhoodGtfs()) return fetchGtfsLineFrequency(lineId, options);
  const profile = await requestBrowserNeighborhoodGtfs<GtfsLineFrequencyResponse>({ kind: "frequency", lineId, serviceDate: options.serviceDate }, options.signal ?? new AbortController().signal);
  if (profile.source !== "gtfs" || profile.lineId !== lineId) throw new Error("Unsupported browser GTFS frequency contract");
  return profile;
}
export async function fetchNeighborhoodGtfsLastService(lineId: string, stationId?: string, options: { signal?: AbortSignal; serviceDate?: string } = {}): Promise<GtfsLastService | undefined> {
  if (!canUseBrowserNeighborhoodGtfs()) {
    const timetable = await fetchGtfsLineTimetable(lineId, options);
    assertNeighborhoodTimetableAvailable(timetable.status, timetable.serviceDate);
    return findGtfsLastService(timetable, stationId);
  }
  return requestBrowserNeighborhoodGtfs<GtfsLastService | undefined>({ kind: "last-service", lineId, stationId, serviceDate: options.serviceDate }, options.signal ?? new AbortController().signal);
}

export async function fetchNeighborhoodGtfsLastDeparture(
  lineId: string, stationId: string, destinationId: string | undefined,
  options: { signal: AbortSignal; serviceDate: string; arriveBy?: number },
): Promise<GtfsLastService | undefined> {
  if (canUseBrowserNeighborhoodGtfs()) {
    return requestBrowserNeighborhoodGtfs<GtfsLastService | undefined>({
      kind: "last-service", lineId, stationId, serviceDate: options.serviceDate, departure: { destinationId, arriveBy: options.arriveBy },
    }, options.signal);
  }
  return findGtfsLastDeparture(await fetchGtfsLineTimetable(lineId, options), stationId, destinationId, options.arriveBy);
}

export async function fetchNeighborhoodGtfsEveningService(
  lineId: string, station: EveningStation, options: { signal?: AbortSignal; serviceDate?: string } = {},
): Promise<EveningService> {
  const serviceDate = options.serviceDate ?? getGtfsServiceDate();
  const signal = options.signal ?? new AbortController().signal;
  if (canUseBrowserNeighborhoodGtfs()) {
    return requestBrowserNeighborhoodGtfs<EveningService>({ kind: "evening-service", lineId, station, serviceDate }, signal);
  }
  const [reference, topology] = await Promise.all([
    fetchGtfsLineTimetable(lineId, { serviceDate, signal }),
    fetchLineTopology(lineId, signal).catch(() => undefined),
  ]);
  return loadEveningService({
    dates: reference.coverage ? eveningServiceDates(serviceDate, reference.coverage) : [serviceDate],
    station, topology,
    assertCurrent: () => signal.throwIfAborted(),
    loadDay: date => date === serviceDate ? Promise.resolve(reference) : fetchGtfsLineTimetable(lineId, { serviceDate: date, signal }),
  });
}
