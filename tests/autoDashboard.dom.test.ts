import { mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { GEODESIC_EARTH_RADIUS_METERS } from "../src/services/distance";
import type { UserGeolocationCoordinates } from "../src/services/userGeolocationRuntime";

const mocks = vi.hoisted(() => ({
  ask: vi.fn(), refresh: vi.fn(), scan: vi.fn(), cancel: vi.fn(), routes: vi.fn(),
  stations: vi.fn(), directions: vi.fn(), departures: vi.fn(),
}));
const coordinates = ref<UserGeolocationCoordinates>();
const authorized = ref(false);
const permission = ref("prompt");
const locating = ref(false);
const stations = ref<any[]>([]);
const scanError = ref();
vi.mock("../src/composables/useUserGeolocation", () => ({
  useUserGeolocation: () => ({
    coordinates, isAuthorized: authorized, permissionState: permission,
    isLoading: locating, error: ref(), askGeolocation: mocks.ask, refresh: mocks.refresh,
  }),
}));
vi.mock("../src/features/nearby-stations/useNearbyStations", () => ({
  useNearbyStations: () => ({
    radius: ref(0), clusterGroupingDistanceMeters: ref(0), stations,
    error: scanError, selectPlace: mocks.scan, cancelStationScan: mocks.cancel,
  }),
}));
vi.mock("../src/services/nearbyWalkingRoutes", () => ({ getNearbyWalkingRouteMatrix: mocks.routes }));
vi.mock("../src/services/idfm", () => ({
  searchLineStations: mocks.stations, fetchDirectionGroupsForStation: mocks.directions,
  fetchBoardDepartures: mocks.departures,
}));
vi.mock("../src/i18n", () => ({ useI18n: () => ({
  t: (key: string, params?: { meters?: string; minutes?: string }) => params?.minutes
    ? `${key} ${params.meters}m ${params.minutes}min` : key,
  n: (value: number) => String(value),
}) }));
import AutoDashboard from "../src/features/auto-dashboard/AutoDashboard.vue";
import { DEFAULT_AUTO_DASHBOARD_DETECTION } from "../src/features/auto-dashboard/detectionSettings";

function position(northMeters = 0, accuracy = 10, timestamp = Date.now()): UserGeolocationCoordinates {
  return {
    latitude: 48 + northMeters / GEODESIC_EARTH_RADIUS_METERS * 180 / Math.PI,
    longitude: 2, accuracy, timestamp, altitude: null, altitudeAccuracy: null, heading: null, speed: null,
  };
}
function entry(id: string, lat: number, mode = "BUS") {
  return { lines: [{ id: `line-${id}`, mode, code: id, label: id, color: "#000", textColor: "#fff" }],
    memberStations: [{ id, lat, lon: 2, name: id, rawRefs: ["station:FR::Quay:50221140:FR1"], lineIds: [`line-${id}`] }] };
}
function route(id: string, seconds = 300) {
  return { id, durationSeconds: seconds, distanceMeters: 200, provider: "openrouteservice",
    coordinates: [{ lat: 48, lon: 2 }, { lat: 48.001, lon: 2 }] };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
async function settle() {
  for (let i = 0; i < 24; i++) await Promise.resolve();
  await nextTick();
}
let wrapper: VueWrapper | undefined;
function dashboard() {
  const mounted = mount(AutoDashboard, { global: { stubs: {
    TransitBoard: { name: "TransitBoard", props: ["board"], template: '<article><slot name="station-details" /></article>' },
  } } });
  wrapper = mounted;
  return mounted;
}
function titles(mounted: VueWrapper) {
  return mounted.findAllComponents({ name: "TransitBoard" }).map((board) => board.props("board").title);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
  vi.resetAllMocks();
  coordinates.value = undefined;
  authorized.value = false;
  permission.value = "granted";
  locating.value = false;
  scanError.value = undefined;
  stations.value = [entry("a", 48.001)];
  mocks.ask.mockImplementation(async () => {
    permission.value = "granted";
    authorized.value = true;
    coordinates.value = position();
    return true;
  });
  mocks.scan.mockResolvedValue(undefined);
  mocks.routes.mockImplementation(async (_origin, destinations) => destinations.map(({ id }: { id: string }) => route(id)));
  mocks.stations.mockImplementation(async (line: { id: string }) => stations.value
    .flatMap((entry) => entry.memberStations)
    .filter((station) => station.lineIds.includes(line.id))
    .map((station) => ({
      label: station.name, lat: station.lat, lon: station.lon,
      id: `stop_area:IDFM:${station.id}`,
      monitoringRef: `STIF:StopArea:SP:${station.id}:`,
      scheduleStopAreaRef: `stop_area:IDFM:${station.id}`,
    })));
  mocks.directions.mockResolvedValue([]);
  mocks.departures.mockResolvedValue({ departures: [], directionGroups: [] });
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe("AUTO dashboard", () => {
  it("starts as soon as a recent accurate fix is available and uses official references", async () => {
    const mounted = dashboard();
    await settle();
    expect(mocks.ask).toHaveBeenCalledOnce();
    expect(mocks.scan).toHaveBeenCalledOnce();
    expect(mocks.routes).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), "ors-only", { persistentCache: false });
    expect(titles(mounted)).toEqual(["a"]);
    expect(mocks.departures).toHaveBeenCalledWith(expect.objectContaining({
      line: expect.objectContaining({ ref: "STIF:Line::line-a:" }),
      schedule: { lineRef: "line-a", stopAreaRef: "stop_area:IDFM:a" },
      monitoringPoints: [expect.objectContaining({ ref: "STIF:StopArea:SP:a:" })],
    }), expect.anything());
    expect(mounted.text()).toContain("autoDashboard.walkingDistance 200m 5min");
    await mounted.get(".auto-dashboard__status-actions button").trigger("click");
    expect(mounted.emitted("back")).toHaveLength(1);
  });

  it("waits for permission and distinguishes acquisition, scanning, denial and empty results", async () => {
    permission.value = "prompt";
    mocks.ask.mockImplementationOnce(async () => { locating.value = true; return true; });
    const mounted = dashboard();
    expect(mocks.ask).not.toHaveBeenCalled();
    await mounted.get(".auto-dashboard__status-actions button").trigger("click");
    expect(mounted.text()).toContain("autoDashboard.permissionLoading");
    expect(mounted.find(".auto-dashboard__radar").exists()).toBe(true);
    permission.value = "granted";
    authorized.value = true;
    await settle();
    expect(mounted.text()).toContain("autoDashboard.positionLoading");
    const loading = deferred<void>();
    mocks.scan.mockReturnValueOnce(loading.promise);
    stations.value = [];
    coordinates.value = position();
    locating.value = false;
    await settle();
    expect(mounted.text()).toContain("autoDashboard.loading");
    expect(mounted.text()).not.toContain("autoDashboard.empty");
    expect(mounted.find(".auto-dashboard__radar-fix").exists()).toBe(true);
    loading.resolve();
    await settle();
    expect(mounted.text()).toContain("autoDashboard.empty");
    expect(mounted.text()).toContain("autoDashboard.widenSearch");
    permission.value = "denied";
    authorized.value = false;
    await settle();
    expect(mounted.text()).toContain("autoDashboard.denied");
    expect(mounted.find(".auto-dashboard__radar").exists()).toBe(false);
  });

  it("refreshes departures while stationary, on visibility, and without a fresh fix", async () => {
    const mounted = dashboard();
    await settle();
    coordinates.value = position(0);
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    await vi.advanceTimersByTimeAsync(120_001);
    expect(mocks.scan).toHaveBeenCalledOnce();
    expect(mocks.departures).toHaveBeenCalledTimes(4);
    expect(titles(mounted)).toEqual(["a"]);
    expect(mounted.text()).toContain("autoDashboard.walkingUnavailable");
  });

  it("updates the walking estimate below 100 m and scans on crossing the inclusive threshold", async () => {
    const mounted = dashboard();
    await settle();
    coordinates.value = position(99.9);
    await settle();
    expect(mocks.scan).toHaveBeenCalledOnce();
    expect(mounted.text()).toContain("autoDashboard.estimatedWalkingDistance");
    coordinates.value = position(100.000001);
    await settle();
    expect(mocks.scan).toHaveBeenCalledTimes(2);
    coordinates.value = position(199.9);
    await settle();
    expect(mocks.scan).toHaveBeenCalledTimes(2);
  });

  it("rejects old and coarse fixes and ignores a late fix that would move the origin backwards", async () => {
    mocks.ask.mockImplementationOnce(async () => {
      authorized.value = true;
      coordinates.value = position(0, 130);
      return true;
    });
    dashboard();
    await settle();
    const now = Date.now();
    coordinates.value = position(0, 10, now - 60_000);
    await settle();
    expect(mocks.scan).not.toHaveBeenCalled();
    coordinates.value = position(0, 90, now);
    await settle();
    expect(mocks.scan).toHaveBeenCalledOnce();
    coordinates.value = position(120, 90, now);
    await settle();
    expect(mocks.scan).toHaveBeenCalledOnce();
    coordinates.value = position(400, 5, now - 1000);
    await settle();
    expect(mocks.scan).toHaveBeenCalledOnce();
  });

  it("discards superseded results and scans the latest fix after rapid movement", async () => {
    const oldRoutes = deferred<unknown[]>();
    mocks.routes.mockReturnValueOnce(oldRoutes.promise);
    const mounted = dashboard();
    await settle();
    expect(mocks.routes).toHaveBeenCalledOnce();
    coordinates.value = position(200);
    await settle();
    coordinates.value = position(500);
    await settle();
    coordinates.value = position(1000);
    await settle();
    expect(mocks.scan).toHaveBeenCalledOnce();
    stations.value = [entry("b", position(1050).latitude)];
    oldRoutes.resolve([route("a")]);
    await settle();
    expect(mocks.scan).toHaveBeenCalledTimes(2);
    expect(mocks.scan.mock.lastCall?.[0].lat).toBe(position(1000).latitude);
    expect(titles(mounted)).toEqual(["b"]);
  });

  it("publishes a ready card while another stop's directions are pending", async () => {
    const slower = deferred<[]>();
    mocks.directions.mockImplementation((line) => line.id === "line-b" ? slower.promise : Promise.resolve([]));
    stations.value.push(entry("b", 48.002));
    const mounted = dashboard();
    await settle();
    expect(titles(mounted)).toEqual(["a"]);
    expect(mounted.find(".auto-dashboard__radar").exists()).toBe(false);
    expect(mounted.text()).toContain("autoDashboard.loading");
    slower.resolve([]);
    await settle();
    expect(titles(mounted)).toEqual(["a", "b"]);
  });

  it("forces a real scan at the same position and applies changed settings immediately", async () => {
    const mounted = dashboard();
    await settle();
    await mounted.get('[aria-label="autoDashboard.refresh"]').trigger("click");
    await settle();
    expect(mocks.scan).toHaveBeenCalledTimes(2);
    expect(mocks.routes).toHaveBeenCalledTimes(2);
    const updated = { ...DEFAULT_AUTO_DASHBOARD_DETECTION, radiusMeters: 3000,
      walkingMinutes: { ...DEFAULT_AUTO_DASHBOARD_DETECTION.walkingMinutes, BUS: 4 } };
    await mounted.setProps({ detection: updated });
    await settle();
    expect(mocks.scan).toHaveBeenCalledTimes(3);
    expect(titles(mounted)).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_001);
    expect(mocks.scan).toHaveBeenCalledTimes(3);
  });
});
