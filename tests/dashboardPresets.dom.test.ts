import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, reactive } from "vue";
import {
  createDefaultTransitPresetState,
  createTransitPlace,
  loadTransitPresetState,
  saveTransitPresetState,
  updateTransitPlacePreferences,
} from "../src/storage/transitPreferences";
import { transitBoards } from "../src/config/transitBoards";
import type { Departure, DepartureCallingPattern, TransitBoardConfig } from "../src/types/transit";
import { rerABoard, rerABranchTopology, rerADisruption, rerALineRef } from "./fixtures/dashboardTrafficBranches";

let route: {
  path: string;
  query: Record<string, string | undefined>;
};
let router: {
  push: ReturnType<typeof vi.fn>;
  replace: ReturnType<typeof vi.fn>;
};

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock("nuxt/app");
  vi.doUnmock("vuedraggable");
  vi.doUnmock("../src/components/StationBoardModal.vue");
  vi.doUnmock("../src/components/TransitBoard.vue");
  vi.doUnmock("../src/config/transitBoards");
  vi.doUnmock("../src/features/app-settings");
  vi.doUnmock("../src/features/weather");
  vi.doUnmock("../src/services/idfm");
});

describe("dashboard presets", () => {
  it("selects AUTO and returns to the last manual dashboard without saving generated boards", async () => {
    const state = createDefaultTransitPresetState(transitBoards);
    saveTransitPresetState(state);
    installDashboardMocks({ place: "work" });
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    const before = window.localStorage.getItem("transport-clock.preferences.v2");
    await wrapper.get(".place-switcher__trigger").trigger("click");
    const option = wrapper.findAll(".place-switcher__item").find((button) => button.text().includes("AUTO Dashboard"));
    expect(option).toBeTruthy();
    await option!.trigger("click");
    await flushPromises();
    expect(route.query.place).toBe("__auto_dashboard__");
    expect(window.localStorage.getItem("transport-clock.preferences.v2")).toBe(before);
    await vi.waitFor(() => expect(wrapper.find(".auto-dashboard").exists()).toBe(true), { timeout: 10000 });
    const back = wrapper.findAll(".auto-dashboard button").find((button) => button.text().includes("tableau manuel"));
    expect(back).toBeTruthy();
    await back!.trigger("click");
    await flushPromises();
    expect(route.query.place).toBe("work");
    expect(window.localStorage.getItem("transport-clock.preferences.v2")).toBe(before);
    wrapper.unmount();
  }, 15000);
  it("publishes a train's service label while another train's pattern is still pending", async () => {
    const { fetchBoardDepartures, fetchDepartureCallingPattern } = installDashboardMocks({}, {}, { apiConfigured: true });
    const board = transitBoards.find((item) => item.line.mode === "rer")!;
    let releaseSlow!: (pattern: DepartureCallingPattern) => void;
    fetchBoardDepartures.mockImplementation(async (item: TransitBoardConfig) => {
      const departures: Departure[] = item.id === board.id ? ["fast", "slow"].map((id) => ({
        id, lineRef: item.line.ref, monitoringRef: "stop", monitoringLabel: "", stopName: item.title,
        destination: "Destination", journeyRef: id, vehicleAtStop: false,
        expectedDepartureTime: new Date(Date.now() + 300_000).toISOString(),
      })) : [];
      return { departures, directionGroups: [{ ...item.directionGroups[0], departures, serviceEnded: false }] };
    });
    fetchDepartureCallingPattern.mockImplementation(async (_item: TransitBoardConfig, departure: Departure) =>
      departure.id === "slow" ? new Promise<DepartureCallingPattern>((resolve) => { releaseSlow = resolve; }) : {
        departureId: departure.id, destination: departure.destination, calls: [], serviceType: "semi-direct", serviceSection: "east",
      });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => Response.json(
      String(input).includes("/pattern") ? { pattern: { calls: [], lineTopology: [] } } : { available: true, configured: true, lines: [] },
    )));
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });
    try {
      await vi.waitFor(() => expect(wrapper.find('[data-services="semi-direct,"]').exists()).toBe(true));
      expect(wrapper.find('[data-sections="east,"]').attributes("data-service-statuses")).toBe(",loading");
      releaseSlow({ departureId: "slow", destination: "Destination", calls: [], serviceType: "omnibus" });
      await vi.waitFor(() => expect(wrapper.find('[data-services="semi-direct,omnibus"]').exists()).toBe(true));
    } finally {
      wrapper.unmount();
    }
  });

  it("updates the fullscreen metro row from loading to no generic fallback while preserving destination, time, and platform", async () => {
    const metroBoard = createMetroBoard();
    let wrapper: ReturnType<typeof mount> | undefined;
    let resolvePattern!: (pattern: DepartureCallingPattern) => void;
    const departure: Departure = {
      id: "metro-9-next",
      lineRef: metroBoard.line.ref,
      monitoringRef: metroBoard.monitoringPoints[0]!.ref,
      stopName: metroBoard.title,
      destination: "Mairie de Montreuil",
      monitoringLabel: "Tous quais",
      platform: "2",
      expectedDepartureTime: new Date(Date.now() + 300_000).toISOString(),
      vehicleAtStop: false,
    };

    try {
      const { fetchBoardDepartures, fetchDepartureCallingPattern } = installDashboardMocks(
        { place: "home", fullscreen: metroBoard.id, fullscreenDisplay: "dense-list" },
        {},
        { apiConfigured: true },
      );
      vi.doMock("../src/config/transitBoards", () => ({ transitBoards: [...transitBoards, metroBoard] }));
      fetchBoardDepartures.mockImplementation(async (board: TransitBoardConfig) => {
        const departures = board.id === metroBoard.id ? [departure] : [];
        return {
          departures,
          directionGroups: board.directionGroups.map((group) => ({
            ...group,
            departures: board.id === metroBoard.id ? [departure] : [],
            serviceEnded: false,
          })),
        };
      });
      fetchDepartureCallingPattern.mockImplementation(async () => new Promise<DepartureCallingPattern>((resolve) => {
        resolvePattern = resolve;
      }));
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => Response.json(
        String(input).includes("/pattern")
          ? { pattern: { calls: [], lineTopology: [] } }
          : { available: true, configured: true, lines: [] },
      )));

      const { default: App } = await import("../src/App.vue");
      wrapper = mount(App, { attachTo: document.body });
      await flushPromises();
      await vi.waitFor(() => expect(document.body.querySelector(".fullscreen-station-panel__dense-row")).toBeTruthy());
      const row = document.body.querySelector<HTMLElement>(".fullscreen-station-panel__dense-row")!;
      const details = row.querySelector<HTMLElement>(".fullscreen-station-panel__dense-details")!;
      await vi.waitFor(() => expect(details.textContent).toBe("Chargement de la desserte"));

      resolvePattern({
        departureId: departure.id,
        destination: departure.destination,
        calls: [],
        serviceType: "inconnu",
      });
      await vi.waitFor(() => expect(details.textContent).toBe(""));

      expect(row.textContent).toContain("Mairie de Montreuil");
      expect(row.textContent).toContain("Quai 2");
      expect(row.querySelector("time")?.getAttribute("datetime")).toBe(departure.expectedDepartureTime);
      expect(document.body.textContent).not.toContain("Desserte non confirmée");
    } finally {
      wrapper?.unmount();
    }
  });

  it("retains the same journey's label through updated times, without lending it to a new train or hiding a failed update", async () => {
    vi.useFakeTimers();
    const { fetchBoardDepartures, fetchDepartureCallingPattern } = installDashboardMocks({}, {}, { apiConfigured: true });
    const board = transitBoards.find((item) => item.line.mode === "rer")!;
    const aimed = new Date(Date.now() + 300_000).toISOString();
    let round = 0;
    let releaseUpdate!: (pattern: DepartureCallingPattern) => void;
    fetchBoardDepartures.mockImplementation(async (item: TransitBoardConfig, options?: { onUpdate?: (result: unknown) => void }) => {
      if (item.id === board.id) round++;
      const departures: Departure[] = item.id === board.id ? ["same", ...(round > 1 ? ["new"] : [])].map((journeyRef) => ({
        id: `${journeyRef}:${round}`, lineRef: item.line.ref, monitoringRef: "stop", monitoringLabel: "", stopName: item.title,
        destination: "Same destination", journeyRef, aimedDepartureTime: aimed, vehicleAtStop: false,
        expectedDepartureTime: new Date(Date.parse(aimed) + round * 60_000).toISOString(),
      })) : [];
      const result = { departures, directionGroups: [{ ...item.directionGroups[0], departures, serviceEnded: false }] };
      options?.onUpdate?.(result);
      return result;
    });
    fetchDepartureCallingPattern.mockImplementation(async (_item: TransitBoardConfig, departure: Departure) => ({
      departureId: departure.id, destination: departure.destination, calls: [], serviceType: "semi-direct", serviceSection: "west",
    }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => Response.json(
      String(input).includes("/pattern") ? { pattern: { calls: [], lineTopology: [] } } : { available: true, configured: true, lines: [] },
    )));
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });
    try {
      await flushPromises();
      await vi.waitFor(() => expect(wrapper.find('[data-services="semi-direct"]').exists()).toBe(true));
      fetchDepartureCallingPattern.mockImplementation(async (_item: TransitBoardConfig, departure: Departure) =>
        departure.journeyRef === "same" ? new Promise<DepartureCallingPattern>((resolve) => { releaseUpdate = resolve; }) :
          new Promise<DepartureCallingPattern>(() => {}));
      await vi.advanceTimersByTimeAsync(30_000);
      await flushPromises();
      const pending = wrapper.find('[data-services="semi-direct,"]');
      expect(pending.exists()).toBe(true);
      expect(pending.attributes("data-sections")).toBe("west,");
      expect(pending.attributes("data-service-statuses")).toBe("loading,loading");
      releaseUpdate({ departureId: `same:${round}`, destination: "Same destination", calls: [], serviceType: "inconnu" });
      await flushPromises();
      const failed = wrapper.find('[data-services="inconnu,"]');
      expect(failed.exists()).toBe(true);
      expect(failed.attributes("data-sections")).toBe(",");
      expect(failed.attributes("data-service-statuses")).toBe("unavailable,loading");
    } finally {
      wrapper.unmount();
    }
  });

  it("classifies consecutive trains independently of the theoretical destination diagram", async () => {
    const { fetchBoardDepartures, fetchDepartureCallingPattern } = installDashboardMocks({}, {}, { apiConfigured: true });
    fetchBoardDepartures.mockImplementation(async (board: TransitBoardConfig) => {
      const departures = board.line.mode === "rer" ? ["all", "express"].map((id) => ({
        id, lineRef: board.line.ref, monitoringRef: "stop", monitoringLabel: "",
        stopName: board.title, destination: "Same destination", vehicleAtStop: false,
        journeyRef: id, expectedDepartureTime: new Date(Date.now() + 300_000).toISOString(),
      })) : [];
      return {
        departures,
        directionGroups: [{ ...board.directionGroups[0], departures, serviceEnded: false }],
      };
    });
    fetchDepartureCallingPattern.mockImplementation(async (_board: TransitBoardConfig, train: Departure) => ({
      departureId: train.id, destination: train.destination, calls: [],
      serviceType: train.id === "all" ? "omnibus" : "semi-direct",
      serviceSection: train.id === "express" ? "north" : undefined,
    }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(
      String(input).includes("/pattern")
        ? { pattern: { serviceType: "semi-direct", calls: [], lineTopology: [] } }
        : { available: true, configured: true, lines: [] },
    ))));
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });
    await vi.waitFor(() => expect(wrapper.find('[data-services="omnibus,semi-direct"]').exists()).toBe(true));
    expect(wrapper.find('[data-sections=",north"]').exists()).toBe(true);
    expect(fetchDepartureCallingPattern).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it("shows departures and releases refresh while optional service labels remain pending", async () => {
    const { fetchBoardDepartures } = installDashboardMocks({}, {}, { apiConfigured: true });
    fetchBoardDepartures.mockImplementation(async (board: TransitBoardConfig) => {
      const departure = { id: board.id, destination: "Destination", expectedDepartureTime: new Date(Date.now() + 300_000).toISOString() };
      return {
        departures: [departure],
        directionGroups: [{ ...board.directionGroups[0], departures: [departure], serviceEnded: false }],
      };
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/pattern")) return new Promise<Response>(() => {});
      return new Response(JSON.stringify({ available: true, configured: true, lines: [] }));
    }));
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    await vi.waitFor(() => {
      const boards = wrapper.findAll(".mock-board");
      expect(boards.length).toBeGreaterThan(0);
      expect(boards.every((board) => board.attributes("data-departures") === "1")).toBe(true);
      expect(boards.every((board) => board.attributes("data-loading") === "false")).toBe(true);
    });
    wrapper.unmount();
  });

  it("collapses and expands the home board controls from the topbar chevron", async () => {
    installDashboardMocks({});
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await flushPromises();

    const toggle = wrapper.get("[data-testid='topbar-controls-toggle']");
    const controls = wrapper.get("#topbar-board-controls");

    expect(toggle.attributes("aria-controls")).toBe("topbar-board-controls");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(controls.classes()).not.toContain("topbar__controls-clip--collapsed");

    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(controls.classes()).toContain("topbar__controls-clip--collapsed");

    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(controls.classes()).not.toContain("topbar__controls-clip--collapsed");

    wrapper.unmount();
  });

  it("updates the browser tab title for fullscreen double-stop without changing the panel display", async () => {
    vi.useFakeTimers();
    const initialTitle = document.title;
    const departureTime = Date.now() + 125_000;
    const { fetchBoardDepartures } = installDashboardMocks(
      {
        fullscreen: "t10-les-peintres",
        fullscreenDisplay: "double-stop",
      },
      {},
      { apiConfigured: true },
    );

    fetchBoardDepartures.mockImplementation(async (board: TransitBoardConfig) => {
      const departure = {
        id: `${board.id}-departure`,
        lineRef: board.line.ref,
        monitoringRef: board.monitoringPoints[0]?.ref ?? "",
        stopName: board.title,
        destination: board.directionGroups[0]?.label ?? "Destination",
        monitoringLabel: "",
        expectedDepartureTime: new Date(departureTime).toISOString(),
        vehicleAtStop: false,
      };

      return {
        departures: [departure],
        directionGroups: board.directionGroups.map((group, index) => ({
          ...group,
          departures: index === 0 ? [departure] : [],
          serviceEnded: false,
        })),
      };
    });

    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await flushPromises();
    await vi.waitFor(() => {
      expect(document.title).toBe("T10 - dans 2 minutes");
    });

    const panel = document.body.querySelector(".fullscreen-station-panel");
    expect(panel?.textContent).toContain("2");
    expect(panel?.textContent).not.toContain("T10 - dans");

    await vi.advanceTimersByTimeAsync(61_000);
    await vi.waitFor(() => {
      expect(document.title).toBe("T10 - dans 1 minute");
    });

    wrapper.unmount();
    expect(document.title).toBe(initialTitle);
  });

  it("normalizes the home URL and switches to an empty work dashboard", async () => {
    installDashboardMocks({});
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await flushPromises();

    expect(router.replace).toHaveBeenCalled();
    expect(route.query.place).toBe("home");

    await wrapper.get(".place-switcher__trigger").trigger("click");
    const workButton = wrapper
      .findAll(".place-switcher__item")
      .find((button) => button.text().includes("Travail"));

    expect(workButton).toBeTruthy();
    await workButton?.trigger("click");
    await flushPromises();

    expect(router.push).toHaveBeenCalled();
    expect(route.query.place).toBe("work");
    expect(wrapper.text()).toContain("Aucune station suivie pour le moment");
  });

  it("switches places with desktop arrows and horizontal swipe", async () => {
    installDashboardMocks({});
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await flushPromises();
    expect(wrapper.find(".place-swipe-arrow--previous").exists()).toBe(false);
    expect(wrapper.find(".place-swipe-arrow--next").exists()).toBe(true);

    await wrapper.get(".place-swipe-arrow--next").trigger("click");
    await flushPromises();

    expect(route.query.place).toBe("work");
    expect(wrapper.find(".place-swipe-arrow--previous").exists()).toBe(true);
    expect(wrapper.find(".place-swipe-arrow--next").exists()).toBe(true);

    const shell = wrapper.get(".place-swipe-shell");
    await shell.trigger("pointerdown", {
      button: 0,
      clientX: 340,
      clientY: 20,
      pointerId: 1,
    });
    await shell.trigger("pointermove", {
      clientX: 80,
      clientY: 22,
      pointerId: 1,
    });
    await shell.trigger("pointerup", {
      clientX: 80,
      clientY: 22,
      pointerId: 1,
    });
    await flushPromises();

    expect(route.query.place).toBe("__auto_dashboard__");

    await shell.trigger("pointerdown", {
      button: 0,
      clientX: 80,
      clientY: 20,
      pointerId: 1,
    });
    await shell.trigger("pointermove", {
      clientX: 340,
      clientY: 22,
      pointerId: 1,
    });
    await shell.trigger("pointerup", {
      clientX: 340,
      clientY: 22,
      pointerId: 1,
    });
    await flushPromises();

    expect(route.query.place).toBe("work");
  });

  it("keeps custom presets between home and work for arrow navigation", async () => {
    const state = createTransitPlace(
      createDefaultTransitPresetState(transitBoards),
      "Sport",
      transitBoards,
    ).state;
    saveTransitPresetState(state);
    installDashboardMocks({});
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await flushPromises();
    await wrapper.get(".place-swipe-arrow--next").trigger("click");
    await flushPromises();

    expect(route.query.place).toBe("sport");
    expect(wrapper.find(".place-swipe-arrow--previous").exists()).toBe(true);
    expect(wrapper.find(".place-swipe-arrow--next").exists()).toBe(true);

    await wrapper.get(".place-swipe-arrow--next").trigger("click");
    await flushPromises();

    expect(route.query.place).toBe("work");
    expect(wrapper.find(".place-swipe-arrow--previous").exists()).toBe(true);
    expect(wrapper.find(".place-swipe-arrow--next").exists()).toBe(true);
  });

  it("uses dropdown-only mode without swipe controls", async () => {
    installDashboardMocks({}, { placePresetNavigationMode: "dropdown" });
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await flushPromises();

    expect(wrapper.find(".place-switcher__trigger").exists()).toBe(true);
    expect(wrapper.find(".place-swipe-arrow--next").exists()).toBe(false);
    expect(wrapper.find(".place-swipe-shell--enabled").exists()).toBe(false);
  });

  it("uses swipe-only mode without the topbar dropdown", async () => {
    installDashboardMocks({}, { placePresetNavigationMode: "swipe" });
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await flushPromises();

    expect(wrapper.find(".place-switcher__trigger").exists()).toBe(false);
    expect(wrapper.find(".place-swipe-arrow--next").exists()).toBe(true);
    expect(wrapper.find(".place-swipe-shell--enabled").exists()).toBe(true);
  });

  it("loads home traffic chips for custom bus boards without adding them to the traffic page", async () => {
    const state = createDefaultTransitPresetState(transitBoards);
    const busBoard = createBusBoard();
    const home = state.places.find((place) => place.id === "home");

    home?.preferences.customBoards.push(busBoard);
    home?.preferences.visibleBoardIds.push(busBoard.id);
    saveTransitPresetState(state);
    installDashboardMocks({});
    vi.stubGlobal("__IDFM_API_KEY_CONFIGURED__", true);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/traffic")) {
        return {
          ok: true,
          json: async () => ({
            configured: true,
            generatedAt: "2026-07-09T08:00:00.000Z",
            lines: [],
            source: "prim-line-reports",
          }),
        };
      }

      return {
        ok: true,
        json: async () => ({ available: true }),
      };
    });

    vi.stubGlobal("fetch", fetchMock);
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await vi.waitFor(() => {
      const trafficCall = fetchMock.mock.calls.find(([input]) =>
        String(input).includes("/api/traffic"),
      );

      expect(trafficCall).toBeTruthy();
      expect(String(trafficCall?.[0])).toContain("C01074");
    });

    wrapper.unmount();
  });

  it("routes a home traffic chip to the precise shared alert URL", async () => {
    installDashboardMocks({});
    vi.stubGlobal("__IDFM_API_KEY_CONFIGURED__", true);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/traffic")) {
        return {
          ok: true,
          json: async () => ({
            configured: true,
            generatedAt: "2026-07-09T08:00:00.000Z",
            lines: [
              {
                lineRef: "line:IDFM:C01743",
                status: "disrupted",
                disruptions: [
                  {
                    id: "rer-b-work",
                    title: "Travaux nocturnes",
                    message: "Le trafic est interrompu entre deux gares.",
                    kind: "works",
                    applicationPeriods: [],
                    impactedLineRefs: ["line:IDFM:C01743"],
                    impactedStopNames: [],
                  },
                ],
              },
            ],
            source: "prim-line-reports",
          }),
        };
      }

      return {
        ok: true,
        json: async () => ({ available: true }),
      };
    });

    vi.stubGlobal("fetch", fetchMock);
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await vi.waitFor(() => {
      expect(wrapper.find(".mock-traffic").exists()).toBe(true);
    });

    await wrapper.get(".mock-traffic").trigger("click");
    expect(wrapper.get(".traffic-alert-modal").text()).toContain(
      "Le trafic est interrompu entre deux gares.",
    );

    await wrapper.get(".traffic-alert-modal__go-to-traffic").trigger("click");

    expect(router.push).toHaveBeenLastCalledWith({
      path: "/traffic",
      query: expect.objectContaining({
        alertId: "rer-b-work",
        lineName: "RER B",
        lineRef: "line:IDFM:C01743",
        lineShortName: "B",
        place: "home",
        trafficTab: "current",
      }),
    });

    wrapper.unmount();
  });

  it("opens every active interruption of a line from the home traffic chip", async () => {
    installDashboardMocks({});
    vi.stubGlobal("__IDFM_API_KEY_CONFIGURED__", true);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/traffic")) {
        return {
          ok: true,
          json: async () => ({
            configured: true,
            generatedAt: "2026-07-22T08:00:00.000Z",
            lines: [
              {
                lineRef: "line:IDFM:C01743",
                status: "disrupted",
                disruptions: [
                  {
                    id: "line-modernization",
                    title: "Travaux de modernisation - Trafic interrompu",
                    message: "Le trafic est interrompu pour travaux de modernisation.",
                    kind: "works",
                    applicationPeriods: [],
                    impactedLineRefs: ["line:IDFM:C01743"],
                    impactedStopNames: [],
                  },
                  {
                    id: "line-third-party-damage",
                    title: "Mesures de sécurité - Trafic interrompu",
                    message: "Le trafic est interrompu en raison de dégradations par un tiers.",
                    motif: "Dégradations par un tiers",
                    kind: "incident",
                    applicationPeriods: [],
                    impactedLineRefs: ["line:IDFM:C01743"],
                    impactedStopNames: [],
                  },
                ],
              },
            ],
            source: "prim-line-reports",
          }),
        };
      }

      return {
        ok: true,
        json: async () => ({ available: true }),
      };
    });

    vi.stubGlobal("fetch", fetchMock);
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await vi.waitFor(() => {
      expect(wrapper.get(".mock-traffic").text()).toBe("Interruption multiple");
    });

    await wrapper.get(".mock-traffic").trigger("click");

    const dots = wrapper.findAll(".traffic-alert-modal__stepper-dot");
    expect(dots).toHaveLength(2);
    expect(wrapper.get(".traffic-alert-modal__detail").text()).toContain(
      "travaux de modernisation",
    );

    await dots[1].trigger("click");

    expect(wrapper.get(".traffic-alert-modal__detail").text()).toContain(
      "dégradations par un tiers",
    );

    wrapper.unmount();
  });

  it("shows only the station's interruptions in the home modal and fullscreen panel", async () => {
    const poissy = rerABoard("poissy");
    const boissy = rerABoard("boissy");
    const state = createDefaultTransitPresetState(transitBoards);
    saveTransitPresetState(updateTransitPlacePreferences(state, "home", {
      ...state.places.find(({ id }) => id === "home")!.preferences,
      customBoards: [poissy, boissy],
      visibleBoardIds: [poissy.id, boissy.id],
      boardOrderIds: [poissy.id, boissy.id],
    }));
    installDashboardMocks({ place: "home", fullscreen: poissy.id }, {
      trafficFilterByDashboardBranches: true,
    }, { apiConfigured: true });
    const disruptions = [
      rerADisruption("cergy-works", "Le trafic est interrompu entre Maisons-Laffitte et Cergy le Haut."),
      rerADisruption("poissy-works", "Le trafic est interrompu entre Maisons-Laffitte et Poissy."),
      rerADisruption("poissy-incident", "Le trafic est interrompu entre Maisons-Laffitte et Poissy."),
    ];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/topology")) return Response.json(rerABranchTopology);
      if (url.includes("/api/traffic")) return Response.json({
        lines: [{ lineRef: rerALineRef, status: "disrupted", disruptions }],
      });
      return Response.json({ available: true });
    }));

    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });
    try {
      const fullscreenAlert = ".fullscreen-station-panel__alert";
      await vi.waitFor(() => expect(document.body.querySelector(fullscreenAlert)).toBeTruthy());
      document.body.querySelector<HTMLElement>(fullscreenAlert)!.click();
      await vi.waitFor(() => expect(document.body.querySelectorAll(".traffic-alert-modal__stepper-dot")).toHaveLength(2));
      expect(document.body.querySelector(".traffic-alert-modal__detail")?.textContent).toContain("Poissy");

      route.query = { place: "home" };
      await flushPromises();
      const poissyCard = wrapper.get('[data-board-id="poissy"]');
      expect(wrapper.get('[data-board-id="boissy"]').find(".mock-traffic").exists()).toBe(false);
      await poissyCard.get(".mock-traffic").trigger("click");
      expect(wrapper.findAll(".traffic-alert-modal__stepper-dot")).toHaveLength(2);
      await wrapper.get(".traffic-alert-modal__go-to-traffic").trigger("click");
      expect(router.push).toHaveBeenLastCalledWith({
        path: "/traffic",
        query: expect.objectContaining({ alertId: "poissy-works", place: "home", trafficTab: "current" }),
      });
    } finally {
      wrapper.unmount();
    }
  });

  it("creates a custom place from the switcher and navigates to it", async () => {
    installDashboardMocks({});
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await flushPromises();
    await wrapper.get(".place-switcher__trigger").trigger("click");
    await wrapper.get(".place-switcher__item--add").trigger("click");
    await flushPromises();

    const input = document.body.querySelector<HTMLInputElement>(
      ".place-name-form input",
    );
    expect(input).toBeTruthy();
    input!.value = "Studio";
    input!.dispatchEvent(new Event("input"));
    await flushPromises();

    const createButton = Array.from(document.body.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("Creer"));
    expect(createButton).toBeTruthy();
    createButton!.dispatchEvent(new Event("click"));
    await flushPromises();

    expect(route.query.place).toBe("studio");
    const state = loadTransitPresetState([]);
    expect(state.places.some((place) => place.id === "studio")).toBe(true);
    expect(wrapper.text()).toContain("Aucune station suivie pour le moment");
  });

  it("opens the fullscreen station panel from a station name and display query", async () => {
    installDashboardMocks({
      display: "home-card",
      fullscreen: "La Croix de Berny",
    });
    const { default: App } = await import("../src/App.vue");
    mount(App, { attachTo: document.body });

    await flushPromises();

    const panel = document.body.querySelector(".fullscreen-station-panel");

    expect(panel).toBeTruthy();
    expect(panel?.classList.contains("fullscreen-station-panel--home-card")).toBe(
      true,
    );
    expect(panel?.textContent).toContain("La Croix de Berny");
  });

  it("opens dense-list from the canonical fullscreenDisplay URL", async () => {
    installDashboardMocks({ place: "home", fullscreen: "rer-b-croix-de-berny", fullscreenDisplay: "dense-list" });
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    const panel = document.body.querySelector(".fullscreen-station-panel");
    expect(panel?.classList.contains("fullscreen-station-panel--dense-list")).toBe(true);
    expect(panel?.textContent).toContain("La Croix de Berny");
    expect(route.query.fullscreenDisplay).toBe("dense-list");
    wrapper.unmount();
  });

  it("opens the fullscreen station panel from a station id query", async () => {
    installDashboardMocks({
      fullscreen: "stop_area:IDFM:69813",
      fullscreenDisplay: "double-stop",
    });
    const { default: App } = await import("../src/App.vue");
    mount(App, { attachTo: document.body });

    await flushPromises();

    const panel = document.body.querySelector(".fullscreen-station-panel");

    expect(panel).toBeTruthy();
    expect(
      panel?.classList.contains("fullscreen-station-panel--double-stop"),
    ).toBe(true);
    expect(panel?.textContent).toContain("La Croix de Berny");
  });

  it("syncs fullscreen panel open and close actions with the route query", async () => {
    installDashboardMocks({});
    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });

    await flushPromises();
    await wrapper.get(".mock-fullscreen").trigger("click");
    await flushPromises();

    expect(route.query.fullscreen).toBe("t10-les-peintres");
    expect(route.query.fullscreenDisplay).toBe("all-directions");
    expect(document.body.querySelector(".fullscreen-station-panel")).toBeTruthy();

    const closeButton = Array.from(document.body.querySelectorAll("button")).find(
      (button) => button.getAttribute("aria-label") === "Fermer le panneau",
    );

    expect(closeButton).toBeTruthy();
    closeButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises();

    expect(route.query.fullscreen).toBeUndefined();
    expect(route.query.fullscreenDisplay).toBeUndefined();
    expect(document.body.querySelector(".fullscreen-station-panel")).toBeFalsy();
  });

  it.each(["dashboard button", "direct URL", "dashboard button during a refresh"])(
    "refreshes only the fullscreen station every 30 seconds from the %s and refreshes the dashboard on close",
    async (entry) => {
      vi.useFakeTimers();
      const direct = entry === "direct URL";
      installDashboardMocks(
        direct ? { place: "home", fullscreen: "t10-les-peintres" } : {},
        {},
        { apiConfigured: true },
      );
      const { fetchBoardDepartures } = await import("../src/services/idfm");
      const { default: App } = await import("../src/App.vue");
      const wrapper = mount(App, { attachTo: document.body });
      const fetchBoardDeparturesMock = vi.mocked(fetchBoardDepartures);

      await flushPromises();
      if (direct) {
        expect(fetchBoardDeparturesMock.mock.calls.map(([board]) => board.id)).toEqual(["t10-les-peintres"]);
      } else {
        if (entry === "dashboard button during a refresh") {
          fetchBoardDeparturesMock.mockClear();
          const fetchDepartures = fetchBoardDeparturesMock.getMockImplementation()!;
          const releaseRequests: Array<() => void> = [];
          fetchBoardDeparturesMock.mockImplementation(async (board, options) => {
            await new Promise<void>((resolve) => releaseRequests.push(resolve));
            return fetchDepartures(board, options);
          });
          await vi.advanceTimersByTimeAsync(30_000);
          const activeRequests = fetchBoardDeparturesMock.mock.calls.filter(([board]) => board.id !== "t10-les-peintres");
          expect(activeRequests.length).toBeGreaterThan(0);

          await wrapper.get(".mock-fullscreen").trigger("click");
          expect(activeRequests.every(([, options]) => options?.signal?.aborted)).toBe(true);
          fetchBoardDeparturesMock.mockClear();
          fetchBoardDeparturesMock.mockImplementation(fetchDepartures);
          releaseRequests.forEach((release) => release());
          await flushPromises();
          expect(fetchBoardDeparturesMock.mock.calls.every(([board]) => board.id === "t10-les-peintres")).toBe(true);
        } else {
          await wrapper.get(".mock-fullscreen").trigger("click");
          await flushPromises();
        }
      }
      fetchBoardDeparturesMock.mockClear();

      await vi.advanceTimersByTimeAsync(29_999);
      expect(fetchBoardDeparturesMock).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await flushPromises();

      expect(fetchBoardDeparturesMock).toHaveBeenCalledTimes(1);
      expect(fetchBoardDeparturesMock.mock.calls[0]?.[0].id).toBe(
        "t10-les-peintres",
      );

      await vi.advanceTimersByTimeAsync(30_000);
      await flushPromises();

      expect(fetchBoardDeparturesMock).toHaveBeenCalledTimes(2);
      expect(
        fetchBoardDeparturesMock.mock.calls.every(
          ([board]) => board.id === "t10-les-peintres",
        ),
      ).toBe(true);

      fetchBoardDeparturesMock.mockClear();
      const closeButton = document.body.querySelector<HTMLButtonElement>('button[aria-label="Fermer le panneau"]');
      expect(closeButton).toBeTruthy();
      closeButton!.click();
      await flushPromises();
      expect(fetchBoardDeparturesMock.mock.calls.some(([board]) => board.id !== "t10-les-peintres")).toBe(true);
      fetchBoardDeparturesMock.mockClear();

      await vi.advanceTimersByTimeAsync(30_000);
      await flushPromises();

      expect(fetchBoardDeparturesMock.mock.calls.length).toBeGreaterThan(1);
      expect(
        fetchBoardDeparturesMock.mock.calls.some(
          ([board]) => board.id !== "t10-les-peintres",
        ),
      ).toBe(true);

      wrapper.unmount();
    },
  );

  it("persists a station before directions resolve and hydrates it in the background", async () => {
    let releaseDirections:
      | ((directionGroups: TransitBoardConfig["directionGroups"]) => void)
      | undefined;
    const { fetchDirectionGroupsForStation } = installDashboardMocks(
      {},
      {},
      { apiConfigured: true },
    );
    fetchDirectionGroupsForStation.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseDirections = resolve;
        }),
    );

    const { default: App } = await import("../src/App.vue");
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    const addedBoard = createBoard("added-board", "stop_area:added");
    addedBoard.directionGroups = [
      {
        id: "all-directions",
        label: "All directions",
        subtitle: addedBoard.title,
        match: {},
      },
    ];

    (
      wrapper.vm as unknown as {
        addCustomBoard: (board: TransitBoardConfig) => void;
      }
    ).addCustomBoard(addedBoard);
    await flushPromises();

    expect(loadTransitPresetState([]).places[0]?.preferences.customBoards).toEqual([
      expect.objectContaining({
        id: "added-board",
        directionGroups: [expect.objectContaining({ id: "all-directions" })],
      }),
    ]);

    releaseDirections?.([
      {
        id: "north",
        label: "North",
        match: { destinationIncludes: ["North"] },
      },
    ]);
    await flushPromises();
    await flushPromises();

    expect(loadTransitPresetState([]).places[0]?.preferences.customBoards).toEqual([
      expect.objectContaining({
        id: "added-board",
        directionGroups: [expect.objectContaining({ id: "north" })],
      }),
    ]);

    wrapper.unmount();
  });

  it("scrolls to the newly added station and highlights its card", async () => {
    const scrollTo = vi.fn();
    const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const getBoundingClientRect = vi.fn(function (this: HTMLElement) {
      if (this.dataset.boardId === "added-board") {
        return {
          bottom: 2_200,
          height: 600,
          left: 0,
          right: 520,
          top: 1_600,
          width: 520,
          x: 0,
          y: 1_600,
          toJSON: () => ({}),
        } as DOMRect;
      }

      return {
        bottom: 0,
        height: 0,
        left: 0,
        right: 0,
        top: 0,
        width: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    });
    const originalGetBoundingClientRect =
      HTMLElement.prototype.getBoundingClientRect;
    const originalDocumentScrollHeight = Object.getOwnPropertyDescriptor(
      document.documentElement,
      "scrollHeight",
    );
    const originalBodyScrollHeight = Object.getOwnPropertyDescriptor(
      document.body,
      "scrollHeight",
    );
    vi.stubGlobal("scrollTo", scrollTo);
    vi.stubGlobal("requestAnimationFrame", requestAnimationFrame);
    vi.stubGlobal("innerHeight", 800);
    vi.stubGlobal("scrollY", 120);
    Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: getBoundingClientRect,
    });
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 2_600,
    });
    Object.defineProperty(document.body, "scrollHeight", {
      configurable: true,
      value: 2_600,
    });
    const addedBoard = createBoard("added-board", "stop_area:added");

    try {
      installDashboardMocks({});
      const { default: App } = await import("../src/App.vue");
      const wrapper = mount(App, { attachTo: document.body });

      await flushPromises();

      (
        wrapper.vm as unknown as {
          addCustomBoard: (board: TransitBoardConfig) => void;
        }
      ).addCustomBoard(addedBoard);
      await flushPromises();
      await wait(450);
      await wrapper.vm.$nextTick();

      expect(scrollTo).toHaveBeenLastCalledWith(
        expect.objectContaining({
          behavior: "smooth",
          top: 1_624,
        }),
      );
      expect(
        wrapper.get('[data-board-id="added-board"]').classes(),
      ).toContain("board-drag-item--new");

      await wait(500);
      await wrapper.vm.$nextTick();

      expect(
        wrapper.get('[data-board-id="added-board"]').classes(),
      ).not.toContain("board-drag-item--new");
    } finally {
      Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: originalGetBoundingClientRect,
      });

      if (originalDocumentScrollHeight) {
        Object.defineProperty(
          document.documentElement,
          "scrollHeight",
          originalDocumentScrollHeight,
        );
      } else {
        delete (document.documentElement as { scrollHeight?: unknown })
          .scrollHeight;
      }

      if (originalBodyScrollHeight) {
        Object.defineProperty(
          document.body,
          "scrollHeight",
          originalBodyScrollHeight,
        );
      } else {
        delete (document.body as { scrollHeight?: unknown }).scrollHeight;
      }
    }
  });
});

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, milliseconds);
  });
}

function installDashboardMocks(
  query: Record<string, string | undefined>,
  appSettings: Record<string, unknown> = {},
  options: { apiConfigured?: boolean } = {},
): {
  fetchBoardDepartures: ReturnType<typeof vi.fn>;
  fetchDirectionGroupsForStation: ReturnType<typeof vi.fn>;
  fetchDepartureCallingPattern: ReturnType<typeof vi.fn>;
} {
  route = reactive({
    path: "/",
    query: { ...query },
  });
  router = {
    push: vi.fn(async (location: { query?: Record<string, string> }) => {
      route.query = { ...(location.query ?? {}) };
    }),
    replace: vi.fn(async (location: { query?: Record<string, string> }) => {
      route.query = { ...(location.query ?? {}) };
    }),
  };

  vi.stubGlobal(
    "__IDFM_API_KEY_CONFIGURED__",
    options.apiConfigured ?? false,
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) =>
      new Response(
        JSON.stringify(
          String(input).includes("/api/traffic?")
            ? { configured: true, generatedAt: "", lines: [] }
            : { available: true },
        ),
      ),
    ),
  );
  vi.doMock("nuxt/app", () => ({
    useRoute: () => route,
    useRouter: () => router,
  }));
  vi.doMock("vuedraggable", () => ({
    default: defineComponent({
      props: ["modelValue"],
      template:
        '<section class="boards-grid"><div v-for="element in modelValue" :key="element.id"><slot name="item" :element="element" /></div></section>',
    }),
  }));
  vi.doMock("../src/features/weather", () => ({
    WeatherExperience: defineComponent({
      template: "<div />",
    }),
  }));
  vi.doMock("../src/features/app-settings", () => ({
    filterTerminalOnly: <T,>(items: T[]) => items,
    fullscreenStationPanelDesignOptions: [
      { id: "all-directions", label: "Toutes directions" },
      { id: "double-stop", label: "Double arret" },
      { id: "home-card", label: "Carte station" },
      { id: "dense-list", label: "Liste dense" },
    ],
    requestTemporaryAlarmWakeLock: vi.fn(),
    useAppSettings: () => {
      const settings = reactive({
        value: {
          wakeDeviceOnAlarm: false,
          showPatternMiniMap: true,
          showPatternCityZones: true,
          compactLinePlanMode: "auto",
          richTransferTooltips: true,
          smartTrafficDetection: true,
          transferBundleRetentionDays: 15,
          transferBundleRequestConcurrency: 1,
          transferBundleRequestSpacingMs: 0,
          transferBundleLocalCacheEnabled: true,
          transferBundleBackendCacheEnabled: true,
          transferResolverMode: "auto",
          placePresetNavigationMode: "dropdown-swipe",
          reduceMotion: false,
          fullscreenStationPanelDesign: "all-directions",
          fullscreenStationPanelDarkTheme: false,
          ...appSettings,
        },
      });

      return {
        settings,
        updateSettings: vi.fn((patch: Record<string, unknown>) => {
          Object.assign(settings.value, patch);
        }),
        resetSettings: vi.fn(),
        effectiveMaxDeparturesPerDirection: { value: undefined },
      };
    },
  }));
  vi.doMock("../src/components/TransitBoard.vue", () => ({
    default: defineComponent({
      props: ["board", "trafficAlert", "departures", "loading"],
      emits: ["open-fullscreen-panel", "open-traffic"],
      template: `
        <article class="mock-board" :data-loading="loading" :data-departures="departures?.length ?? 0" :data-services="(departures ?? []).map(departure => departure.serviceType).join(',')" :data-sections="(departures ?? []).map(departure => departure.serviceSection).join(',')" :data-service-statuses="(departures ?? []).map(departure => departure.serviceTypeStatus).join(',')">
          {{ board.title }}
          <button
            v-if="trafficAlert"
            class="mock-traffic"
            type="button"
            @click="$emit('open-traffic', trafficAlert)"
          >
            {{ trafficAlert.label }}
          </button>
          <button
            class="mock-fullscreen"
            type="button"
            @click="$emit('open-fullscreen-panel', board)"
          >
            Plein ecran
          </button>
        </article>
      `,
    }),
  }));
  const fetchBoardDepartures = vi.fn(async (board: TransitBoardConfig) => ({
    departures: [],
    directionGroups: board.directionGroups.map((group) => ({
      id: group.id,
      label: group.label,
      subtitle: group.subtitle,
      departures: [],
      serviceEnded: false,
    })),
  }));
  const fetchDirectionGroupsForStation = vi.fn(async () => []);
  const fetchDepartureCallingPattern = vi.fn(async (_board: TransitBoardConfig, departure: Departure): Promise<DepartureCallingPattern> => ({
    departureId: departure.id, destination: departure.destination, calls: [], serviceType: "inconnu",
  }));
  vi.doMock("../src/services/idfm", () => ({
    fetchBoardDepartures,
    fetchDirectionGroupsForStation,
    fetchDepartureCallingPattern,
  }));

  return { fetchBoardDepartures, fetchDirectionGroupsForStation, fetchDepartureCallingPattern };
}

function createBoard(id: string, stopAreaRef: string): TransitBoardConfig {
  return {
    id,
    title: "Station test",
    city: "Test",
    line: {
      ref: "line:test",
      shortName: "T",
      longName: "Ligne test",
      mode: "tram",
      color: "#0064ff",
      textColor: "#ffffff",
    },
    monitoringPoints: [{ ref: "stop:test", label: "Tous quais" }],
    directionGroups: [],
    schedule: {
      lineRef: "line:test",
      stopAreaRef,
    },
    maxDepartures: 8,
  };
}

function createMetroBoard(): TransitBoardConfig {
  return {
    id: "metro-9-michel-ange-molitor",
    title: "Michel-Ange–Molitor",
    city: "Paris",
    line: {
      ref: "line:IDFM:C01389",
      shortName: "9",
      longName: "Métro 9",
      mode: "metro",
      color: "#b6bd00",
      textColor: "#ffffff",
    },
    monitoringPoints: [{ ref: "stop:michel-ange-molitor", label: "Tous quais" }],
    directionGroups: [{
      id: "mairie-de-montreuil",
      label: "Mairie de Montreuil",
      match: {
        monitoringRefs: ["stop:michel-ange-molitor"],
        destinationIncludes: ["Mairie de Montreuil"],
      },
    }],
    schedule: { lineRef: "line:IDFM:C01389", stopAreaRef: "stop:michel-ange-molitor" },
    maxDepartures: 4,
  };
}

function createBusBoard(): TransitBoardConfig {
  return {
    id: "bus-74-la-fourche",
    title: "La Fourche",
    city: "Paris",
    line: {
      ref: "line:IDFM:C01074",
      shortName: "74",
      longName: "Bus 74",
      mode: "bus",
      color: "#6b7280",
      textColor: "#ffffff",
    },
    monitoringPoints: [{ ref: "stop_area:IDFM:bus-74", label: "La Fourche" }],
    directionGroups: [],
    schedule: {
      lineRef: "line:IDFM:C01074",
      stopAreaRef: "stop_area:IDFM:bus-74",
    },
    maxDepartures: 8,
  };
}
