import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import NeighborhoodJourneyMap from "../src/features/nearby-stations/NeighborhoodJourneyMap.vue";
import type { MappedPreviewJourney } from "../src/features/nearby-stations/neighborhood/journeyPreview";

const mapMock = vi.hoisted(() => ({ fitBounds: vi.fn(), events: {} as Record<string, (event?: unknown) => void> }));

vi.mock("maplibre-gl", () => ({
  setWorkerUrl: vi.fn(),
  LngLatBounds: class {
    points: unknown[] = [];
    extend(point: unknown) { this.points.push(point); return this; }
    toString() { return JSON.stringify(this.points); }
  },
  Map: class {
    sources = new globalThis.Map<string, { setData: ReturnType<typeof vi.fn> }>();
    touchZoomRotate = { disableRotation: vi.fn() };
    constructor() {}
    on(event: string, listener: (event?: unknown) => void) { mapMock.events[event] = listener; }
    getSource(id: string) { return this.sources.get(id); }
    addSource(id: string) { this.sources.set(id, { setData: vi.fn() }); }
    addLayer() {}
    getStyle() { return { layers: [] }; }
    setStyle() {}
    project() { return { x: 100, y: 100 }; }
    fitBounds = mapMock.fitBounds;
    remove() {}
  },
}));
vi.mock("nuxt/app", () => ({ useRuntimeConfig: () => ({ public: { nextMap: {} } }) }));

it("animates the camera when the focused destination changes and sizes the map for focus mode", async () => {
  const from = { lon: 2.31, lat: 48.81 };
  const to = { lon: 2.36, lat: 48.86 };
  const journey: MappedPreviewJourney = {
    row: { id: "chatelet", label: "Châtelet", status: "ready", paths: [], points: [], legs: [], selectedIndex: 0, usesBus: false, summary: undefined },
    destination: to,
  };
  const previousWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const previousHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  const previousMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 720 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 520 });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false }) });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  mapMock.fitBounds.mockClear();
  mapMock.events = {};

  const wrapper = mount(NeighborhoodJourneyMap, { props: { origin: from, journeys: [journey], selectedId: "chatelet", expanded: true } });
  try {
    mapMock.events["style.load"]?.();
    mapMock.fitBounds.mockClear();
    expect(wrapper.get(".journey-map").classes()).toContain("journey-map--expanded");

    await wrapper.setProps({ selectedId: "defense" });

    expect(mapMock.fitBounds).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ duration: 560 }));
  } finally {
    wrapper.unmount();
    vi.unstubAllGlobals();
    if (previousWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", previousWidth);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    if (previousHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", previousHeight);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
    if (previousMatchMedia) Object.defineProperty(window, "matchMedia", previousMatchMedia);
    else Reflect.deleteProperty(window, "matchMedia");
  }
});
