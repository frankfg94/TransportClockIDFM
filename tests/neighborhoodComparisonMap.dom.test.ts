import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { describe, expect, it, vi } from "vitest";
import ComparisonMap from "../src/features/nearby-stations/neighborhood-comparison/ComparisonMap.vue";
import type { ComparisonNeighborhood } from "../src/features/nearby-stations/neighborhood-comparison/types";

const mapMock = vi.hoisted(() => ({
  fail: true,
  events: {} as Record<string, () => void>,
  sources: new Map<string, { setData: ReturnType<typeof vi.fn> }>(),
  deckLayers: vi.fn(),
}));
vi.mock("@deck.gl/mapbox", () => ({ MapboxOverlay: class { setProps = mapMock.deckLayers; } }));
vi.mock("@deck.gl/layers", () => {
  class Layer { constructor(readonly props: unknown) {} }
  return { IconLayer: Layer, ScatterplotLayer: Layer };
});
vi.mock("maplibre-gl", () => ({
  setWorkerUrl: vi.fn(),
  NavigationControl: class {},
  Map: class {
    constructor() { if (mapMock.fail) throw new Error("WebGL2 unavailable"); }
    getCanvas() { return { getContext: () => ({}) }; }
    isStyleLoaded() { return false; }
    on(event: string, listener: () => void) { mapMock.events[event] = listener; }
    getSource(id: string) { return mapMock.sources.get(id); }
    addSource(id: string) { mapMock.sources.set(id, { setData: vi.fn() }); }
    addLayer() {}
    addControl() {}
    removeControl() {}
    hasImage() { return true; }
    project() { return { x: 0, y: 0 }; }
    fitBounds() {}
    remove() {}
  },
}));
vi.mock("nuxt/app", () => ({ useRuntimeConfig: () => ({ public: { nextMap: {} } }) }));

describe("comparison map fallback", () => {
  it("exposes an explicit map-unavailable status when WebGL2 cannot initialize", async () => {
    mapMock.fail = true;
    const wrapper = mount(ComparisonMap, { props: { neighborhoods: [] } });
    await nextTick();
    expect(wrapper.get("[data-testid=comparison-map]").attributes("data-status")).toBe("unsupported");
    expect(wrapper.get("[role=status]").text()).toMatch(/WebGL2/);
    wrapper.unmount();
  });

  it("installs polygons when the style is parsed and keeps fast selections during tile loading", async () => {
    mapMock.fail = false; mapMock.events = {}; mapMock.sources.clear();
    const neighborhood = (code: string, x: number): ComparisonNeighborhood => ({
      id: code, codeIris: code, communeCode: "92001", communeName: "Fixture", departmentCode: "92", name: code, type: "H", centroid: [x + .5, .5], areaM2: 1,
      geometry: { type: "Polygon", coordinates: [[[x, 0], [x + 1, 0], [x + 1, 1], [x, 1], [x, 0]]] }, green: { status: "unavailable" },
    });
    const wrapper = mount(ComparisonMap, { props: { neighborhoods: [neighborhood("a", 0), neighborhood("b", 1)], selectedCode: "a" } });
    mapMock.events["style.load"]!();
    await nextTick();
    expect(wrapper.get("[data-testid=comparison-map]").attributes("data-status")).toBe("ready");
    const source = mapMock.sources.get("comparison-neighborhoods")!;
    await wrapper.setProps({ selectedCode: "b" });
    expect(source.setData).toHaveBeenLastCalledWith(expect.objectContaining({ features: [expect.objectContaining({ properties: expect.objectContaining({ code: "a", selected: false }) }), expect.objectContaining({ properties: expect.objectContaining({ code: "b", selected: true }) })] }));
    wrapper.unmount();
  });

  it("shows only positive mode counts and selects the neighborhood from its badge", async () => {
    mapMock.fail = false; mapMock.events = {}; mapMock.sources.clear();
    const neighborhood: ComparisonNeighborhood = {
      id: "a", codeIris: "a", communeCode: "92001", communeName: "Fixture", departmentCode: "92",
      name: "Centre", type: "H", centroid: [0, 0], areaM2: 1,
      geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, green: { status: "unavailable" },
    };
    const wrapper = mount(ComparisonMap, { props: { neighborhoods: [neighborhood], transportBadges: new Map([
      ["a", [{ mode: "METRO", count: 2, label: "Métro" }, { mode: "BUS", count: 0, label: "Bus" }] as const],
    ]) } });
    mapMock.events["style.load"]!();
    await nextTick();
    const badge = wrapper.get("button[aria-label='Centre · Métro 2']");
    expect(badge.text()).not.toContain("0");
    await badge.trigger("click");
    expect(wrapper.emitted("select")).toEqual([["a"]]);
    await wrapper.setProps({ selectedCode: "a" });
    expect(badge.attributes("aria-pressed")).toBe("true");
    wrapper.unmount();
  });

  it("hands all economic points to Deck without reprojecting them on camera moves", async () => {
    mapMock.fail = false; mapMock.events = {}; mapMock.sources.clear();
    const point = { id: "shop", code: "a", name: "Commerce", lon: 2.3, lat: 48.8, icon: "shopping-bag", category: "shop" } as const;
    const overlapping = { ...point, id: "shop-2" };
    const wrapper = mount(ComparisonMap, { props: { neighborhoods: [], placePoints: [point, overlapping] } });
    mapMock.events["style.load"]!();
    expect(mapMock.deckLayers).toHaveBeenLastCalledWith({
      layers: expect.arrayContaining([expect.objectContaining({
        props: expect.objectContaining({ id: "comparison-place-icons", data: [point, overlapping] }),
      })]),
    });
    expect(mapMock.events.move).toBeUndefined();
    await wrapper.setProps({ placePoints: [] });
    expect(mapMock.deckLayers).toHaveBeenLastCalledWith({
      layers: expect.arrayContaining([expect.objectContaining({
        props: expect.objectContaining({ id: "comparison-place-icons", data: [] }),
      })]),
    });
    wrapper.unmount();
  });
});
