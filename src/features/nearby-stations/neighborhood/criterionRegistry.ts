import type { NeighborhoodCategoryId, NeighborhoodFact } from "./contracts";
import type { TranslationKey } from "../../../i18n";

export type NeighborhoodDatasetStatus = "ready" | "loading" | "missing" | "stale" | "error";
export type NeighborhoodCriterionStatus = "idle" | "loading" | "ready" | "degraded" | "unavailable" | "error";

export interface NeighborhoodDatasetRequirement {
  id: string;
  required: boolean;
  maxAgeMs?: number;
}

export interface NeighborhoodCriterionDefinition {
  id: NeighborhoodCategoryId;
  datasets: readonly NeighborhoodDatasetRequirement[];
}

export interface NeighborhoodCriterionState {
  id: NeighborhoodCategoryId;
  status: NeighborhoodCriterionStatus;
  score?: number;
  confidence: number;
  reasons: readonly NeighborhoodFact[];
  datasets: readonly (NeighborhoodDatasetRequirement & { status: NeighborhoodDatasetStatus; durationMs?: number; source?: string; error?: string;
    satisfactionCoverage?: Pick<import("./verdict-transport-facts/passengerSatisfaction").PassengerSatisfaction, "coverage" | "total" | "covered"> })[];
}

export interface NeighborhoodInformationalCriterion extends Pick<NeighborhoodCriterionState, "status" | "datasets"> {
  id: string;
  labelKey: TranslationKey;
  durationMs?: number;
}

/**
 * Declarative data contract for the progressive verdict. Loaders remain in
 * their existing composables; this registry makes their freshness and
 * optionality inspectable without coupling the score builder to transport or
 * OSM implementation details.
 */
export const NEIGHBORHOOD_CRITERION_REGISTRY: readonly NeighborhoodCriterionDefinition[] = [
  {
    id: "transport",
    datasets: [
      { id: "transport-bootstrap", required: true },
      { id: "navitia-journeys", required: false, maxAgeMs: 5 * 60_000 },
      { id: "heavy-access", required: false },
      { id: "gtfs-frequency", required: false, maxAgeMs: 24 * 60 * 60_000 },
      { id: "service-quality", required: false, maxAgeMs: 7 * 24 * 60 * 60_000 },
      { id: "passenger-satisfaction", required: false },
      { id: "neighborhood-verdict", required: false, maxAgeMs: 24 * 60 * 60_000 },
    ],
  },
  {
    id: "daily-life",
    datasets: [
      { id: "osm-places", required: true, maxAgeMs: 24 * 60 * 60_000 },
      { id: "shopping-centres", required: false, maxAgeMs: 24 * 60 * 60_000 },
      { id: "food-markets", required: false },
      { id: "supermarket-footprints", required: false, maxAgeMs: 24 * 60 * 60_000 },
    ],
  },
  {
    id: "nature-leisure",
    datasets: [
      { id: "osm-places", required: true, maxAgeMs: 24 * 60 * 60_000 },
      { id: "neighborhood-green-spaces", required: false, maxAgeMs: 24 * 60 * 60_000 },
      { id: "osm-green-space-footprints", required: false },
      { id: "cinema-access", required: false },
      { id: "neighborhood-verdict", required: false, maxAgeMs: 24 * 60 * 60_000 },
    ],
  },
  {
    id: "health",
    datasets: [
      { id: "osm-places", required: true, maxAgeMs: 24 * 60 * 60_000 },
      { id: "walking-routes", required: false, maxAgeMs: 24 * 60 * 60_000 },
    ],
  },
  {
    id: "education",
    datasets: [
      { id: "osm-places", required: true, maxAgeMs: 24 * 60 * 60_000 },
    ],
  },
  {
    id: "living-environment",
    datasets: [{ id: "neighborhood-verdict", required: true, maxAgeMs: 24 * 60 * 60_000 }],
  },
  {
    id: "security",
    datasets: [{ id: "neighborhood-verdict", required: true, maxAgeMs: 24 * 60 * 60_000 }],
  },
];
