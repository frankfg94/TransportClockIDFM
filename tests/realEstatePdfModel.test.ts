import { describe, expect, it } from "vitest";
import type { DvfCityFile, DvfGridCell } from "../src/services/real-estate/compiledRealEstate";
import type { IrisNeighborhood } from "../src/features/transport-map/iris/irisApi";
import { createNearbyRealEstatePdfReport } from "../src/features/nearby-stations/realEstatePdfModel";

const iris: IrisNeighborhood = { id: "iris", codeIris: "920020101", communeCode: "92002", communeName: "Châtenay-Malabry",
  departmentCode: "92", name: "Centre-ville", type: "H", centroid: [2.28, 48.77], geometry: { type: "Polygon", coordinates: [] } };
const cell = (lon: number, codeIris: string, transactionCount = 8): DvfGridCell => ({ lon, lat: 48.77, codeIris,
  transactionCount, meanPriceM2: 5200, medianPriceM2: 5000 });
const cityFile = (cells: DvfGridCell[] = [cell(2.28, iris.codeIris), cell(2.29, iris.codeIris), cell(2.295, "920020102")]): DvfCityFile => ({
  schemaVersion: 1, datasetId: "dvf-property-market-by-commune", generatedAt: "2026-01-01", referencePeriod: "2020–2025",
  city: { code: "92002", name: "Châtenay-Malabry", departmentCode: "92" },
  summary: { medianPriceM2: 5100, meanPriceM2: 5300, transactionCount: 130, yearlyPrices: [
    { year: 2020, meanPriceM2: 5000, medianPriceM2: 4900, transactionCount: 25 },
    { year: 2022, meanPriceM2: 5200, medianPriceM2: 5100, transactionCount: 34 },
    { year: 2025, meanPriceM2: 5500, medianPriceM2: 5400, transactionCount: 29 },
  ] },
  neighborhoods: [{ codeIris: iris.codeIris, name: iris.name, hasEnoughSales: true, meanPriceM2: 5600, medianPriceM2: 5400,
    transactionCount: 40, yearlyPrices: [{ year: 2021, meanPriceM2: 5400, medianPriceM2: 5300, transactionCount: 11 }] }],
  cells,
});

describe("createNearbyRealEstatePdfReport", () => {
  it("keeps local comparison only when both published scopes meet the minimum sample size", () => {
    const ready = createNearbyRealEstatePdfReport({ status: "ready", origin: { lon: 2.28, lat: 48.77 }, cityFile: cityFile(),
      neighborhood: iris, coverage: "neighborhood", localRadiusMeters: 500, localMedianPriceM2: 5200, localTransactionCount: 9,
      remainderMedianPriceM2: 5600, remainderTransactionCount: 12 });
    expect(ready.localComparison).toEqual({ nearbyMedianPriceM2: 5200, nearbyTransactionCount: 9,
      remainderMedianPriceM2: 5600, remainderTransactionCount: 12 });
    expect(ready.typeAvailability).toBe("unavailable");
    expect(ready.medianPriceM2).toBe(5400);
    expect(ready.cells.map(({ scope }) => scope)).toEqual(["nearby", "neighborhood-rest", "other-commune"]);

    expect(createNearbyRealEstatePdfReport({ status: "ready", cityFile: cityFile(), neighborhood: iris, localRadiusMeters: 500,
      localMedianPriceM2: 5200, localTransactionCount: 4, remainderMedianPriceM2: 5600, remainderTransactionCount: 12 }).localComparison)
      .toBeUndefined();
  });

  it("falls back to commune history without filling missing years", () => {
    const report = createNearbyRealEstatePdfReport({ status: "ready", cityFile: cityFile(), localRadiusMeters: 500,
      neighborhood: { ...iris, codeIris: "920020199" } });
    expect(report.annualHistory.scope).toBe("city");
    expect(report.annualHistory.values.map(entry => entry.year)).toEqual([2020, 2022, 2025]);
  });

  it("keeps explicit missing data and source states", () => {
    for (const status of ["loading", "ready", "missing", "stale", "error"] as const) {
      const report = createNearbyRealEstatePdfReport({ status, localRadiusMeters: 500 });
      expect(report.status).toBe(status);
      expect(report.cells).toEqual([]);
      expect(report.annualHistory.scope).toBe("unavailable");
      expect(report.medianPriceM2).toBeUndefined();
    }
  });
});
