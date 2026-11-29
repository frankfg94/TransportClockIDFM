import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import EveningServicePanel from "../src/features/nearby-stations/EveningServicePanel.vue";
import type { EveningServiceDay } from "../shared/gtfs/eveningService";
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
