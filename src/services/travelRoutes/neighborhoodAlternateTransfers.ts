import type { GtfsRoutingIndex } from "../../../shared/gtfs/routingTypes";
import type { GtfsManifest } from "../../../server/services/gtfs/types";
import { toServerApiUrl } from "../serverApi";
import { createNeighborhoodGtfsAssetReader } from "./neighborhoodGtfsAssets";

const readAsset = createNeighborhoodGtfsAssetReader();

/** Reuse only published, directed transfer minima for alternate quays. */
export function documentedAlternateTransfers(
  index: GtfsRoutingIndex, fromId: string, toId: string,
): Array<{ stationId: string; seconds: number }> {
  const from = index.stops.findIndex(stop => stop.id === fromId);
  const to = index.stops.findIndex(stop => stop.id === toId);
  const parent = index.stops[from]?.parentId;
  if (!parent || to < 0) return [];
  const pathways = new Set(index.pathwayTransferIndices);
  // A scoped transfer requires the precise pair of trips. Leave those pairs
  // to the route engine instead of applying a generic minimum.
  const excluded = new Set(index.scopedTransfers.filter(rule => rule.to === to).map(rule => rule.from));
  const minimums = new Map<number, number>();
  for (const [ordinal, [origin, destination, seconds]] of index.transfers.entries()) {
    if (destination !== to || origin === from || index.stops[origin]?.parentId !== parent || pathways.has(ordinal)) continue;
    if (seconds < 0) excluded.add(origin);
    else if (Number.isFinite(seconds)) minimums.set(origin, Math.max(seconds, minimums.get(origin) ?? 0));
  }
  return [...minimums].filter(([origin]) => !excluded.has(origin))
    .map(([origin, seconds]) => ({ stationId: index.stops[origin]!.id, seconds }));
}

export async function loadDocumentedAlternateTransfers(from: string, to: string, signal: AbortSignal) {
  const base = new URL(toServerApiUrl("/"), window.location.href).href;
  const manifest = await readAsset<GtfsManifest>(base, "current.json");
  signal.throwIfAborted();
  if (!manifest?.routing) return [];
  const index = await readAsset<GtfsRoutingIndex>(base, manifest.routing.path + "/index.json");
  signal.throwIfAborted();
  return index?.schemaVersion === 1 ? documentedAlternateTransfers(index, from, to) : [];
}
