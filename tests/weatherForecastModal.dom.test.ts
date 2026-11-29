import { normalizeNewsPreferences } from "../src/features/transport-news/types";
import { DEFAULT_AUTO_DASHBOARD_DETECTION } from "../src/features/auto-dashboard/detectionSettings";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { AppSettings } from "../src/features/app-settings/appSettings";
import type { WeatherResponse } from "../src/features/weather/types";

const baseSettings: AppSettings = {
  autoDashboardDetection: DEFAULT_AUTO_DASHBOARD_DETECTION,
  verdictPersonalJourneys: [],
  verdictJourneyPreviewEnabled: false,
  version: 2,
  networkConcurrencyMode: "auto",
  language: "fr",
  closedDirectionSummaryMode: "last",
  maxDeparturesPerDirection: "default",
  showPatternMiniMap: true,
  showPatternCityZones: true,
  terminalDirectionsOnly: false,
  hiddenDirectionIdsByBoardId: {},
  wakeLockDuration: "none",
  wakeDeviceOnAlarm: true,
  travelAlarmSafetyMinutes: 2,
  boardTogglesPlacement: "inline",
  placePresetNavigationMode: "dropdown-swipe",
  transportNews: normalizeNewsPreferences(undefined),
  showPlanInNavigation: true,
  showTravelRouteLineIcons: true,
  showUserLocation: true,
  globalMapBasemapContrast: 1.02,
  globalMapBasemapStyle: "voyager",
  globalMapContinuousRendering: true,
  globalMapProgressiveBusRendering: false,
  deckAntialiasing: true,
  realEstateColorTransitions: true,
  nearbyMapShowIsochroneControl: true,
  nearbyMapShowDirectoryControl: true,
  nearbyMapShowBasemapControl: true,
  nearbyMapShowDisplayControl: true,
  nearbyMapShowFullscreenControl: true,
  nearbyMapHighPrecisionNoiseEnabled: true,
  navigationAutoHide: "none",
  reduceMotion: false,
  gtfsLineGeometryEnabled: true,
  pluginViewerMode: "grid",
  plugins: {},
  legacyPluginData: {},
  compactLinePlanMode: "auto",
  patternRoundedCurves: false,
  showInterruptionWalkingTimes: true,
  unifyReplacementBusMarkers: true,
  patternCompactBranchGap: 258,
  patternCompactForkGap: 158,
  patternRealisticMinGapCoefficient: 0.5,
  patternRealisticMaxGapCoefficient: 5,
  richTransferTooltips: true,
  ghostNetworkStructuralOnly: false,
  trafficCalendarImpactScope: "all-impacts",
  trafficInfoDesign: "ratp",
  trafficInfoDefaultScope: "optimized",
  trafficFilterByDashboardBranches: true,
  trafficWarningLookaheadDays: 10,
  fullscreenStationPanelDesign: "all-directions",
  fullscreenStationPanelDarkTheme: false,
  fullscreenPanelKeepScreenOn: true,
  smartTrafficDetection: true,
  smartTrafficModalFormatting: true,
  transferResolverMode: "auto",
  transferBundleBackendCacheEnabled: true,
  transferBundleLocalCacheEnabled: true,
  transferBundleRetentionDays: 15,
  transferBundleRequestConcurrency: 1,
  transferBundleRequestSpacingMs: 0,
  weatherMode: "animated",
  weatherLookaheadMinutes: 1440,
  weatherShowApparentTemperature: true,
  weatherLocationPreset: "paris",
  weatherCustomLocation: {
    label: "Paris",
    latitude: 48.8566,
    longitude: 2.3522,
  },
  weatherTestMode: "off",
};

const weatherResponse: WeatherResponse = {
  generatedAt: "2026-05-28T18:00:00.000Z",
  source: "open-meteo",
  location: baseSettings.weatherCustomLocation,
  condition: {
    kind: "normal",
    label: "Nuageux dans l'ensemble",
    intensity: 1,
    temperatureC: 31,
    apparentTemperatureC: 32,
  },
  forecast: {
    current: {
      time: "2026-05-28T18:00:00.000Z",
      label: "Nuageux dans l'ensemble",
      weatherCode: 3,
      temperatureC: 31,
      humidityPercent: 38,
      precipitationProbabilityPercent: 25,
      windSpeedKmh: 6,
    },
    hourly: [
      {
        time: "2026-05-28T19:00:00.000Z",
        label: "Nuageux",
        weatherCode: 3,
        temperatureC: 31,
        precipitationProbabilityPercent: 25,
        windSpeedKmh: 6,
      },
      {
        time: "2026-05-28T22:00:00.000Z",
        label: "Ciel dégagé",
        weatherCode: 0,
        temperatureC: 24,
        precipitationProbabilityPercent: 10,
        windSpeedKmh: 8,
      },
      {
        time: "2026-05-29T09:00:00.000Z",
        label: "Pluie",
        weatherCode: 61,
        temperatureC: 18,
        precipitationProbabilityPercent: 90,
        windSpeedKmh: 18,
      },
    ],
    daily: [
      {
        date: "2026-05-28T00:00:00.000Z",
        label: "Nuageux",
        weatherCode: 3,
        temperatureMaxC: 33,
        temperatureMinC: 18,
      },
      {
        date: "2026-05-29T00:00:00.000Z",
        label: "Pluie",
        weatherCode: 61,
        temperatureMaxC: 22,
        temperatureMinC: 13,
      },
    ],
  },
};

const versaillesLocation = {
  label: "Versailles",
  latitude: 48.8014,
  longitude: 2.1301,
};

const versaillesWeatherResponse: WeatherResponse = {
  ...weatherResponse,
  generatedAt: "2026-05-28T18:01:00.000Z",
  location: versaillesLocation,
  condition: {
    ...weatherResponse.condition,
    temperatureC: 22,
    apparentTemperatureC: 23,
  },
  forecast: {
    ...weatherResponse.forecast!,
    current: {
      ...weatherResponse.forecast!.current!,
      temperatureC: 22,
      apparentTemperatureC: 23,
    },
  },
};

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.doUnmock("../src/features/app-settings");
});

describe("WeatherForecastModal", () => {
  it("loads and renders forecast sections from the weather API", async () => {
    vi.doMock("../src/features/app-settings", async () => {
      const actual = await import("../src/features/app-settings/appSettings");
      const { ref } = await import("vue");
      const settings = ref(baseSettings);

      return {
        ...actual,
        useAppSettings: () => ({
          settings,
          effectiveMaxDeparturesPerDirection: ref(undefined),
          updateSettings: vi.fn(),
          resetSettings: vi.fn(),
        }),
      };
    });

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => weatherResponse,
    }));
    vi.stubGlobal("fetch", fetchMock);

    const { default: WeatherForecastModal } =
      await import("../src/features/weather/WeatherForecastModal.vue");
    const wrapper = mount(WeatherForecastModal, {
      props: {
        open: true,
      },
    });

    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/weather?"));
    expect(wrapper.text()).toContain("Meteo");
    expect(wrapper.text()).toContain("31°");
    expect(wrapper.text()).toContain("Precipitations");
    expect(wrapper.text()).toContain("Humidite");
    expect(wrapper.text()).toContain("Vent");
    expect(wrapper.text()).toContain("Open-Meteo");
  });

  it("updates the hourly chart when another day is selected", async () => {
    vi.doMock("../src/features/app-settings", async () => {
      const actual = await import("../src/features/app-settings/appSettings");
      const { ref } = await import("vue");
      const settings = ref(baseSettings);

      return {
        ...actual,
        useAppSettings: () => ({
          settings,
          effectiveMaxDeparturesPerDirection: ref(undefined),
          updateSettings: vi.fn(),
          resetSettings: vi.fn(),
        }),
      };
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => weatherResponse,
      })),
    );

    const { default: WeatherForecastModal } =
      await import("../src/features/weather/WeatherForecastModal.vue");
    const wrapper = mount(WeatherForecastModal, {
      props: {
        open: true,
      },
    });

    await flushPromises();
    expect(wrapper.text()).not.toContain("90%");
    await wrapper.findAll(".weather-modal__tabs button")[1].trigger("click");

    const dayButtons = wrapper.findAll(".weather-modal__day");
    await dayButtons[1].trigger("click");

    expect(dayButtons[1].attributes("aria-pressed")).toBe("true");
    expect(wrapper.text()).toContain("90%");
    expect(wrapper.text()).toContain("vendredi 29 mai");
  });

  it("starts a new request and ignores the previous location response", async () => {
    let updateSettings!: (patch: Partial<AppSettings>) => void;
    const pendingRequests: Array<{
      resolve: (response: {
        ok: boolean;
        json: () => Promise<WeatherResponse>;
      }) => void;
      url: string;
    }> = [];

    vi.doMock("../src/features/app-settings", async () => {
      const actual = await import("../src/features/app-settings/appSettings");
      const { ref } = await import("vue");
      const settings = ref(baseSettings);
      updateSettings = (patch) => {
        settings.value = { ...settings.value, ...patch };
      };

      return {
        ...actual,
        useAppSettings: () => ({
          settings,
          effectiveMaxDeparturesPerDirection: ref(undefined),
          updateSettings: vi.fn(),
          resetSettings: vi.fn(),
        }),
      };
    });

    const fetchMock = vi.fn((input: RequestInfo | URL) =>
      new Promise<{
        ok: boolean;
        json: () => Promise<WeatherResponse>;
      }>((resolve) => {
        pendingRequests.push({ resolve, url: String(input) });
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { default: WeatherForecastModal } =
      await import("../src/features/weather/WeatherForecastModal.vue");
    const wrapper = mount(WeatherForecastModal, {
      props: {
        open: true,
      },
    });

    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    updateSettings({
      weatherLocationPreset: "custom",
      weatherCustomLocation: versaillesLocation,
    });
    await nextTick();
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(pendingRequests[1].url).toContain("48.8014");

    pendingRequests[0].resolve({
      ok: true,
      json: async () => weatherResponse,
    });
    await flushPromises();

    expect(wrapper.text()).not.toContain("31°");

    pendingRequests[1].resolve({
      ok: true,
      json: async () => versaillesWeatherResponse,
    });
    await flushPromises();

    expect(wrapper.text()).toContain("Versailles");
    expect(wrapper.text()).toContain("22°");
  });
});
