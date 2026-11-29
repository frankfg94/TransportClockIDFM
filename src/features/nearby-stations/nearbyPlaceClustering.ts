export const NEARBY_PLACE_CLUSTER_CELL_SIZE_CSS_PX = 56;
export const NEARBY_PLACE_CLUSTER_MIN_SIZE = 5;

export type NearbyPlaceClusterSource = {
  place: { id: string };
  worldX: number;
  worldY: number;
  order: number;
};

export type NearbyPlaceMarkerGroup<T extends NearbyPlaceClusterSource> =
  | {
    kind: "place";
    key: string;
    item: T;
    centerWorldX: number;
    centerWorldY: number;
    order: number;
    /** A small, fixed-screen offset used only to separate nearly coincident places. */
    offsetX: number;
    offsetY: number;
  }
  | {
    kind: "cluster";
    key: string;
    items: T[];
    centerWorldX: number;
    centerWorldY: number;
    order: number;
  };

/**
 * Group map places in stable world-pixel cells. Their membership stays steady
 * while panning and naturally separates as the user zooms in.
 */
export function clusterNearbyPlaceMarkers<T extends NearbyPlaceClusterSource>(
  entries: readonly T[],
  worldScale: number,
  cellSizeCssPx = NEARBY_PLACE_CLUSTER_CELL_SIZE_CSS_PX,
  minimumClusterSize = NEARBY_PLACE_CLUSTER_MIN_SIZE,
): NearbyPlaceMarkerGroup<T>[] {
  if (!Number.isFinite(worldScale) || worldScale <= 0 || !Number.isFinite(cellSizeCssPx) || cellSizeCssPx <= 0) {
    return entries.map(entry => ({
      kind: "place",
      key: entry.place.id,
      item: entry,
      centerWorldX: entry.worldX,
      centerWorldY: entry.worldY,
      order: entry.order,
      offsetX: 0,
      offsetY: 0,
    }));
  }

  const cells = new Map<string, { x: number; y: number; entries: T[] }>();
  for (const entry of entries) {
    const cellX = Math.floor(entry.worldX * worldScale / cellSizeCssPx);
    const cellY = Math.floor(entry.worldY * worldScale / cellSizeCssPx);
    const key = `${cellX}:${cellY}`;
    const cell = cells.get(key) ?? { x: cellX, y: cellY, entries: [] };
    cell.entries.push(entry);
    cells.set(key, cell);
  }

  return [...cells.entries()]
    .flatMap(([key, cell]): NearbyPlaceMarkerGroup<T>[] => {
      const sorted = [...cell.entries].sort((a, b) => a.place.id.localeCompare(b.place.id));
      if (sorted.length < minimumClusterSize) {
        const screenPoints = sorted.map(entry => ({ x: entry.worldX * worldScale, y: entry.worldY * worldScale }));
        const overlaps = screenPoints.some((point, index) => screenPoints.slice(index + 1)
          .some(other => Math.hypot(point.x - other.x, point.y - other.y) < 25));
        const centerX = screenPoints.reduce((sum, point) => sum + point.x, 0) / screenPoints.length;
        const centerY = screenPoints.reduce((sum, point) => sum + point.y, 0) / screenPoints.length;
        const radius = Math.min(19, 12 + sorted.length * 1.5);
        const offsets = overlaps ? sorted.map((_, index) => {
          const angle = -Math.PI / 2 + 2 * Math.PI * index / sorted.length;
          const targetX = centerX + Math.cos(angle) * radius;
          const targetY = centerY + Math.sin(angle) * radius;
          return { x: targetX - screenPoints[index]!.x, y: targetY - screenPoints[index]!.y };
        }) : sorted.map(() => ({ x: 0, y: 0 }));
        const groups = sorted.map((item, index): NearbyPlaceMarkerGroup<T> => ({
          kind: "place",
          key: item.place.id,
          item,
          centerWorldX: item.worldX,
          centerWorldY: item.worldY,
          order: item.order,
          offsetX: offsets[index]!.x,
          offsetY: offsets[index]!.y,
        }));
        return groups;
      }
      return [{
        kind: "cluster",
        key,
        items: sorted.sort((a, b) => a.order - b.order),
        centerWorldX: (cell.x * cellSizeCssPx + cellSizeCssPx / 2) / worldScale,
        centerWorldY: (cell.y * cellSizeCssPx + cellSizeCssPx / 2) / worldScale,
        order: sorted[0]!.order,
      }];
    })
    .sort((a, b) => a.order - b.order);
}
