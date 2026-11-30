import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import EveningServicePanel from "../src/features/nearby-stations/EveningServicePanel.vue";
import { loadEveningService, type EveningServiceDay } from "../shared/gtfs/eveningService";
import type { EveningServiceObservation } from "../src/features/nearby-stations/neighborhood/verdict-transport-facts/eveningServices";

const day = (date: string, weekday: number, seconds: [number, number]): EveningServiceDay => ({
  date,
  weekday,
  status: "ready",
  departures: [
    { direction: "0", destination: "Châtillon – Montrouge", seconds: seconds[0] },
    { direction: "1", destination: "Viroflay – Rive Droite", seconds: seconds[1] },
  ],
  returns: [],
});

function observation(days: EveningServiceDay[]): EveningServiceObservation {
  return {
    key: "T6:parc-andre-malraux",
    line: { id: "T6", index: 0, code: "T6", label: "T6", mode: "TRAM", aliases: [], color: "#7b4190", textColor: "#fff", stationIds: [], geometryIds: [] },
    station: { id: "parc-andre-malraux", name: "Parc André Malraux" },
    amplitude: true,
    frequency: false,
    status: "ready",
    service: {
      days,
      amplitude: "late",
      late: { week: [], weekend: [] },
      cadence: "unknown",
      lowCadence: [],
    },
  };
}

describe("evening service summary panel", () => {
  it("shows the T10 overnight departures on Friday and Saturday", async () => {
    const stops = ["Les Peintres", "Jardin Parisien", "La Croix de Berny RER", "Malabry"]
      .map(name => ({ id: name, name }));
    const dates = ["20261204", "20261205", "20261206"];
    const service = await loadEveningService({
      dates,
      station: stops[0]!,
      loadDay: async serviceDate => ({
        status: "ready",
        stops,
        trips: [
          [1, 23 * 3600 + 53 * 60],
          [1, 5 * 3600],
          ...([dates[1], dates[2]].includes(serviceDate) ? [[1, 5890], [2, 6220], [3, 7390]] : []),
        ].map(([destination, departure], index) => ({
          id: String(index),
          serviceDate,
          calls: [stops[0]!, stops[destination!]!].map(({ id }, sequence) => ({
            stopId: id, departure: departure! + sequence * 600, arrival: null, sequence, pickupType: 0, dropOffType: 0,
          })),
        })),
      }),
    });
    const wrapper = mount(EveningServicePanel, {
      props: {
        observation: { ...observation(service.days), service },
        lineIcon: { id: "T10", label: "T10", family: "TRAM" },
        kind: "eveningLate",
        polarity: "positive",
      },
      global: { stubs: { LineIconBadge: true } },
    });
    const [weekend, sunday] = wrapper.findAll('[data-testid="evening-service-group"]');
    expect(weekend!.text()).toMatch(/Vendredi.*Samedi/);
    expect(weekend!.findAll("time").map(time => time.text())).toEqual(["01:38", "01:43", "02:03"]);
    expect(weekend!.findAll(".nearby-evening-service__time--qualifies")).toHaveLength(3);
    expect(sunday!.findAll("time").map(time => time.text())).toEqual(["23:53"]);
    wrapper.unmount();
  });
  it("shows the T6 reference as two compact groups in HH:mm with independent collapsed details", () => {
    const samples: [string, number, [number, number]][] = [
      ["20261123", 1, [90_363, 88_518]], ["20261124", 2, [90_363, 88_518]],
      ["20261125", 3, [90_363, 88_518]], ["20261126", 4, [90_363, 88_518]],
      ["20261127", 5, [93_963, 92_118]], ["20261128", 6, [93_963, 92_118]],
      ["20261130", 1, [90_363, 88_518]], ["20261201", 2, [90_363, 88_518]],
      ["20261202", 3, [90_363, 88_518]], ["20261203", 4, [90_363, 88_518]],
      ["20261204", 5, [93_963, 92_118]], ["20261205", 6, [93_963, 92_118]],
    ];
    const wrapper = mount(EveningServicePanel, {
      props: {
        observation: observation(samples.map(([date, weekday, seconds]) => day(date, weekday, seconds))),
        lineIcon: { id: "T6", label: "T6", family: "TRAM", color: "#7b4190", textColor: "#fff" },
        kind: "eveningLate",
        polarity: "positive",
      },
      global: { stubs: { LineIconBadge: true } },
    });

    expect(wrapper.findAll('[data-testid="evening-service-group"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-testid="evening-service-group"]')[0]?.text()).toContain("01:06");
    expect(wrapper.findAll('[data-testid="evening-service-group"]')[0]?.text()).toContain("00:35");
    expect(wrapper.findAll('[data-testid="evening-service-group"]')[1]?.text()).toContain("02:06");
    expect(wrapper.findAll('[data-testid="evening-service-group"]')[1]?.text()).toContain("01:35");
    expect(wrapper.text()).not.toMatch(/\b\d{2}:\d{2}:\d{2}\b/);
    expect(wrapper.findAll('[data-testid="evening-service-group"] time')).toHaveLength(4);
    expect(wrapper.findAll("details")).toHaveLength(1);
    expect(wrapper.find("details").attributes("open")).toBeUndefined();
    expect(wrapper.find("time").attributes("aria-label")).toContain("01:06");
    wrapper.unmount();
  });

  it("summarizes variable Saturdays and keeps dates in the collapsed details", () => {
    const first = day("20261128", 6, [84_600, 89_520]);
    first.departures.push({ direction: "0", destination: "Terminus occasionnel", seconds: 93_600 });
    const second = day("20261205", 6, [85_860, 89_220]);
    const wrapper = mount(EveningServicePanel, {
      props: {
        observation: observation([first, second]),
        lineIcon: { id: "T6", label: "T6", family: "TRAM" },
        kind: "eveningLate",
        polarity: "neutral",
      },
      global: { stubs: { LineIconBadge: true } },
    });

    const groups = wrapper.findAll('[data-testid="evening-service-group"]');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.find("header").text()).toContain("Samedi");
    expect(groups[0]!.findAll("time").map(time => time.text())).toEqual(["23:30–23:51", "00:47"]);
    expect(groups[0]!.text()).toContain("Selon la date");
    expect(groups[0]!.text()).toContain("certaines nuits");
    expect(groups[0]!.find(".nearby-evening-service__time--qualifies").exists()).toBe(false);
    const details = wrapper.get('[data-testid="evening-usable-departures"]');
    expect(details.attributes("open")).toBeUndefined();
    expect(details.text()).toContain("28 nov.");
    expect(details.text()).toContain("5 déc.");
    wrapper.unmount();
  });

  it("keeps exact threshold boundaries neutral and marks only a strict exceedance", () => {
    const wrapper = mount(EveningServicePanel, {
      props: {
        observation: observation([day("20261123", 1, [88_200, 88_201])]),
        lineIcon: { id: "T6", label: "T6", family: "TRAM" },
        kind: "eveningLate",
        polarity: "neutral",
      },
      global: { stubs: { LineIconBadge: true } },
    });
    const times = wrapper.findAll('[data-testid="evening-service-group"] time');
    expect(times[0]?.classes()).not.toContain("nearby-evening-service__time--qualifies");
    expect(times[1]?.classes()).toContain("nearby-evening-service__time--qualifies");
    expect(times.map(time => time.text())).toEqual(["00:30", "00:30"]);
    expect(wrapper.find(".nearby-evening-service__assessment").text()).toContain("Un départ dépasse");
    wrapper.unmount();
  });
});
