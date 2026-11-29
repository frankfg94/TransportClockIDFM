import type { DvfCityFile, DvfGridCell, DvfNeighborhoodMetric, DvfYearlyPrice } from "../../services/real-estate/compiledRealEstate";
import { DVF_GRID_CELL_SIZE_METERS, DVF_MIN_PUBLIC_SAMPLE_SIZE } from "../../services/real-estate/compiledRealEstate";
import type { IrisPolygonGeometry, IrisNeighborhood } from "../transport-map/iris/irisApi";
import type { DvfMarketScope } from "../../services/real-estate/compiledRealEstate";
import type { GreenPoint } from "../../../shared/natureInCity";

export type NearbyRealEstatePdfStatus = "loading" | "ready" | "missing" | "stale" | "error";
export type NearbyRealEstateCoverage = "neighborhood" | "city" | "undivided-city";

export interface NearbyRealEstatePdfReport {
  status: NearbyRealEstatePdfStatus;
  origin?: GreenPoint;
  cityName?: string;
  communeCode?: string;
  neighborhoodName?: string;
  neighborhoodCode?: string;
  selectedArea?: IrisPolygonGeometry;
  coverage?: NearbyRealEstateCoverage;
  marketScope?: DvfMarketScope;
  referencePeriod?: string;
  source?: { pageUrl: string; producer: string; license: string; attribution: string; privacy: string; sourceUpdatedAt?: string };
  medianPriceM2?: number;
  meanPriceM2?: number;
  transactionCount?: number;
  localRadiusMeters: number;
  localComparison?: { nearbyMedianPriceM2: number; nearbyTransactionCount: number; remainderMedianPriceM2: number; remainderTransactionCount: number };
  annualHistory: { scope: "neighborhood" | "city" | "unavailable"; values: readonly DvfYearlyPrice[] };
  rentPerSquareMeter?: number;
  rentalReferencePeriod?: string;
  marketNotes?: readonly string[];
  grossRentalYield?: number;
  /** Current compiled aggregates are undivided by property type at this scope. */
  typeAvailability: "unavailable";
  cells: readonly (DvfGridCell & { scope: "nearby" | "neighborhood-rest" | "other-commune" })[];
  cellSizeMeters: number;
}

export interface CreateNearbyRealEstatePdfReportInput {
  status: NearbyRealEstatePdfStatus;
  origin?: GreenPoint;
  cityFile?: DvfCityFile;
  neighborhood?: IrisNeighborhood;
  neighborhoodMetric?: DvfNeighborhoodMetric;
  cityName?: string;
  communeCode?: string;
  coverage?: NearbyRealEstateCoverage;
  marketScope?: DvfMarketScope;
  source?: NearbyRealEstatePdfReport["source"];
  localRadiusMeters: number;
  localMedianPriceM2?: number;
  localTransactionCount?: number;
  remainderMedianPriceM2?: number;
  remainderTransactionCount?: number;
  rentPerSquareMeter?: number;
  rentalReferencePeriod?: string;
  marketNotes?: readonly string[];
  grossRentalYield?: number;
}

export function createNearbyRealEstatePdfReport(input: CreateNearbyRealEstatePdfReportInput): NearbyRealEstatePdfReport {
  const cityFile = input.cityFile;
  const neighborhood = input.neighborhood;
  const neighborhoodMetric = input.coverage === "undivided-city"
    ? undefined
    : input.neighborhoodMetric ?? cityFile?.neighborhoods.find(entry => entry.codeIris === neighborhood?.codeIris);
  const localRadiusMeters = Math.max(0, input.localRadiusMeters);
  const localComparison = input.coverage !== "undivided-city"
    && input.localMedianPriceM2 !== undefined && input.remainderMedianPriceM2 !== undefined
    && input.localTransactionCount !== undefined && input.localTransactionCount >= DVF_MIN_PUBLIC_SAMPLE_SIZE
    && input.remainderTransactionCount !== undefined && input.remainderTransactionCount >= DVF_MIN_PUBLIC_SAMPLE_SIZE
    ? { nearbyMedianPriceM2: input.localMedianPriceM2, nearbyTransactionCount: input.localTransactionCount,
      remainderMedianPriceM2: input.remainderMedianPriceM2, remainderTransactionCount: input.remainderTransactionCount }
    : undefined;
  const neighborhoodHasEnoughSales = neighborhoodMetric?.hasEnoughSales === true;
  const annualHistory = neighborhoodHasEnoughSales && neighborhoodMetric?.yearlyPrices?.length
    ? { scope: "neighborhood" as const, values: neighborhoodMetric.yearlyPrices }
    : cityFile?.summary?.yearlyPrices?.length
      ? { scope: "city" as const, values: cityFile.summary.yearlyPrices }
      : { scope: "unavailable" as const, values: [] as const };
  const annualValues = annualHistory.values;
  const cells = cityFile ? selectDvfReportCells(cityFile.cells, neighborhood?.codeIris ?? neighborhoodMetric?.codeIris, input.origin, localRadiusMeters) : [];
  return {
    status: input.status,
    origin: input.origin,
    cityName: input.cityName ?? cityFile?.city.name,
    communeCode: input.communeCode ?? cityFile?.city.code,
    neighborhoodName: neighborhoodMetric?.name ?? neighborhood?.name,
    neighborhoodCode: neighborhoodMetric?.codeIris ?? neighborhood?.codeIris,
    selectedArea: neighborhood?.geometry,
    coverage: input.coverage,
    marketScope: input.marketScope,
    referencePeriod: cityFile?.referencePeriod,
    source: input.source,
    medianPriceM2: neighborhoodHasEnoughSales ? neighborhoodMetric?.medianPriceM2 : cityFile?.summary?.medianPriceM2,
    meanPriceM2: neighborhoodHasEnoughSales ? neighborhoodMetric?.meanPriceM2 : cityFile?.summary?.meanPriceM2,
    transactionCount: neighborhoodHasEnoughSales ? neighborhoodMetric?.transactionCount : cityFile?.summary?.transactionCount,
    localRadiusMeters,
    localComparison,
    annualHistory: { scope: annualHistory.scope, values: annualValues },
    rentPerSquareMeter: input.rentPerSquareMeter,
    rentalReferencePeriod: input.rentalReferencePeriod,
    marketNotes: input.marketNotes,
    grossRentalYield: input.grossRentalYield,
    typeAvailability: "unavailable",
    cells,
    cellSizeMeters: DVF_GRID_CELL_SIZE_METERS,
  };
}

function selectDvfReportCells(
  cells: readonly DvfGridCell[],
  neighborhoodCode: string | undefined,
  origin: GreenPoint | undefined,
  radiusMeters: number,
): NearbyRealEstatePdfReport["cells"] {
  if (!neighborhoodCode) return origin ? cells.flatMap(cell => {
    const distance = distanceMeters(cell, origin);
    return distance <= Math.max(radiusMeters + 700, 1_500)
      ? [{ ...cell, scope: distance <= radiusMeters ? "nearby" as const : "other-commune" as const }]
      : [];
  }) : [];
  const selectedCell = cells.find(cell => cell.codeIris === neighborhoodCode);
  return cells.flatMap(cell => {
    const inNeighborhood = cell.codeIris === neighborhoodCode;
    const distance = distanceMeters(cell, origin ?? (selectedCell ? { lon: selectedCell.lon, lat: selectedCell.lat } : cell));
    const nearby = distance <= Math.max(radiusMeters + 700, 1_000);
    if (!inNeighborhood && !nearby) return [];
    const scope = inNeighborhood
      ? distance <= radiusMeters ? "nearby" as const : "neighborhood-rest" as const
      : "other-commune" as const;
    return [{ ...cell, scope }];
  });
}

function distanceMeters(left: { lon: number; lat: number }, right: { lon: number; lat: number }): number {
  const radians = Math.PI / 180;
  const latitudeDelta = (right.lat - left.lat) * radians;
  const longitudeDelta = (right.lon - left.lon) * radians;
  const a = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(left.lat * radians) * Math.cos(right.lat * radians) * Math.sin(longitudeDelta / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}
