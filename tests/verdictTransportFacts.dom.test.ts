import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import Fact from "../src/features/nearby-stations/NearbyNeighborhoodScoreFact.vue";
import LineIconBadge from "../src/components/LineIconBadge.vue";
import { buildTransportFactsContext } from "../src/features/nearby-stations/neighborhood/verdict-transport-facts/context";
import { buildTransportDiversityFacts } from "../src/features/nearby-stations/neighborhood/verdict-transport-facts/transportDiversity";
import { buildLastServiceFacts } from "../src/features/nearby-stations/neighborhood/verdict-transport-facts/lastServices";
import type { GlobalMapLine } from "../src/features/transport-map/contracts/manifest";
import type { NeighborhoodFact, NeighborhoodScoreInput } from "../src/features/nearby-stations/neighborhood";
import { fetchNeighborhoodGtfsLastDeparture } from "../src/services/travelRoutes/browserNeighborhoodTimetable";
import { fetchGtfsLineTimetable } from "../src/services/lineFrequencyTimetable";

vi.mock("../src/services/travelRoutes/browserNeighborhoodTimetable", () => ({ fetchNeighborhoodGtfsLastDeparture: vi.fn() }));
vi.mock("../src/services/lineFrequencyTimetable", () => ({ fetchGtfsLineTimetable: vi.fn() }));
vi.mock("../src/services/travelRoutes/neighborhoodAlternateTransfers", () => ({
  loadDocumentedAlternateTransfers: vi.fn(async () => [{ stationId: "alternate-tram", seconds: 300 }]),
}));

function line(id: string, mode: GlobalMapLine["mode"]): GlobalMapLine {
  return { id, code: id, label: id, mode, index: 1, color: "#5146ff", textColor: "#fff", aliases: [], stationIds: [], geometryIds: [] };
}
function input(lines: GlobalMapLine[]): NeighborhoodScoreInput {
  return { places: [], placesLoaded: false, stationsLoaded: true, stations: [{
    id: "station", lines, memberStations: [], distanceMeters: 100, insideRadius: true,
    station: { id: "station", name: "Reference", lineIds: lines.map(line => line.id), memberStationIds: [], lon: 2.3, lat: 48.8 } as never,
  }] };
}
function render(fact: NeighborhoodFact) {
  return mount(defineComponent({ components: { Fact }, setup() { return { fact, open: ref(false) }; },
    template: '<Fact :fact="fact" :open="open" @toggle="open = !open" />',
  }));
}
describe("Verdict transport fact details", () => {
  it("opens the shared timetable for the line and station of a peak frequency fact", async () => {
    const lineId = "line:IDFM:C01743";
    const loader = vi.mocked(fetchGtfsLineTimetable);
    loader.mockResolvedValue({
      lineId, serviceDate: "20261130", source: "gtfs", status: "ready",
      stops: [{ id: "quay", topologyId: "croix", name: "La Croix de Berny" }], trips: [],
    });
    const wrapper = render({
      id: "frequency-low:" + lineId, kind: "frequencyLow", category: "transport", polarity: "negative",
      family: "frequency:" + lineId, priority: 6, label: "Fréquence théorique en pointe", labelValues: { transport: "RER B" },
      frequencyTimetable: { profile: { lineId, source: "gtfs", serviceDate: "20261130", status: "ready", topologyAvailable: true,
        selectedStationId: "croix", branched: false, average: { peakMinutes: 12 }, directions: [], sections: [],
        stationCount: 1, sampledStationCount: 1 } },
      evidence: { proof: "direct", observedAt: 1 },
    });
    expect(loader).not.toHaveBeenCalled();
    await wrapper.get("button").trigger("click");
    const action = wrapper.get('button[aria-haspopup="dialog"]');
    expect(action.text()).toBe("Voir toutes les fréquences");
    await action.trigger("click");
    await vi.waitFor(() => {
      expect(document.body.querySelector(".line-frequency-timetable-modal")?.textContent ?? "").toContain("RER B");
      expect(loader).toHaveBeenCalledWith(lineId, expect.objectContaining({ serviceDate: expect.stringMatching(/^\d{8}$/) }));
    }, { timeout: 5_000 });
    (document.body.querySelector(".line-frequency-timetable-modal .icon-button") as HTMLButtonElement).click();
    await flushPromises();
    expect(document.body.querySelector(".line-frequency-timetable-modal")).toBeNull();
    wrapper.unmount();
    loader.mockReset();
  }, 15_000);
  it("works backwards from Châtelet using the platform walk and ignoring timetable waits", async () => {
    const fact: NeighborhoodFact = {
      id: "chatelet", kind: "chateletUnder45", category: "transport", polarity: "positive",
      family: "chatelet", priority: 12, label: "Châtelet en 39 min", evidence: { proof: "direct", observedAt: 1 },
      travel: { journey: { durationSeconds: 2340, sections: [
        { type: "public_transport", durationSeconds: 480, lineId: "IDFM:C02528", lineCode: "T10", lineMode: "TRAM",
          fromName: "Les Peintres", fromStopPointId: "peintres", toName: "La Croix de Berny", toStopPointId: "tram" },
        { type: "walking", durationSeconds: 306 },
        { type: "waiting", durationSeconds: 309 },
        { type: "public_transport", durationSeconds: 1114, lineId: "IDFM:C01743", lineCode: "B", lineMode: "RER",
          fromName: "La Croix de Berny", fromStopPointId: "rer", toName: "Châtelet - Les Halles", toStopPointId: "chatelet" },
      ] } },
    };
    const loader = vi.mocked(fetchNeighborhoodGtfsLastDeparture);
    loader.mockReset();
    loader.mockResolvedValueOnce({ seconds: 87000 }).mockResolvedValueOnce({ seconds: 85500 }).mockResolvedValueOnce({ seconds: 86320 });
    const wrapper = render(fact);
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(loader).toHaveBeenNthCalledWith(1, "IDFM:C01743", "rer", "chatelet", expect.anything());
    expect(loader).toHaveBeenNthCalledWith(2, "IDFM:C02528", "peintres", "tram", expect.objectContaining({ arriveBy: 86694 }));
    expect(loader).toHaveBeenNthCalledWith(3, "IDFM:C02528", "peintres", "alternate-tram", expect.objectContaining({ arriveBy: 86700 }));
    const rows = wrapper.findAll('[data-testid="fact-last-departure"] .nearby-fact-departure__row');
    expect(rows.map(row => row.text())).toEqual([expect.stringContaining("23:58:40"), expect.stringContaining("00:10 (lendemain)")]);
    wrapper.unmount();
    loader.mockReset();
  });
  it("looks up the last train at the connection platform before applying the walking time to the feeder", async () => {
    const tram = { ...line("IDFM:C01794", "TRAM"), label: "T6", code: "T6" };
    const station = { id: "beclere", name: "Hôpital Béclère", lon: 2.25, lat: 48.78 };
    const fact: NeighborhoodFact = {
      id: "t6", kind: "transportLineNearby", category: "transport", polarity: "positive", family: "tram",
      priority: 12, label: "T6 à Hôpital Béclère", evidence: { proof: "direct", observedAt: 1 },
      transportMapAccess: { station, lines: [tram], minutes: 16 },
      travel: { journey: { durationSeconds: 960, sections: [
        { type: "public_transport", durationSeconds: 660, lineId: "IDFM:C02528", lineCode: "T10", lineMode: "TRAM",
          fromName: "Les Peintres", fromStopAreaId: "peintres", toName: station.name, toStopAreaId: "beclere" },
        { type: "walking", durationSeconds: 144, finalLineAccess: { status: "documented" }, toStopPointId: "platform-t6" },
      ] } },
    };
    const loader = vi.mocked(fetchNeighborhoodGtfsLastDeparture);
    loader.mockReset();
    loader.mockResolvedValueOnce({ seconds: 86500, destinationName: "Châtillon" }).mockResolvedValueOnce({ seconds: 85500 });
    const wrapper = render(fact);
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(loader).toHaveBeenNthCalledWith(1, tram.id, "platform-t6", undefined, expect.anything());
    expect(loader).toHaveBeenNthCalledWith(2, "IDFM:C02528", "peintres", "beclere", expect.objectContaining({ arriveBy: 86356 }));
    const panel = wrapper.get('[data-testid="fact-last-departure"]');
    expect(panel.text()).toContain("23:45");
    expect(panel.text()).toContain("00:01:40 (lendemain)");
    expect(panel.text()).toContain("Vers Châtillon");
    wrapper.unmount();
    loader.mockReset();
  });
  it("shows only the last boarding station and the destination of the fact's active rail leg", async () => {
    const fact: NeighborhoodFact = { id: "massy", kind: "transportHub", category: "transport", polarity: "positive",
      family: "gpe", priority: 12, label: "Future gare Massy - Palaiseau", evidence: { proof: "direct", observedAt: 1 },
      travel: { journey: { durationSeconds: 1380, sections: [
        { type: "public_transport", durationSeconds: 400, lineId: "IDFM:C02528", lineCode: "T10", lineMode: "TRAM",
          fromName: "Les Peintres", fromStopAreaId: "peintres", toName: "La Croix de Berny", toStopAreaId: "croix" },
        { type: "public_transport", durationSeconds: 600, lineId: "IDFM:C01743", lineCode: "B", lineMode: "RER",
          fromName: "La Croix de Berny", fromStopAreaId: "croix", toName: "Massy - Palaiseau", toStopAreaId: "massy" },
        { type: "walking", durationSeconds: 100 },
      ] } } };
    const loader = vi.mocked(fetchNeighborhoodGtfsLastDeparture);
    loader.mockResolvedValue({ seconds: 89105, stopName: "La Croix de Berny", destinationName: "Massy - Palaiseau" });
    const wrapper = render(fact);
    expect(loader).not.toHaveBeenCalled();
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(loader).toHaveBeenCalledExactlyOnceWith("IDFM:C01743", "croix", "massy", expect.objectContaining({
      serviceDate: expect.stringMatching(/^\d{8}$/), signal: expect.any(AbortSignal),
    }));
    const panel = wrapper.get('[data-testid="fact-last-departure"]');
    expect(panel.text()).toContain("RER B · La Croix de Berny");
    expect(panel.text()).toContain("Vers Massy - Palaiseau");
    expect(panel.text()).toContain("00:45:05 (lendemain)");
    expect(panel.text()).not.toContain("Les Peintres");
    wrapper.unmount();
  });
  it("shows the station, duration and feeder of a closer access with the tooltip closed", () => {
    const fact: NeighborhoodFact = { id: "metro8", kind: "transportLineNearby", category: "transport", polarity: "neutral",
      family: "transport-proximity:8", priority: 1, labelKey: "nearbyStations.neighborhoodScore.facts.transportStationNearby.label",
      labelValues: { line: "Métro 8", station: "La Tour-Maubourg", minutes: 35, via: " via Tramway T6 → Métro 13" },
      nearerStationAccesses: [{ line: "Métro 8", station: "Commerce", minutes: 38, via: " via Tramway T6 → Métro 13 → Métro 6" }],
      evidence: { proof: "direct", observedAt: 1 } };
    const wrapper = render(fact);
    expect(wrapper.get("button").attributes("aria-expanded")).toBe("false");
    expect(wrapper.get('ul[aria-label="Autres stations plus proches de l’adresse"] li').text())
      .toBe("Métro 8 à Commerce joignable en 38 min via Tramway T6 → Métro 13 → Métro 6");
  });
  it("reuses the existing commercial line-name resolver for opaque IDFM codes", () => {
    const opaque = line("IDFM:C01743", "RER");
    const fact = buildLastServiceFacts({ ...input([opaque]), lastServiceByLine: new Map([[opaque.id, { seconds: 87000 }]]) }).neutralFacts[0]!;
    const wrapper = render(fact);
    expect(wrapper.get('[data-testid="last-service-line"]').text()).toContain("RER B");
    expect(wrapper.getComponent(LineIconBadge).props("line")).toMatchObject({ label: "B", family: "RER" });
    wrapper.unmount();
  });
  it("opens and closes the exact counted structural lines with real line icons and mode groups", async () => {
    const lines = [line("4", "METRO"), line("B", "RER"), line("N", "TRANSILIEN"), line("T6", "TRAM"), line("C1", "CABLE")];
    const fact = buildTransportDiversityFacts(buildTransportFactsContext(input(lines))).positiveFacts[0]!;
    const wrapper = render(fact);
    const trigger = wrapper.get("button");
    expect(trigger.text()).toContain("5 lignes structurantes");
    await trigger.trigger("click");
    expect(trigger.attributes("aria-expanded")).toBe("true");
    expect(wrapper.findAll('[data-testid="structural-line"]')).toHaveLength(5);
    expect(wrapper.findAllComponents(LineIconBadge)).toHaveLength(5);
    expect(wrapper.get('[data-structural-mode="TRAIN"]').text()).toContain("Transilien");
    expect(wrapper.findAll("[data-structural-mode]").map(group => group.attributes("data-structural-mode"))).toEqual(["METRO", "RER", "TRAIN", "TRAM", "CABLE"]);
    await trigger.trigger("click");
    expect(trigger.attributes("aria-expanded")).toBe("false");
    wrapper.unmount();
  });
  it.each([2, 1, 0])("shows %i available service endings, unknown rows and next-day times", async available => {
    const lines = [line("4", "METRO"), line("T6", "TRAM")];
    const observations = new Map(lines.map((line, index) => [line.id, index < available ? { seconds: 90000, stopName: "Reference" } : undefined]));
    const fact = buildLastServiceFacts({ ...input(lines), lastServiceByLine: observations }).neutralFacts[0]!;
    const wrapper = render(fact);
    await wrapper.get("button").trigger("click");
    expect(wrapper.get("button").text()).toContain(`${available}/2`);
    expect(wrapper.findAll('[data-testid="last-service-line"]')).toHaveLength(2);
    expect(wrapper.findAllComponents(LineIconBadge)).toHaveLength(2);
    expect(wrapper.text().match(/01:00 \(lendemain\)/gu) ?? []).toHaveLength(available);
    expect(wrapper.text().match(/Horaire indisponible/gu) ?? []).toHaveLength(2 - available);
    wrapper.unmount();
  });
});
