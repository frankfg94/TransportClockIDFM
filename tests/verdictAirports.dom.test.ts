import { flushPromises, mount } from "@vue/test-utils";
import { computed, defineComponent, h, ref } from "vue";
import { describe, expect, it } from "vitest";
import NearbyNeighborhoodScoreCard from "../src/features/nearby-stations/NearbyNeighborhoodScoreCard.vue";
import { buildNeighborhoodScore } from "../src/features/nearby-stations/neighborhood";
import { withAirportAccessFacts } from "../src/features/nearby-stations/neighborhood/criteria/transport/airports";
import { useVerdictAirports } from "../src/features/nearby-stations/useVerdictAirports";

describe("Airport access facts in the Verdict", () => {
  it("replaces the panel with normal facts and shows each itinerary in its tooltip", async () => {
    const baseResult = buildNeighborhoodScore({ places: [], placesLoaded: false, stations: [], stationsLoaded: true });
    const wrapper = mount(defineComponent({
      setup() {
        const airports = useVerdictAirports({
          origin: ref({ lat: 48.76, lon: 2.26 }), datetime: ref("20261126T090000"),
          gtfsVersion: ref("fixture"), calendarReady: ref(true), historical: ref(false),
          provider: { async findJourneys({ destination }) {
            if (destination.id?.startsWith("ory-")) return [{ durationSeconds: 20 * 60, source: "gtfs", sections: [
              { type: "public_transport", durationSeconds: 20 * 60, lineCode: "14", lineMode: "METRO", toName: "Aéroport d’Orly" },
            ] }];
            if (destination.id?.startsWith("cdg-")) return [{ durationSeconds: 25 * 60, transferCount: 1, source: "gtfs", sections: [
              { type: "public_transport", durationSeconds: 10 * 60, lineCode: "14", lineMode: "METRO", toName: "Châtelet" },
              { type: "transfer", durationSeconds: 60 },
              { type: "public_transport", durationSeconds: 14 * 60, lineCode: "B", lineMode: "RER", toName: "Terminal 3" },
            ] }];
            if (destination.id?.startsWith("bva-")) throw new Error("Isolated route failure");
            return [{ durationSeconds: 40 * 60, source: "gtfs", sections: [
              { type: "public_transport", durationSeconds: 40 * 60, lineCode: "A01", lineMode: "BUS", toName: "Aéroport de Beauvais" },
            ] }];
          } },
        });
        const result = computed(() => withAirportAccessFacts(baseResult, airports.facts.value));
        return () => h(NearbyNeighborhoodScoreCard, {
          result: result.value, directoryUrl: "/nearby-stations",
          informationalCriteria: [airports.criterion.value],
        });
      },
    }), { global: { stubs: { NuxtLink: true, Teleport: true } } });

    await flushPromises();
    expect(wrapper.find('[data-testid="verdict-airports"]').exists()).toBe(false);
    const facts = wrapper.findAll(".nearby-neighborhood-score-fact");
    const airportFact = facts.find(fact => fact.text().includes("2 aéroports accessibles en 25 min maximum"));
    expect(airportFact).toBeDefined();
    expect(airportFact?.get(".nearby-neighborhood-score-fact__marker").text()).toBe("+++");
    await airportFact!.get(".nearby-neighborhood-score-fact__trigger").trigger("click");
    await flushPromises();
    expect(airportFact!.text()).toContain("Descente : Aéroport d’Orly");
    expect(airportFact!.text()).toContain("Descente : Terminal 3");
    expect(airportFact!.text()).toContain("Accès voyageurs :");
    const itineraries = airportFact!.findAll(".mini-travel-display");
    expect(itineraries).toHaveLength(2);
    expect(itineraries.map(itinerary => itinerary.attributes("aria-label")).join(" ")).toContain("14");
    expect(itineraries.map(itinerary => itinerary.attributes("aria-label")).join(" ")).toContain("B");
    expect(airportFact!.findAll(".line-icon-badge")).toHaveLength(3);
    expect(baseResult.categories.map(category => category.id)).not.toContain("airport-access");

    await wrapper.get('button[aria-label="Afficher l’état de chargement des critères"]').trigger("click");
    const diagnostic = wrapper.get('[data-criterion="airport-access"]');
    expect(diagnostic.text()).toContain("Catalogue et accès voyageurs");
    expect(diagnostic.text()).toContain("Itinéraires vers les aéroports");
    expect(diagnostic.get(".nearby-neighborhood-score-card__diagnostic-status").attributes("data-status")).toBe("degraded");
    expect(diagnostic.findAll('[data-status="error"]')).toHaveLength(1);
    wrapper.unmount();
  });
});
