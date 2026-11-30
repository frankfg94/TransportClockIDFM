import { computed } from "vue";
import type { CompiledPlaceRecord } from "../../../services/places/compiledPlaces";
import { aggregateComparisonPlaces, aggregateComparisonPlacesAsync } from "./aggregate";
import type { ComparisonNeighborhood } from "./types";

export function useCityEconomicActivity<T extends CompiledPlaceRecord = CompiledPlaceRecord>(
  neighborhoods: () => readonly Pick<ComparisonNeighborhood, "codeIris" | "geometry">[] = () => [],
  places: () => readonly T[] = () => [],
) {
  return {
    inventory: computed(() => aggregateComparisonPlaces(neighborhoods(), places())),
    aggregateAsync: aggregateComparisonPlacesAsync,
  };
}
