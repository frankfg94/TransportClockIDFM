import { describe, expect, it } from "vitest";
import type { NeighborhoodScoreResult } from "../src/features/nearby-stations/neighborhood/contracts";
import { buildVerdictPdfReport, verdictPdfAccessPageSize, withVerdictPdfContents } from "../src/features/nearby-stations/verdictPdfReport";

const result = {
  categories: ["health", "nature-leisure", "transport"].map(id => ({
    id,
    labelKey: `nearbyStations.neighborhoodScore.categories.${id}`,
    available: true,
    positiveFacts: [],
    negativeFacts: [],
    neutralFacts: [],
  })),
  displayScore: 7,
  band: "good",
  availableCategoryCount: 3,
  totalCategoryCount: 3,
  generatedAt: "2026-11-23T12:00:00Z",
  positiveFacts: [],
  negativeFacts: [],
  neutralFacts: [],
  sources: [],
  warnings: [],
} as unknown as NeighborhoodScoreResult;

function pages(options?: Parameters<typeof buildVerdictPdfReport>[0]["options"], score = result) {
  return withVerdictPdfContents(buildVerdictPdfReport({ locale: "fr", result: score, annexes: [], options })).pages;
}

describe("Verdict PDF section options", () => {
  it("keeps every education establishment on paginated detail sheets", () => {
    const establishments = Array.from({ length: 42 }, (_, index) => `École ${index + 1} (≈ ${index + 1} min)`);
    const scoreWithEducation = {
      ...result,
      categories: [{
        id: "education",
        labelKey: "nearbyStations.neighborhoodScore.categories.education",
        available: true,
        displayScore: 10,
        positiveFacts: [{
          id: "education-elementary",
          family: "education:elementary",
          polarity: "positive",
          label: `Liste : ${establishments.join(" · ")}`,
          labelValues: { establishments: establishments.join(" · "), count: establishments.length },
          evidence: { proof: "derived" },
        }],
        negativeFacts: [],
        neutralFacts: [],
      }],
    } as unknown as NeighborhoodScoreResult;

    const reportPages = pages(undefined, scoreWithEducation);
    const details = reportPages.filter(page => page.kind === "education-list");
    const summary = reportPages.find(page => page.id === "education");
    const detailItems = details.flatMap(page => page.kind === "education-list"
      ? page.groups.flatMap(group => group.items) : []);
    const contents = reportPages.filter(page => page.kind === "contents")
      .flatMap(page => page.kind === "contents" ? page.entries : []);

    expect(details).toHaveLength(3);
    expect(detailItems).toEqual(establishments);
    expect(summary?.kind === "category" ? summary.groups[0]?.items : []).toEqual(["Établissements recensés : 42"]);
    expect(contents.filter(entry => details.some(page => page.title === entry.title))).toHaveLength(3);
  });

  it("reports unavailable categories before inserting education sheets", () => {
    const available = result.categories[0]!;
    const report = pages(undefined, { ...result, categories: [{ ...available,
      id: "education", labelKey: "nearbyStations.neighborhoodScore.categories.education",
      positiveFacts: [{ family: "education:elementary", labelValues: { establishments: "École du centre", count: 1 } } as never],
    }, { ...available, id: "security", labelKey: "nearbyStations.neighborhoodScore.categories.security", available: false }] });
    const sources = report.find(page => page.kind === "sources");
    expect(sources?.kind === "sources" ? sources.groups[0]?.items.join(" ") : "").toContain("suffisantes — Sécurité");
    expect(sources?.kind === "sources" ? sources.groups[0]?.items.join(" ") : "").not.toContain("Établissements scolaires");
  });

  it("keeps a separator inside a structured school name", () => {
    const name = "École · annexe";
    const report = pages(undefined, { ...result, categories: [{ ...result.categories[0]!,
      id: "education", labelKey: "nearbyStations.neighborhoodScore.categories.education",
      positiveFacts: [{ family: "education:elementary", polarity: "positive", educationPlaces: [{ place: { name }, minutes: 3, routed: true }] } as never],
    }] });
    const detail = report.find(page => page.kind === "education-list");
    expect(detail?.kind === "education-list" ? detail.groups[0]?.items : []).toEqual(["École · annexe (3 min à pied)"]);
  });

  it("splits full employment journeys across short pages", () => {
    expect(verdictPdfAccessPageSize("employment")).toBe(2);
    expect(verdictPdfAccessPageSize("health")).toBe(8);
    expect(verdictPdfAccessPageSize("green")).toBe(8);

    const scoreWithFiveHubs = { ...result, neutralFacts: Array.from({ length: 5 }, (_, index) => ({
      kind: "employmentHubContext", family: `employment-hub:${index}`, label: `Hub ${index}`,
      labelValues: { destination: `Hub ${index}` }, evidence: { proof: "derived" },
    })) } as unknown as NeighborhoodScoreResult;
    const reportPages = pages(undefined, scoreWithFiveHubs);
    const detailPages = reportPages.filter(page => page.kind === "access-list" && page.accessFor === "employment");
    expect(detailPages.map(page => page.id)).toEqual([
      "employment-access-details-1", "employment-access-details-2", "employment-access-details-3",
    ]);
    expect(detailPages.every(page => page.kind === "access-list" && page.accessPageCount === 3)).toBe(true);
    const contents = reportPages.filter(page => page.kind === "contents").flatMap(page => page.kind === "contents" ? page.entries : []);
    expect(detailPages.map(page => page.title)).toEqual([
      "Détail des trajets vers les pôles d’emploi · page 1/3",
      "Détail des trajets vers les pôles d’emploi · page 2/3",
      "Détail des trajets vers les pôles d’emploi · page 3/3",
    ]);
    expect(contents.filter(entry => detailPages.some(page => page.title === entry.title))).toHaveLength(3);
  });

  it("places maps before their details and adds all active pages to the contents", () => {
    const reportPages = pages();
    const ids = reportPages.map(page => page.id);
    expect(ids.indexOf("greenery-canopy-map")).toBeLessThan(ids.indexOf("greenery-map"));
    expect(ids.indexOf("employment-hubs-map")).toBeLessThan(ids.indexOf("employment-access-details-1"));
    expect(ids.indexOf("health-access-map")).toBeLessThan(ids.indexOf("health-access-details-1"));
    expect(ids.indexOf("real-estate-map")).toBeLessThan(ids.indexOf("real-estate-charts"));
    const contents = reportPages.filter(page => page.kind === "contents").flatMap(page => page.kind === "contents" ? page.entries : []);
    expect(contents.map(entry => entry.title)).toEqual(reportPages.filter(page => page.kind !== "contents").map(page => page.title));
  });

  it("removes disabled dependent pages and their contents entries", () => {
    const reportPages = pages({ sections: {
      greeneryMap: false,
      greenAccessDetails: false,
      employmentHubs: false,
      healthAccess: false,
      realEstate: false,
    } });
    const ids = reportPages.map(page => page.id);
    expect(ids).not.toContain("greenery-canopy-map");
    expect(ids).not.toContain("greenery-map");
    expect(ids).not.toContain("green-access-details-1");
    expect(ids).not.toContain("employment-hubs-map");
    expect(ids).not.toContain("employment-access-details-1");
    expect(ids).not.toContain("health-access-map");
    expect(ids).not.toContain("health-access-details-1");
    expect(ids).not.toContain("real-estate-map");
    expect(ids).not.toContain("real-estate-charts");
    const contents = reportPages.filter(page => page.kind === "contents").flatMap(page => page.kind === "contents" ? page.entries : []);
    expect(contents.map(entry => entry.title)).toEqual(reportPages.filter(page => page.kind !== "contents").map(page => page.title));
  });

  it("removes the health category with its map when categories are disabled", () => {
    const ids = pages({ sections: { categories: false } }).map(page => page.id);
    expect(ids).not.toContain("health");
    expect(ids).not.toContain("health-access-map");
    expect(ids).not.toContain("health-access-details-1");
  });
});
