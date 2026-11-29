import type { InjectionKey, Ref } from "vue";
import type { NeighborhoodFact } from "./neighborhood/contracts";
import { isNearbyJourneyTransitSection, isNearbyJourneyWalkingSection } from "./nearbyJourneyTiming";
import { formatTransportLineName } from "./neighborhood/verdict-transport-facts/heavyTransports";

export const factTimetableCalendarKey: InjectionKey<{
  date: Readonly<Ref<string>>;
  version: Readonly<Ref<string>>;
  ready: Readonly<Ref<boolean>>;
}> = Symbol("factTimetableCalendar");

export function chateletDepartureLegs(fact: NeighborhoodFact) {
  if (!fact.kind.startsWith("chatelet") || fact.category !== "transport") return;
  const sections = fact.travel?.journey.sections;
  if (!sections) return;
  const indices = sections.flatMap((section, index) => isNearbyJourneyTransitSection(section) ? [index] : []);
  const legs = indices.map((index, position) => {
    const ride = sections[index]!;
    const target = rideDepartureTarget(ride, true);
    const next = indices[position + 1];
    const transferSeconds = next === undefined ? 0 : sections.slice(index + 1, next)
      .filter(isNearbyJourneyWalkingSection).reduce((sum, section) => sum + section.durationSeconds, 0);
    return target && { ...target, transferSeconds };
  });
  return legs.length && legs.every(leg => leg !== undefined) ? legs : undefined;
}

export function factLastDepartureTarget(fact: NeighborhoodFact) {
  if (fact.kind.startsWith("chatelet")) return chateletDepartureLegs(fact)?.[0];
  if (fact.category !== "transport" || fact.polarity === "negative"
    || (!fact.transportMapAccess && fact.kind !== "transportHub")) return;

  const ride = fact.travel?.journey.sections.findLast(isNearbyJourneyTransitSection);
  if (ride) return rideDepartureTarget(ride);

  const access = fact.transportMapAccess;
  const line = access?.lines[0];
  if (access?.station.id && line && access.lines.length === 1) {
    return { lineId: line.id, lineLabel: formatTransportLineName(line), stationId: access.station.id,
      stationName: access.station.name, destinationId: undefined, destinationName: undefined };
  }
}

function rideDepartureTarget(ride: import("./nearbyHeavyTransports").NearbyJourneySection, exactPlatform = false) {
    const stationId = (exactPlatform ? ride.fromStopPointId : undefined) ?? ride.fromStopAreaId ?? ride.fromStopPointId;
    const destinationId = (exactPlatform ? ride.toStopPointId : undefined) ?? ride.toStopAreaId ?? ride.toStopPointId;
    if (!ride.lineId || !stationId || !destinationId || !ride.fromName || !ride.toName) return;
    const lineLabel = ride.lineMode ? formatTransportLineName({
      id: ride.lineId, code: ride.lineCode ?? "", label: ride.lineCode ?? "", mode: ride.lineMode,
      aliases: ride.lineAliases ?? [],
    }) : (ride.lineCode ?? ride.lineId);
    return { lineId: ride.lineId, lineLabel, stationId, stationName: ride.fromName, destinationId, destinationName: ride.toName };
  }


/** Access facts end at the platform, before boarding the line they describe. */
export function factLastDepartureConnection(fact: NeighborhoodFact) {
  const line = fact.transportMapAccess?.lines[0];
  const sections = fact.travel?.journey.sections;
  if (!line || fact.transportMapAccess?.lines.length !== 1 || !sections) return;
  const lastRide = sections.findLastIndex(isNearbyJourneyTransitSection);
  if (lastRide < 0) return;
  const access = sections.slice(lastRide + 1);
  const finalWalk = access.findLast(section => section.finalLineAccess?.status === "documented");
  const stationId = finalWalk?.toStopPointId ?? finalWalk?.toStopAreaId;
  if (!stationId || !fact.transportMapAccess?.station.name) return;
  return { lineId: line.id, lineLabel: formatTransportLineName(line), stationId,
    stationName: fact.transportMapAccess.station.name,
    walkingSeconds: access.filter(isNearbyJourneyWalkingSection).reduce((total, section) => total + section.durationSeconds, 0) };
}
