import { PARK_WALKING_RULE } from "./neighborhood/criteria/greenSpaceFactRules";
import { HOSPITAL_ACCESS_RULE } from "./neighborhood/criteria/hospitalAccessRules";
import { loadParkWalkingProfile } from "./parkWalkingProfileClient";
import { loadRemarkableGardens, mappedGardenEntrances, matchRemarkableGarden, remarkableGardenEntrance } from "./remarkableGardens";
import { greenSpaceIdentity } from "../../../shared/greenSpaceIdentity";
import { getGreenSpaceMapData, greenParkSubsiteId, greenParkSubsiteMap, greenSpaceTransitTarget } from "./greenSpaceMapData";
import { probeGreenSpaceTransit } from "./useGreenSpaceTransit";
import { routeToGreenSpace, routeToMainWoodland } from "./greenSpaceWalking";
import { computed, onBeforeUnmount, readonly, ref, shallowReadonly, shallowRef, watch } from "vue";
import { createNearbyDataProviders } from "../../services/nearbyDataProviders";
import { fetchGtfsLineFrequency } from "../../services/lineFrequency";
import { fetchLineTopology } from "../../services/lineTopology";
import type { LineTopology } from "../../../server/services/topology/types";
import { runNetworkTask } from "../../services/networkScheduler";
import { NEIGHBORHOOD_TRANSPORT_TIMEOUT_MS } from "../../../shared/gtfs/neighborhoodTimeout";
import { beginVerdictDebugTask } from "../../services/verdictDebugTimeline";
import type { GtfsLineFrequencyResponse } from "../../types/lineFrequency";
import { useLineFrequencyTimetable, type UseLineFrequencyTimetableOptions } from "../line-map/useLineFrequencyTimetable";
import type { GeocoderPoint } from "../transport-map/contracts/geocoder";
import type { GlobalMapMode, GlobalMapStation } from "../transport-map/contracts/manifest";
import type { TransportMapNetwork } from "../transport-map/contracts/network";
import type {
  NearbyHeavyTransportCandidate,
  NearbyJourney,
  NearbyJourneyRequest,
  TravelRoutesProvider,
} from "./nearbyHeavyTransports";
import { isNearbyJourneyTransitSection } from "./nearbyJourneyTiming";
import { getOfficialStationReference, normalizeStationName } from "./neighborhoodStationReferences";
import { createFutureGpeProjectFilter, reconcileFutureGpeVerdict } from "./futureGpeProjects";
import type { TravelRouteProbe } from "./useTravelRoutes";
import type { NearbyPlace, PlacesProvider } from "./nearbyPlaces";
import {
  MAJOR_SHOPPING_CENTRE_ACCESS_RULES,
  MAJOR_SHOPPING_CENTRE_DETECTION_RULES,
  type NeighborhoodShoppingCentreAccess,
} from "./neighborhood/shoppingCentres";
import type { NearbySupermarketFootprint } from "./neighborhood/supermarkets";
import {
  fetchNearbyShoppingCentres,
  fetchNearbySupermarketFootprints,
} from "../../services/places/nearbyShoppingCentres";
import { getNearbyWalkingRouteMatrix } from "../../services/nearbyWalkingRoutes";
import type { NearbyWalkingRoutingPolicy } from "./nearbyWalkingRoutes";
import { placeDistanceMeters } from "../../services/places/compiledPlaces";
import { loadNearbyGreenSpaceFootprints, type NearbyGreenSpaceFootprint } from "../../services/places/greenSpaceFootprints";
import {
  NEARBY_DIRECTORY_MAX_RADIUS_METERS,
} from "./nearbyPlacePresentation";
import {
  getNearbyNightJourneyDateTime,
  NEARBY_HEAVY_TRANSPORT_MODES,
  resolveNearbyJourneyDateTime,
  type NearbyJourneyDateTimeSource,
} from "./nearbyHeavyTransports";
import {
  DEFAULT_NEIGHBORHOOD_DAY_DEPARTURE_TIME,
  DEFAULT_NEIGHBORHOOD_NIGHT_DEPARTURE_TIME,
} from "./neighborhood/departureTimes";
import type { NearbyStationEntry } from "./nearbyStations";
import { JOURNEY_REFERENCE_BENCHMARKS, resolveReferenceBenchmarkDestinations } from "./neighborhood/verdict-transport-facts/benchmarkDestinations";
import { buildTransportFactsContext } from "./neighborhood/verdict-transport-facts/context";
import { selectEveningServiceTargets, type EveningServiceObservation } from "./neighborhood/verdict-transport-facts/eveningServices";
import type { fetchNeighborhoodGtfsEveningService } from "../../services/travelRoutes/browserNeighborhoodTimetable";
import {
  aggregateNeighborhoodScore,
  buildNeighborhoodCategories,
  buildNeighborhoodScore,
  NEIGHBORHOOD_CATEGORY_IDS,
  type NeighborhoodCategoryId,
  type NeighborhoodCategoryResult,
  type NeighborhoodGreenSpaceJourney,
  type NeighborhoodJourneyBenchmark,
  type NeighborhoodScoreInput,
  type NeighborhoodScoreResult,
  type NeighborhoodWalkingMetrics,
} from "./neighborhood";
import {
  NEIGHBORHOOD_CRITERION_REGISTRY,
  type NeighborhoodCriterionState,
  type NeighborhoodCriterionStatus,
  type NeighborhoodDatasetStatus,
} from "./neighborhood/criterionRegistry";
import type { NearbyNeighborhoodScoreSnapshot } from "./nearbyNeighborhoodScoreSnapshot";
import {
  fetchNeighborhoodVerdict,
  type PublicGreenSpaceAccess,
  type PublicNeighborhoodVerdict,
} from "./neighborhoodVerdictApi";
import type { PublicServiceQuality } from "./serviceQualityApi";
import { loadNoctilienAccess } from "./noctilienAccess";
import { assertNeighborhoodTimetableAvailable, NeighborhoodGtfsCoverageError } from "./neighborhoodJourneys";
import { analyzeCinemas, analyzeFoodMarkets, analyzeFoodMarketTransit, loadFoodMarketCandidates, type VenueAnalysis } from "./neighborhood/venueAccess";
import type { FoodMarketAccess, FoodMarketTransit } from "./neighborhood/criteria/foodMarkets";
import type { CinemaAccess } from "./neighborhood/criteria/cinemas";
import { PASSENGER_SATISFACTION_SOURCE, type PassengerSatisfactionObservation } from "../../../shared/passengerSatisfaction";
import type { fetchPassengerSatisfaction } from "./passengerSatisfactionApi";

type ReadonlyValue<T> = { readonly value: T };

interface ShoppingCentreLoadResult {
  centres: NeighborhoodShoppingCentreAccess[];
}

export type NeighborhoodScoreErrorSource = "verdict" | "places" | "routes" | "timetables" | "satisfaction";

export interface UseNearbyNeighborhoodScoreOptions {
  personalJourneys?: ReadonlyValue<readonly import("./neighborhood/personalJourneys").PersonalJourneyResult[]>;
  journeySource?: "gtfs";
  gtfsVersion?: ReadonlyValue<string>;
  calendarReady?: ReadonlyValue<boolean>;
  timetableDate?: ReadonlyValue<string>;
  walkingPolicy?: NearbyWalkingRoutingPolicy;
  documentaryFirst?: boolean;
  origin: ReadonlyValue<GeocoderPoint | undefined>;
  stations: ReadonlyValue<NearbyStationEntry[]>;
  network: ReadonlyValue<TransportMapNetwork | undefined>;
  /** Optional theoretical departure datetime used by route probes. */
  journeyDateTime?: NearbyJourneyDateTimeSource;
  journeyDepartureTime?: ReadonlyValue<string>;
  /** The same probe exposed by useTravelRoutes, shared by every benchmark. */
  journeyProbe?: TravelRouteProbe;
  /** Optional theoretical departure datetime used for the Noctilien probe. */
  nightJourneyDateTime?: NearbyJourneyDateTimeSource;
  nightDepartureTime?: ReadonlyValue<string>;
  stationsLoading?: ReadonlyValue<boolean>;
  walkingRoutesLoading?: ReadonlyValue<boolean>;
  serviceQualityLoading?: ReadonlyValue<boolean>;
  failedCriteria?: ReadonlyValue<readonly NeighborhoodCategoryId[]>;
  walkingRoutes?: ReadonlyValue<Record<string, NeighborhoodWalkingMetrics | undefined>>;
  heavyCandidates?: ReadonlyValue<NearbyHeavyTransportCandidate[]>;
  /** Provisional access facts, kept separate from timetable request targets. */
  heavyCandidatesPreview?: ReadonlyValue<NearbyHeavyTransportCandidate[] | undefined>;
  heavyCandidatesLoading?: ReadonlyValue<boolean>;
  heavyCandidatesError?: ReadonlyValue<string | undefined>;
  placesProvider?: PlacesProvider;
  travelRoutesProvider?: TravelRoutesProvider;
  fetchFrequency?: typeof fetchGtfsLineFrequency;
  fetchTopology?: typeof fetchLineTopology;
  fetchEveningService?: typeof fetchNeighborhoodGtfsEveningService;
  fetchNightAccess?: typeof loadNoctilienAccess;
  fetchLastService?: UseLineFrequencyTimetableOptions["fetchLastService"];
  serviceQuality?: ReadonlyValue<PublicServiceQuality | undefined>;
  fetchPassengerSatisfaction?: typeof fetchPassengerSatisfaction;
  initialSnapshot?: NearbyNeighborhoodScoreSnapshot;
}

export function useNearbyNeighborhoodScore(options: UseNearbyNeighborhoodScoreOptions) {
  const defaultProviders = createNearbyDataProviders();
  const placesProvider = options.placesProvider ?? defaultProviders.places;
  const travelRoutesProvider = options.travelRoutesProvider ?? defaultProviders.travelRoutes;
  const fetchFrequency = options.fetchFrequency ?? fetchGtfsLineFrequency;
  const fetchTopology = options.fetchTopology ?? fetchLineTopology;
  const createTimetable = () => useLineFrequencyTimetable({
    fetchFrequency: async (lineId, requestOptions) => {
      const profile = await fetchFrequency(lineId, { ...requestOptions, serviceDate: options.timetableDate?.value });
      assertNeighborhoodTimetableAvailable(profile.status, profile.serviceDate);
      return profile;
    },
    fetchLastService: options.fetchLastService,
  });
  let frequencyTimetable = createTimetable();
  let currentVersion = options.gtfsVersion?.value;
  let currentTimetableDate = options.timetableDate?.value;
  const defaultNightJourneyDateTime = getNearbyNightJourneyDateTime();
  const places = ref<NearbyPlace[]>([]);
  const placesLoaded = ref(false);
  const shoppingCentres = ref<NeighborhoodShoppingCentreAccess[]>([]);
  const shoppingCentresLoaded = ref(false);
  const shoppingCentresJourneyDateTime = ref<string | undefined>();
  const foodMarkets = shallowRef<VenueAnalysis<FoodMarketAccess>>();
  const marketTransit = shallowRef<{ datetime: string; items: FoodMarketTransit[] }>();
  const cinemas = shallowRef<VenueAnalysis<CinemaAccess>>();
  let cinemaDate: string | undefined;
  let greenSpaceController: AbortController | undefined;
  let preferredGreenSpace: string | undefined;
  let greenSpaceLoadToken = 0;
  let venuesController: AbortController | undefined;
  const datasetDurations = new Map<string, number>();
  let satisfactionController: AbortController | undefined;
  let satisfactionRequest: Promise<PassengerSatisfactionObservation[]> | undefined;
  const satisfactionObservations = shallowRef<PassengerSatisfactionObservation[]>();
  const supermarketFootprints = ref<NearbySupermarketFootprint[]>([]);
  const supermarketFootprintsLoaded = ref(false);
  const walkingRoutes = ref<Record<string, NeighborhoodWalkingMetrics | undefined>>({});
  const heavyCandidates = ref<NearbyHeavyTransportCandidate[]>([]);
  const chateletJourneys = ref<NearbyJourney[]>([]);
  const chateletJourneyStatus = ref<"loading" | "ready" | "unavailable">();
  const journeyBenchmarks = ref<NeighborhoodJourneyBenchmark[]>([]);
  const benchmarkRun = shallowRef<{ token: number; origin: GeocoderPoint; destinations: JourneyBenchmarkDestination[] }>();
  const greenSpaceJourneys = shallowRef<NeighborhoodGreenSpaceJourney[]>([]);
  const greenSpaceSubsites = shallowRef(new Map<string, NonNullable<import("../../../shared/natureInCity").GreeneryMapData["subsites"]>>());
  const greenSpaceSiteBoundaries = shallowRef(new Map<string, import("../../../shared/natureInCity").GreenBoundary>());
  const greenSpaceFootprints = shallowRef<NearbyGreenSpaceFootprint[]>();
  const noctilienJourneys = ref<NearbyJourney[]>([]);
  let noctilienController: AbortController | undefined;
  const frequencyProfiles = shallowRef(new Map<string, GtfsLineFrequencyResponse | undefined>());
  const lineTopologies = shallowRef(new Map<string, LineTopology | undefined>());
  const lastServiceByLine = shallowRef(new Map<string, Awaited<ReturnType<typeof frequencyTimetable.getLastService>>>());
  const eveningResults = shallowRef(new Map<string, Awaited<ReturnType<typeof fetchNeighborhoodGtfsEveningService>>>());
  const eveningRequests = new Map<string, AbortController>();
  const hospitalJourneys = ref<Record<string, NearbyJourney[] | undefined>>({});
  const hospitalPlaces = shallowRef<NearbyPlace[]>();
  let hospitalResultKey: string | undefined;
  let hospitalResultsComplete = false;
  let hospitalDiscoveryController: AbortController | undefined;
  const backendVerdict = shallowRef<PublicNeighborhoodVerdict>();
  const isFutureGpeProject = computed(() => createFutureGpeProjectFilter(options.network.value));
  const effectiveBackendVerdict = computed(() => reconcileFutureGpeVerdict(backendVerdict.value, isFutureGpeProject.value));
  const backendVerdictReady = ref(false);
  const result = ref<NeighborhoodScoreResult>(buildNeighborhoodScore({
    places: [],
    placesLoaded: false,
    stations: [],
    stationsLoaded: false,
  }));
  const isLoading = ref(false);
  const error = ref<Error>();
  const errorSource = ref<NeighborhoodScoreErrorSource>();
  const updatedAt = ref(Date.now());

  const placesResults = new Map<string, NearbyPlace[]>();
  const placeRequests = new Map<string, { controller: AbortController; promise: Promise<NearbyPlace[]> }>();
  const shoppingCentreResults = new Map<string, ShoppingCentreLoadResult>();
  const shoppingCentreRequests = new Map<string, { controller: AbortController; promise: Promise<ShoppingCentreLoadResult> }>();
  const supermarketFootprintResults = new Map<string, NearbySupermarketFootprint[]>();
  const supermarketFootprintRequests = new Map<string, { controller: AbortController; promise: Promise<NearbySupermarketFootprint[]> }>();
  const journeyResults = new Map<string, NearbyJourney[]>();
  const journeyRequests = new Map<string, { controller: AbortController; promise: Promise<NearbyJourney[]> }>();
  const frequencyResults = new Map<string, GtfsLineFrequencyResponse>();
  const topologyResults = new Map<string, LineTopology | undefined>();
  const topologyRequests = new Map<string, { controller: AbortController; promise: Promise<LineTopology | undefined> }>();
  const frequencyRequests = new Map<string, { controller: AbortController; promise: Promise<GtfsLineFrequencyResponse> }>();
  const lastServiceResults = new Map<string, Awaited<ReturnType<typeof frequencyTimetable.getLastService>>>();
  const lastServiceRequests = new Map<string, { controller: AbortController; promise: Promise<Awaited<ReturnType<typeof frequencyTimetable.getLastService>>> }>();
  const verdictResults = new Map<string, PublicNeighborhoodVerdict>();
  const verdictRequests = new Map<string, { controller: AbortController; promise: Promise<PublicNeighborhoodVerdict> }>();
  const pendingTasks = new Set<string>();
  const taskPromises = new Map<string, Promise<void>>();
  let activeTimetableTasks = new Set<string>();
  let activeOriginKey = "";
  let requestToken = 0;
  let refreshQueued = false;
  let recomputeQueued = false;
  let disposed = false;
  const localCategories = new Map<NeighborhoodCategoryId, NeighborhoodCategoryResult>();
  const dirtyCriteria = new Set<NeighborhoodCategoryId>(NEIGHBORHOOD_CATEGORY_IDS);
  const activeCriteriaTasks = new Map<string, readonly NeighborhoodCategoryId[]>();
  const taskErrors = new Map<string, {
    categories: readonly NeighborhoodCategoryId[];
    cause: Error;
    source?: NeighborhoodScoreErrorSource;
    report: boolean;
    retry?: () => Promise<void>;
  }>();
  const criterionRevision = ref(0);
  const requestScheduler = createNeighborhoodRequestScheduler(6);
  // Timetables can load a complete regional line. Do not overlap those large
  // requests, or let them compete with the first documentary response.
  const timetableRequestScheduler = createNeighborhoodRequestScheduler(1, NEIGHBORHOOD_TRANSPORT_TIMEOUT_MS);
  const PLACES_CRITERIA: readonly NeighborhoodCategoryId[] = ["daily-life", "nature-leisure", "health", "education"];
  const ROUTE_CRITERIA: readonly NeighborhoodCategoryId[] = ["nature-leisure", "health", "transport"];

  const effectiveWalkingRoutes = computed(() => ({ ...walkingRoutes.value, ...options.walkingRoutes?.value }));
  const eveningTargets = computed(() => options.fetchEveningService && options.heavyCandidatesLoading?.value !== true
    ? selectEveningServiceTargets({
      stations: options.stations.value, stationsLoaded: true, places: [], placesLoaded: false,
      heavyCandidates: options.heavyCandidates?.value ?? heavyCandidates.value, lineTopologies: lineTopologies.value,
    }) : []);
  const eveningServices = computed<EveningServiceObservation[]>(() => {
    criterionRevision.value;
    return eveningTargets.value.map(target => {
      const service = eveningResults.value.get(target.key);
      return { ...target, service,
        status: service ? "ready" : taskErrors.has(`evening-service:${target.key}`) ? "error" : "loading" };
    });
  });

  function currentScoreInput(): NeighborhoodScoreInput {
    const currentNetwork = options.network.value;
    const stationsLoading = options.stationsLoading?.value ?? false;
    const currentHeavyCandidates = options.heavyCandidatesPreview?.value
      ?? options.heavyCandidates?.value ?? heavyCandidates.value;
    const stationsLoaded = Boolean(currentNetwork)
      || (!stationsLoading && activeOriginKey !== "" && options.stations.value.length > 0);
    return {
      personalJourneys: options.personalJourneys?.value,
      places: places.value,
      placesLoaded: placesLoaded.value,
      shoppingCentres: shoppingCentres.value,
      shoppingCentresLoaded: shoppingCentresLoaded.value,
      foodMarkets: foodMarkets.value?.items,
      marketTransit: marketTransit.value?.items,
      cinemas: cinemas.value?.items,
      supermarketFootprints: supermarketFootprints.value,
      walkingRoutes: effectiveWalkingRoutes.value,
      stations: options.stations.value,
      stationsLoaded,
      heavyCandidates: currentHeavyCandidates,
      heavyCandidatesLoading: options.heavyCandidatesLoading?.value,
      chateletJourneys: chateletJourneys.value,
      chateletJourneyStatus: chateletJourneyStatus.value,
      journeyBenchmarks: journeyBenchmarks.value,
      journeyBenchmarksLoading: [...pendingTasks].some((taskId) => taskId.startsWith("journey:")),
      journeyDepartureTime: options.journeyDepartureTime?.value ?? DEFAULT_NEIGHBORHOOD_DAY_DEPARTURE_TIME,
      greenSpaceJourneys: greenSpaceJourneys.value,
      greenSpaceSiteBoundaries: greenSpaceSiteBoundaries.value,
      greenSpaceSubsites: greenSpaceSubsites.value,
      greenSpaceFootprints: greenSpaceFootprints.value,
      noctilienJourneys: noctilienJourneys.value,
      noctilienDepartureTime: options.nightDepartureTime?.value ?? DEFAULT_NEIGHBORHOOD_NIGHT_DEPARTURE_TIME,
      frequencyProfiles: frequencyProfiles.value,
      lineTopologies: lineTopologies.value,
      lastServiceByLine: lastServiceByLine.value,
      eveningServices: eveningServices.value,
      hospitalJourneys: hospitalJourneys.value,
      hospitalPlaces: hospitalPlaces.value,
      serviceQuality: options.serviceQuality?.value,
      passengerSatisfaction: options.fetchPassengerSatisfaction && {
        observations: satisfactionObservations.value,
        state: taskErrors.has("passenger-satisfaction") ? "error"
          : !satisfactionObservations.value || stationsLoading ? "loading" : undefined,
        accessIncomplete: Boolean(options.heavyCandidatesError?.value),
      },
      generatedAt: updatedAt.value,
      backendVerdict: effectiveBackendVerdict.value,
    };
  }

  function recompute(): void {
    const input = currentScoreInput();
    const categories = buildNeighborhoodCategories(input, localCategories, dirtyCriteria);
    localCategories.clear();
    for (const category of categories) localCategories.set(category.id, category);
    dirtyCriteria.clear();
    result.value = aggregateNeighborhoodScore(categories, input);
  }

  function markCriteriaDirty(ids: readonly NeighborhoodCategoryId[]): void {
    for (const id of ids) dirtyCriteria.add(id);
  }

  function scheduleRecompute(): void {
    if (disposed || recomputeQueued) return;
    recomputeQueued = true;
    queueMicrotask(() => {
      recomputeQueued = false;
      if (!disposed) recompute();
    });
  }

  function scheduleRefresh(): void {
    if (refreshQueued) return;
    refreshQueued = true;
    queueMicrotask(() => {
      refreshQueued = false;
      if (!disposed) void refresh();
    });
  }

  async function refresh(): Promise<void> {
    if (disposed) return;
    const origin = options.origin.value;
    const originKey = origin ? neighborhoodOriginKey(origin) : "";
    const journeyDateTime = resolveNearbyJourneyDateTime(options.journeyDateTime);
    const nightJourneyDateTime = resolveNearbyJourneyDateTime(options.nightJourneyDateTime)
      ?? defaultNightJourneyDateTime;
    const token = ++requestToken;
    const changedOrigin = originKey !== activeOriginKey;
    resetOriginState(originKey);
    benchmarkRun.value = undefined;
    const packChanged = currentVersion !== options.gtfsVersion?.value;
    if (marketTransit.value && (packChanged || marketTransit.value.datetime !== journeyDateTime || options.calendarReady?.value === false)) {
      marketTransit.value = undefined;
      markCriteriaDirty(["daily-life"]);
    }
    if (packChanged) {
      cinemas.value = undefined;
      journeyResults.clear();
      shoppingCentreResults.clear();
      shoppingCentresLoaded.value = false;
      topologyResults.clear();
      lineTopologies.value = new Map();
    }
    if (packChanged || currentTimetableDate !== options.timetableDate?.value) {
      frequencyTimetable = createTimetable();
      frequencyResults.clear();
      lastServiceResults.clear();
      eveningResults.value = new Map();
      frequencyProfiles.value = new Map();
      lastServiceByLine.value = new Map();
    }
    currentVersion = options.gtfsVersion?.value;
    currentTimetableDate = options.timetableDate?.value;
    chateletJourneyStatus.value = origin ? "loading" : undefined;
    greenSpaceJourneys.value = [];
    // A refresh replaces the current origin-scoped work. Abort in-flight
    // requests before creating the next batch; completed cache entries remain
    // available and are deliberately not reset for a refresh at the same
    // origin.
    abortActiveRequests(changedOrigin);
    pendingTasks.clear();
    taskPromises.clear();
    activeCriteriaTasks.clear();
    for (const [taskId, failure] of taskErrors) {
      if (failure.retry) taskErrors.delete(taskId);
    }
    updateLoadingState();
    recompute();

    if (!origin) return;

    const fetchSurvey = options.fetchPassengerSatisfaction;
    if (fetchSurvey && !satisfactionObservations.value) {
      trackTransportTask("passenger-satisfaction", () => {
        markCriteriaDirty(["transport"]);
        scheduleRecompute();
        if (satisfactionRequest) return satisfactionRequest;
        const started = performance.now();
        satisfactionController = new AbortController();
        satisfactionRequest = fetchSurvey(satisfactionController.signal).finally(() => {
          datasetDurations.set("passenger-satisfaction", Math.round(performance.now() - started));
          satisfactionRequest = undefined;
          satisfactionController = undefined;
        });
        return satisfactionRequest;
      }, token, observations => { satisfactionObservations.value = observations; }, "satisfaction");
    }

    trackTask(
      "backend-verdict",
      loadBackendVerdict(origin, originKey),
      token,
      (next) => {
        backendVerdict.value = next;
        backendVerdictReady.value = true;
        if (options.documentaryFirst) {
          trackTask("backend-walking", loadBackendVerdict(origin, `${originKey}:walking`, true), token,
            enriched => { backendVerdict.value = enriched; updatedAt.value = Date.now(); }, false, "verdict", ["transport", "nature-leisure"]);
        }
        updatedAt.value = Math.max(updatedAt.value, Date.parse(next.generatedAt) || Date.now());
        startGreenSpaceLoad(origin, next.nearbyGreenSpaces ?? [], journeyDateTime, token);
      },
      true,
      "verdict",
      NEIGHBORHOOD_CRITERION_REGISTRY.filter(({ datasets }) =>
        datasets.some(({ id }) => id === "neighborhood-verdict")).map(({ id }) => id),
    ).then(() => {
      if (token === requestToken && !backendVerdict.value) startGreenSpaceLoad(origin, [], journeyDateTime, token);
    });

    if (!greenSpaceFootprints.value) {
      trackTask("osm-green-space-footprints", loadNearbyGreenSpaceFootprints(origin), token,
        (spaces) => { greenSpaceFootprints.value = spaces; }, false, "places", ["nature-leisure"]);
    }

    if (!placesLoaded.value) {
      trackTask(
        "places",
        loadPlaces(origin, originKey),
        token,
        (next) => {
          places.value = next;
          placesLoaded.value = true;
          updatedAt.value = Date.now();
        },
        true,
        "places",
        PLACES_CRITERIA,
      );
    }

    trackHospitalJourneys(origin, originKey, token, journeyDateTime);
    trackVenueAnalysis(origin, originKey, journeyDateTime, token);
    if (!shoppingCentresLoaded.value || shoppingCentresJourneyDateTime.value !== journeyDateTime) {
      trackTask(
        "shopping-centres",
        loadShoppingCentreAccess(origin, originKey, journeyDateTime),
        token,
        (next) => {
          shoppingCentres.value = next.centres;
          shoppingCentresLoaded.value = true;
          shoppingCentresJourneyDateTime.value = journeyDateTime;
          updatedAt.value = Date.now();
        },
        false,
        "places",
        ["daily-life"],
      );
    }
    if (!supermarketFootprintsLoaded.value) {
      trackTask(
        "supermarket-footprints",
        loadSupermarketFootprints(origin, originKey),
        token,
        (next) => {
          supermarketFootprints.value = next;
          supermarketFootprintsLoaded.value = true;
          updatedAt.value = Date.now();
        },
        false,
        "places",
        ["daily-life"],
      );
    }

    // The catalogue arrival schedules this same full set. Starting centroid
    // fallbacks now would leave obsolete street matrices running afterwards.
    const waitingForCatalog = options.journeySource === "gtfs" && options.stationsLoading?.value === true;
    const benchmarkDestinations = waitingForCatalog ? [] : resolveJourneyBenchmarks(options.network.value);
    benchmarkRun.value = { token, origin, destinations: benchmarkDestinations };
    const nextBenchmarks: NeighborhoodJourneyBenchmark[] = [];
    if (!benchmarkDestinations.some((benchmark) => benchmark.id === "chatelet")) {
      chateletJourneyStatus.value = options.network.value || options.stationsLoading?.value !== true
        ? "unavailable"
        : "loading";
      markCriteriaDirty(["transport"]);
      scheduleRecompute();
    }
    for (const benchmark of benchmarkDestinations) {
      const journeyKey = journeyCacheKey(originKey, benchmark.id, benchmark, journeyDateTime);
      const taskId = `journey:${benchmark.id}`;
      const current: NeighborhoodJourneyBenchmark = {
        id: benchmark.id, label: benchmark.label, stationLabel: benchmark.stationLabel, journeys: [], status: "loading",
      };
      const index = nextBenchmarks.push(current) - 1;
      const setBenchmarkStatus = (status: NeighborhoodJourneyBenchmark["status"], failed?: true, journeys: NearbyJourney[] = []): void => {
        nextBenchmarks[index] = { ...current, status, failed, journeys };
        journeyBenchmarks.value = [...nextBenchmarks];
        if (benchmark.id === "chatelet") chateletJourneyStatus.value = status;
      };
      trackTransportTask(
        taskId,
        async () => {
          setBenchmarkStatus("loading");
          try {
            return await loadJourneyProbe(origin, benchmark, journeyDateTime, journeyKey);
          } catch (cause) {
            if (token === requestToken) setBenchmarkStatus("unavailable", true);
            throw cause;
          }
        },
        token,
        (next) => {
          setBenchmarkStatus(next.length > 0 ? "ready" : "unavailable", undefined, next);
          if (benchmark.id === "chatelet") chateletJourneys.value = next;
          updatedAt.value = Date.now();
        },
        "routes",
      );
    }
    for (const benchmark of JOURNEY_REFERENCE_BENCHMARKS) {
      if (nextBenchmarks.some((candidate) => candidate.id === benchmark.id)) continue;
      nextBenchmarks.push({
        id: benchmark.id,
        label: benchmark.label,
        journeys: [],
        status: options.stationsLoading?.value === true ? "loading" : "unavailable",
      });
    }
    journeyBenchmarks.value = [...nextBenchmarks];

    noctilienJourneys.value = [];
    if (options.journeySource === "gtfs") {
      if (!waitingForCatalog) {
        trackTransportTask("noctilien:access", () => {
          noctilienController = new AbortController();
          return (options.fetchNightAccess ?? loadNoctilienAccess)(options.network.value, origin, nightJourneyDateTime, noctilienController.signal);
        }, token, next => {
          noctilienJourneys.value = next.journeys;
          updatedAt.value = Date.now();
        }, "routes");
      }
    } else {
      const noctilienTargets = waitingForCatalog ? [] : resolveNoctilienTargets(options.network.value, origin);
      const noctilienResults: NearbyJourney[] = [];
      for (const target of noctilienTargets) {
        const journeyKey = journeyCacheKey(originKey, target.id, target, nightJourneyDateTime, "night");
        trackTransportTask(
          `noctilien:${target.id}`,
          () => loadJourneyProbe(origin, target, nightJourneyDateTime, journeyKey, 1),
          token,
          (next) => {
            for (const journey of next) {
              if (hasNoctilienTransitSection(journey)
                && !noctilienResults.some((candidate) => nearbyJourneyDeduplicationKey(candidate) === nearbyJourneyDeduplicationKey(journey))) {
                noctilienResults.push(journey);
              }
            }
            noctilienJourneys.value = [...noctilienResults];
            updatedAt.value = Date.now();
          },
          "routes",
        );
      }
    }

    loadTransportLineDetails(token);
    // Include follow-up tasks discovered by the verdict and places responses.
    // The retry button stays busy until this batch has actually settled.
    while (token === requestToken && taskPromises.size > 0) {
      await Promise.all([...taskPromises.values()]);
    }
  }

  /**
   * Frequency and last-service are the only score inputs that depend on the
   * heavy resolver output. Keep that dependency incremental: when projected
   * heavy stations arrive, reuse every already-resolved benchmark/place and
   * start only the newly relevant line probes.
   */
  function loadTransportLineDetails(token = requestToken): void {
    if (disposed || token !== requestToken) return;
    if (options.calendarReady?.value === false) return;
    if (options.documentaryFirst && !backendVerdictReady.value) return;
    const lineTargets = getRelevantLineTargets(
      options.stations.value,
      options.heavyCandidates?.value ?? heavyCandidates.value,
    );
    const nextTasks = new Set(lineTargets.flatMap(({ lineId, stationId }) => [
      `branches:${lineId}`, `frequency:${lineId}`, `last-service:${JSON.stringify([lineId, stationId])}`,
    ]));
    for (const target of eveningTargets.value) nextTasks.add(`evening-service:${target.key}`);
    for (const taskId of activeTimetableTasks) {
      if (nextTasks.has(taskId)) continue;
      const split = taskId.indexOf(":");
      const key = taskId.slice(split + 1);
      if (taskId.startsWith("evening-service:")) {
        eveningRequests.get(key)?.abort();
        eveningRequests.delete(key);
      } else {
        const requests = taskId.startsWith("frequency:") ? frequencyRequests : taskId.startsWith("branches:") ? topologyRequests : lastServiceRequests;
        requests.get(key)?.controller.abort();
        requests.delete(key);
      }
      taskErrors.delete(taskId);
      pendingTasks.delete(taskId);
      taskPromises.delete(taskId);
      activeCriteriaTasks.delete(taskId);
    }
    activeTimetableTasks = nextTasks;
    updateFrequencyTargets(lineTargets);
    updateLastServiceTargets(lineTargets);
    for (const { lineId, stationId } of lineTargets) {
      const topologyTaskId = `branches:${lineId}`;
      if (topologyResults.has(lineId)) {
        lineTopologies.value = new Map(lineTopologies.value).set(lineId, topologyResults.get(lineId));
        markCriteriaDirty(["transport"]);
        scheduleRecompute();
      } else if (!pendingTasks.has(topologyTaskId) && !taskErrors.has(topologyTaskId)) {
        trackTransportTask(topologyTaskId, () => loadTopology(lineId), token, next => {
          lineTopologies.value = new Map(lineTopologies.value).set(lineId, next);
          updatedAt.value = Date.now();
        }, "timetables");
      }
      const frequencyTaskId = `frequency:${lineId}`;
      if (!frequencyResults.has(lineId) && !pendingTasks.has(frequencyTaskId) && !taskErrors.has(frequencyTaskId)) {
        trackTransportTask(
          frequencyTaskId,
          () => loadFrequency(lineId),
          token,
          (next) => {
            frequencyResults.set(lineId, next);
            updateFrequencyTargets();
            updatedAt.value = Date.now();
          },
          "timetables",
        );
      }
      const lastServiceKey = JSON.stringify([lineId, stationId]);
      const lastServiceTaskId = `last-service:${lastServiceKey}`;
      if (!lastServiceResults.has(lastServiceKey) && !pendingTasks.has(lastServiceTaskId) && !taskErrors.has(lastServiceTaskId)) {
        trackTransportTask(
          lastServiceTaskId,
          () => loadLastService(lineId, stationId),
          token,
          (next) => {
            lastServiceResults.set(lastServiceKey, next);
            updateLastServiceTargets();
            updatedAt.value = Date.now();
          },
          "timetables",
        );
      }
    }
    const fetchEveningService = options.fetchEveningService;
    if (fetchEveningService) for (const { key, line, station } of eveningTargets.value) {
      const taskId = `evening-service:${key}`;
      if (eveningResults.value.has(key) || pendingTasks.has(taskId) || taskErrors.has(taskId)) continue;
      const controller = new AbortController();
      eveningRequests.set(key, controller);
      trackTransportTask(taskId, () => timetableRequestScheduler.schedule(
        signal => fetchEveningService(line.id, station, { signal, serviceDate: options.timetableDate?.value }),
        controller.signal, 3,
      ).finally(() => {
        if (eveningRequests.get(key) === controller) eveningRequests.delete(key);
      }), token, next => {
        eveningResults.value = new Map(eveningResults.value).set(key, next);
      }, "timetables");
    }
    updateLoadingState();
  }

  function updateLastServiceTargets(targets = getRelevantLineTargets(
    options.stations.value, options.heavyCandidates?.value ?? heavyCandidates.value,
  )): void {
    // A line's last departure belongs to the retained reference station.
    // Late responses for an earlier station must never overwrite this view.
    lastServiceByLine.value = new Map(targets.flatMap(({ lineId, stationId }) => {
      const key = JSON.stringify([lineId, stationId]);
      return lastServiceResults.has(key) ? [[lineId, lastServiceResults.get(key)] as const] : [];
    }));
  }

  function updateFrequencyTargets(targets = getRelevantLineTargets(
    options.stations.value, options.heavyCandidates?.value ?? heavyCandidates.value,
  )): void {
    // Keep the complete per-line profile in the cache. Project it onto the
    // current station after every heavy-access update, so response order
    // cannot freeze the cadence of an earlier, discarded station.
    frequencyProfiles.value = new Map(targets.flatMap(({ lineId, stationId }) => {
      const profile = frequencyResults.get(lineId);
      return profile ? [[lineId, frequencyTimetable.selectFrequencySection(profile, stationId)] as const] : [];
    }));
  }

  function resetOriginState(originKey: string): void {
    if (originKey === activeOriginKey) return;
    activeOriginKey = originKey;
    places.value = [];
    placesLoaded.value = false;
    shoppingCentres.value = [];
    shoppingCentresLoaded.value = false;
    shoppingCentresJourneyDateTime.value = undefined;
    foodMarkets.value = undefined;
    marketTransit.value = undefined;
    cinemas.value = undefined;
    datasetDurations.delete("food-markets");
    datasetDurations.delete("cinema-access");
    supermarketFootprints.value = [];
    supermarketFootprintsLoaded.value = false;
    walkingRoutes.value = {};
    heavyCandidates.value = [];
    chateletJourneys.value = [];
    chateletJourneyStatus.value = undefined;
    journeyBenchmarks.value = [];
    greenSpaceJourneys.value = [];
    greenSpaceSiteBoundaries.value = new Map();
    greenSpaceSubsites.value = new Map();
    greenSpaceFootprints.value = undefined;
    noctilienJourneys.value = [];
    frequencyProfiles.value = new Map();
    lineTopologies.value = new Map();
    lastServiceByLine.value = new Map();
    eveningResults.value = new Map();
    hospitalJourneys.value = {};
    hospitalPlaces.value = undefined;
    hospitalResultKey = undefined;
    frequencyResults.clear();
    lastServiceResults.clear();
    backendVerdict.value = undefined;
    backendVerdictReady.value = false;
    localCategories.clear();
    taskErrors.clear();
    markCriteriaDirty(NEIGHBORHOOD_CATEGORY_IDS);
    error.value = undefined;
    errorSource.value = undefined;
    if (!originKey) return;

    const snapshot = snapshotForOrigin(options.initialSnapshot, originKey);
    if (!snapshot) return;
    places.value = [...snapshot.places];
    placesLoaded.value = snapshot.placesLoaded;
    walkingRoutes.value = { ...snapshot.walkingRoutes };
    heavyCandidates.value = options.journeySource === "gtfs" ? [] : [...snapshot.heavyCandidates];
    if (snapshot.placesLoaded) placesResults.set(originKey, [...snapshot.places]);
  }

  function loadPlaces(origin: Pick<GeocoderPoint, "lon" | "lat">, originKey: string): Promise<NearbyPlace[]> {
    const cached = placesResults.get(originKey);
    if (cached) return Promise.resolve([...cached]);
    const active = placeRequests.get(originKey);
    if (active) return active.promise;

    const controller = new AbortController();
    const promise = requestScheduler.schedule(
      (signal) => placesProvider.searchNearby({
        origin,
        radiusMeters: NEARBY_DIRECTORY_MAX_RADIUS_METERS,
      }, signal),
      controller.signal,
      0,
    )
      .then((next) => {
        controller.signal.throwIfAborted();
        placesResults.set(originKey, [...next]);
        return next;
      })
      .finally(() => {
        if (placeRequests.get(originKey)?.promise === promise) placeRequests.delete(originKey);
      });
    placeRequests.set(originKey, { controller, promise });
    return promise;
  }

  function trackVenueAnalysis(origin: GeocoderPoint, originKey: string, datetime: string | undefined, token: number): void {
    const needMarkets = !foodMarkets.value || foodMarkets.value.status === "error";
    const calendarReady = options.calendarReady?.value !== false;
    const needMarketTransit = calendarReady && datetime && !marketTransit.value;
    const needCinemas = calendarReady
      && (!cinemas.value || cinemas.value.status === "error" || cinemaDate !== datetime);
    if (!needMarkets && !needCinemas && !needMarketTransit) return;
    const controller = new AbortController();
    venuesController = controller;
    const { signal } = controller;
    const probe = (place: NearbyPlace, requestSignal: AbortSignal) => {
      const request: NearbyJourneyRequest = {
        purpose: "places", origin, destination: place, datetime, count: 3, includeGeoJson: false, maxTransfers: 0,
      };
      return options.journeyProbe ? options.journeyProbe.probeJourneys(request, requestSignal)
        : travelRoutesProvider.findJourneys(request, requestSignal);
    };
    if (needMarkets || needMarketTransit) {
      const candidates = foodMarkets.value
        ? Promise.resolve(foodMarkets.value.items)
        : loadFoodMarketCandidates(origin, placesProvider, signal);
      if (needMarkets) trackTask("food-markets", candidates.then(markets => analyzeFoodMarkets(origin, markets, signal)),
        token, value => { foodMarkets.value = value; }, false, "places", ["daily-life"]);
      if (needMarketTransit) trackTask("food-market-transit", candidates.then(markets => analyzeFoodMarketTransit(markets, probe, signal)),
        token, items => { marketTransit.value = { datetime, items }; }, false, "places", ["daily-life"]);
    }
    if (needCinemas) {
      cinemas.value = undefined;
      trackTask("cinema-access", loadPlaces(origin, originKey).then(places => analyzeCinemas(origin, places, probe, signal)), token,
      value => { cinemas.value = value; cinemaDate = datetime; }, false, "places", ["nature-leisure"]);
    }
  }

  function loadShoppingCentreAccess(
    origin: Pick<GeocoderPoint, "lon" | "lat">,
    originKey: string,
    journeyDateTime?: string,
  ): Promise<ShoppingCentreLoadResult> {
    const cacheKey = `${originKey}|${journeyDateTime ?? ""}`;
    const cached = shoppingCentreResults.get(cacheKey);
    if (cached) return Promise.resolve({ centres: [...cached.centres] });
    const active = shoppingCentreRequests.get(cacheKey);
    if (active) return active.promise;

    const controller = new AbortController();
    // Only the discovery call holds a network slot. Access enrichment schedules
    // its own journeys; holding a parent slot here could starve those children.
    const promise = (async () => {
      const signal = controller.signal;
      const centres = await requestScheduler.schedule(
        (requestSignal) => fetchNearbyShoppingCentres(origin, requestSignal), signal, 4,
      );
      signal.throwIfAborted();
      if (centres.length === 0) return { centres: [] };

      const walkingTargets = centres.slice(0, 6);
      const maximumEstimatedWalkingDistanceMeters = MAJOR_SHOPPING_CENTRE_ACCESS_RULES.maximumWalkingEstimateMinutes
        * MAJOR_SHOPPING_CENTRE_ACCESS_RULES.walkingMetersPerMinute;
      const hasDirectAccessibleCentre = walkingTargets.some((centre) =>
        centre.distanceMeters <= maximumEstimatedWalkingDistanceMeters
          && hasMajorShoppingCentreScaleEvidence(centre, places.value));
      const routedWalkingTargets = hasDirectAccessibleCentre
        ? []
        : walkingTargets.filter((centre) => centre.distanceMeters > maximumEstimatedWalkingDistanceMeters);
      const walkingRoutes = routedWalkingTargets.length > 0
        ? await getNearbyWalkingRouteMatrix(
            origin,
            routedWalkingTargets.map((centre) => ({
              id: `shopping-centre:${centre.id}`,
              cacheKey: `neighborhood:${centre.id}`,
              lon: centre.lon,
              lat: centre.lat,
            })),
            signal,
            options.walkingPolicy,
          )
        : [];
      signal.throwIfAborted();
      const walkingById = new Map(walkingRoutes.flatMap((route) => route.id
        ? [[route.id.replace(/^shopping-centre:/u, ""), {
            durationSeconds: route.durationSeconds,
            distanceMeters: route.distanceMeters,
            fallback: route.fallback,
          }] as const]
        : []));
      for (const centre of walkingTargets) {
        if (walkingById.has(centre.id) || centre.distanceMeters > maximumEstimatedWalkingDistanceMeters) continue;
        walkingById.set(centre.id, {
          durationSeconds: Math.max(60, Math.ceil(centre.distanceMeters / MAJOR_SHOPPING_CENTRE_ACCESS_RULES.walkingMetersPerMinute) * 60),
          distanceMeters: centre.distanceMeters,
          fallback: true,
        });
      }
      const transitTargets = (hasDirectAccessibleCentre ? [] : walkingTargets)
        .filter((centre) => (walkingById.get(centre.id)?.durationSeconds ?? Infinity)
          > MAJOR_SHOPPING_CENTRE_ACCESS_RULES.maximumWalkingEstimateMinutes * 60)
        .slice(0, 4);
      const journeysById = new Map<string, NearbyJourney[]>();
      const failedJourneyIds = new Set<string>();
      await Promise.all(transitTargets.map(async (centre) => {
        const destination = { id: `shopping-centre:${centre.id}`, lon: centre.lon, lat: centre.lat };
        const journeyKey = journeyCacheKey(
          originKey,
          destination.id,
          destination,
          journeyDateTime,
          "shopping-centre",
        );
        try {
          journeysById.set(centre.id, await loadJourneyProbe(
            origin,
            destination,
            journeyDateTime,
            journeyKey,
            4,
          ));
        } catch {
          journeysById.set(centre.id, []);
          failedJourneyIds.add(centre.id);
        }
      }));
      signal.throwIfAborted();
      return {
        centres: centres.map((centre) => ({
          ...centre,
          walking: walkingById.get(centre.id),
          journeys: journeysById.get(centre.id) ?? [],
          journeyLookupFailed: failedJourneyIds.has(centre.id),
        })),
      };
    })()
      .then((next) => {
        controller.signal.throwIfAborted();
        shoppingCentreResults.set(cacheKey, {
          centres: [...next.centres],
        });
        return next;
      })
      .finally(() => {
        if (shoppingCentreRequests.get(cacheKey)?.promise === promise) shoppingCentreRequests.delete(cacheKey);
      });
    shoppingCentreRequests.set(cacheKey, { controller, promise });
    return promise;
  }

  function loadSupermarketFootprints(
    origin: Pick<GeocoderPoint, "lon" | "lat">,
    originKey: string,
  ): Promise<NearbySupermarketFootprint[]> {
    const cached = supermarketFootprintResults.get(originKey);
    if (cached) return Promise.resolve([...cached]);
    const active = supermarketFootprintRequests.get(originKey);
    if (active) return active.promise;

    const controller = new AbortController();
    const promise = requestScheduler.schedule(
      (signal) => fetchNearbySupermarketFootprints(origin, signal),
      controller.signal,
      5,
    )
      .then((next) => {
        controller.signal.throwIfAborted();
        supermarketFootprintResults.set(originKey, [...next]);
        return next;
      })
      .finally(() => {
        if (supermarketFootprintRequests.get(originKey)?.promise === promise) {
          supermarketFootprintRequests.delete(originKey);
        }
      });
    supermarketFootprintRequests.set(originKey, { controller, promise });
    return promise;
  }

  function loadJourneyProbe(
    origin: Pick<GeocoderPoint, "lon" | "lat">,
    destination: Pick<GlobalMapStation, "id" | "lon" | "lat"> & { destinationRef?: string },
    datetime: string | undefined,
    journeyKey: string,
    priority = 0,
    allowedModes?: NearbyJourneyRequest["allowedModes"],
    maxTransfers?: NearbyJourneyRequest["maxTransfers"],
  ): Promise<NearbyJourney[]> {
    const cached = journeyResults.get(journeyKey);
    if (cached) return Promise.resolve([...cached]);
    const active = journeyRequests.get(journeyKey);
    if (active) return active.promise;
    const request: NearbyJourneyRequest = {
      purpose: priority === 1 ? "night-transport"
        : priority === 0 ? options.journeySource === "gtfs" ? "transport-benchmark" : "transport"
        : "places",
      origin,
      destination,
      count: 4,
      ...(allowedModes ? { allowedModes } : {}),
      ...(maxTransfers === undefined ? {} : { maxTransfers }),
      includeDisruptions: true,
      includeGeoJson: false,
      ...(destination.destinationRef ? { destinationRef: destination.destinationRef } : {}),
      ...(options.journeySource === "gtfs" && destination.destinationRef ? { arrivalAtPlatform: true } : {}),
      ...(datetime?.trim() ? { datetime: datetime.trim() } : {}),
    };
    const controller = new AbortController();
    const probeJourneys = (nextRequest: NearbyJourneyRequest, signal: AbortSignal) => options.journeyProbe
      ? options.journeyProbe.probeJourneys(nextRequest, signal)
      : travelRoutesProvider.findJourneys(nextRequest, signal);
    const runProbe = async (signal: AbortSignal) => {
      if (destination.id !== "chatelet" || !request.destinationRef) return probeJourneys(request, signal);
      try {
        const byReference = await probeJourneys(request, signal);
        if (byReference.length > 0) return byReference;
      } catch (cause) {
        signal.throwIfAborted();
        if (cause instanceof NeighborhoodGtfsCoverageError) throw cause;
      }
      signal.throwIfAborted();
      const coordinateRequest: NearbyJourneyRequest = { ...request };
      delete coordinateRequest.destinationRef;
      return probeJourneys(coordinateRequest, signal);
    };
    // The offline provider batches destinations itself; a per-destination
    // network slot would serialize calls before that batch could be formed.
    const promise = (options.journeySource === "gtfs"
      ? runProbe(controller.signal)
      : requestScheduler.schedule(runProbe, controller.signal, priority))
      .then((next) => {
        controller.signal.throwIfAborted();
        // Cache only an actual provider response. A 429, timeout or aborted
        // request must remain retryable; caching its former [] result makes
        // every route-dependent signal disappear for the rest of the page.
        journeyResults.set(journeyKey, [...next]);
        return next;
      }).finally(() => {
        if (journeyRequests.get(journeyKey)?.promise === promise) journeyRequests.delete(journeyKey);
      });
    journeyRequests.set(journeyKey, { controller, promise });
    return promise;
  }

  function startGreenSpaceLoad(origin: GeocoderPoint, spaces: readonly PublicGreenSpaceAccess[],
    datetime: string | undefined, token: number): void {
    if (disposed || greenSpaceLoadToken === token || pendingTasks.has("green-space-routes")) return;
    const controller = new AbortController();
    greenSpaceController = controller;
    trackTask("green-space-routes",
      loadGreenSpaceJourneys(origin, spaces, datetime, controller.signal), token,
      journeys => {
        greenSpaceLoadToken = token;
        greenSpaceJourneys.value = journeys;
        updatedAt.value = Date.now();
      }, false, undefined, ["nature-leisure"]);
  }

  async function loadGreenSpaceJourneys(
    origin: Pick<GeocoderPoint, "lon" | "lat">,
    spaces: readonly PublicGreenSpaceAccess[],
    datetime: string | undefined,
    signal: AbortSignal,
  ): Promise<NeighborhoodGreenSpaceJourney[]> {
    const gardenRegister = loadRemarkableGardens();
    const preparedGeometry = new Map<string, import("../../../shared/natureInCity").GreeneryMapData>();
    const knownIds = new Set(spaces.flatMap(space => [space.id, ...(space.parkAliases ?? [])]));
    const targets = [...spaces];
    function registerSubsites(space: PublicGreenSpaceAccess, geometry: import("../../../shared/natureInCity").GreeneryMapData) {
      if (!space.parkMap || !geometry.subsites?.length || signal.aborted) return;
      greenSpaceSiteBoundaries.value = new Map(greenSpaceSiteBoundaries.value).set(space.id, geometry.boundary);
      greenSpaceSubsites.value = new Map(greenSpaceSubsites.value).set(space.id, geometry.subsites);
      for (const site of geometry.subsites) {
        const id = greenParkSubsiteId(space.id, site.name);
        if (knownIds.has(id)) continue;
        knownIds.add(id);
        preparedGeometry.set(id, greenParkSubsiteMap(geometry, site));
        targets.push({ id, name: site.name, parkMap: { ...space.parkMap, id },
          lon: space.lon, lat: space.lat, distanceMeters: space.distanceMeters,
          estimatedWalkingMinutes: Infinity, surfaceM2: site.surfaceM2 });
      }
      markCriteriaDirty(["nature-leisure"]);
      scheduleRecompute();
    }
    await Promise.all([
      ...spaces.filter(space => space.parkMap && space.parkSubsites?.length).map(async space => {
        const geometry = await getGreenSpaceMapData(space.parkMap!, origin, signal).catch(() => undefined);
        if (!geometry || signal.aborted) return;
        preparedGeometry.set(space.id, geometry);
        registerSubsites(space, geometry);
      }),
      loadNearbyGreenSpaceFootprints(origin).catch(() => []).then(footprints => {
        targets.push(...footprints.filter(space => !knownIds.has(space.id) && !spaces.some(park => park.parkMap
          && greenSpaceIdentity(park.name) === greenSpaceIdentity(space.name) && Math.abs(park.distanceMeters - space.distanceMeters) <= 1200))
          .map(space => ({ ...space, ...origin, estimatedWalkingMinutes: Infinity })));
      }),
    ]);
    targets.sort((a, b) => (b.surfaceM2 ?? 0) - (a.surfaceM2 ?? 0) || a.distanceMeters - b.distanceMeters);
    const routing = {
      datetime, spaces, network: options.network.value,
      probeJourneys: (request: NearbyJourneyRequest, requestSignal: AbortSignal) => options.journeyProbe
        ? options.journeyProbe.probeJourneys(request, requestSignal)
        : travelRoutesProvider.findJourneys(request, requestSignal),
    };
    function nextTarget() {
      const index = targets.findIndex(space => (space.woodlandMap?.id ?? space.id) === preferredGreenSpace
        || (preferredGreenSpace && space.parkAliases?.includes(preferredGreenSpace)));
      return targets.splice(Math.max(0, index), 1)[0];
    }
    async function load() {
      for (let space = nextTarget(); space && !signal.aborted; space = nextTarget()) {
        const current = space;
        const reference = current.woodlandMap ?? current.parkMap ?? { scope: "park" as const, id: current.id };
        try {
          const prefetched = preparedGeometry.get(current.id);
          const geometry = prefetched ?? await getGreenSpaceMapData(reference, origin, signal);
          if (signal.aborted) return;
          if (!geometry) throw new Error("green-space-geometry-unavailable");
          if (!prefetched) registerSubsites(current, geometry);
          const garden = reference.scope === "park" ? matchRemarkableGarden(await gardenRegister, current.name, geometry.boundary) : undefined;
          if (signal.aborted) return;
          const [entrance, mappedEntrances] = garden?.publicAccess === "open" ? await Promise.all([
            remarkableGardenEntrance(garden, geometry.boundary, signal),
            mappedGardenEntrances(current.name, geometry.boundary, signal).catch(() => []),
          ]) : [undefined, []];
          const accessGeometry = entrance || mappedEntrances.length ? { ...geometry,
            entrances: [...(entrance ? [entrance] : []), ...mappedEntrances, ...(geometry.entrances ?? [])] } : geometry;
          const target = greenSpaceTransitTarget(reference, origin, accessGeometry);
          const [walk, transit, mainWalk] = await Promise.allSettled([
            reference.scope === "park" && (garden?.publicAccess === "open" || current.walkingMinutes === undefined
              || current.walkingMinutes <= PARK_WALKING_RULE.accessMinutes)
              ? routeToGreenSpace(accessGeometry, reference, origin, current.name, signal) : undefined,
            target && options.calendarReady?.value !== false ? probeGreenSpaceTransit({
              ...target, ...(current.parkMap?.version && !current.id.includes("#")
                ? { documentedApproach: { lon: current.lon, lat: current.lat } } : {}),
            }, routing, signal) : undefined,
            reference.scope === "woodland" && current.mainWalkingMinutes === undefined && current.transitPoints?.length
              ? routeToMainWoodland(accessGeometry, origin, current.transitPoints, signal) : undefined,
          ]);
          if (signal.aborted) return;
          const measured = walk.status === "fulfilled" ? walk.value : undefined;
          const mainAccess = mainWalk.status === "fulfilled" ? mainWalk.value : undefined;
          const walkingMinutes = measured?.access === "inside" ? 0 : measured?.route
            ? measured.route.durationSeconds / 60 : mainAccess?.minutes ?? current.mainWalkingMinutes ?? current.walkingMinutes;
          const transitAccess = transit.status === "fulfilled" ? transit.value : undefined;
          const best = transitAccess?.best;
          const walkArrival = measured?.access === "inside" ? origin : measured?.route?.coordinates.at(-1);
          const approaches = [...(transitAccess?.walkingApproaches ?? []),
            ...(walkingMinutes !== undefined && walkArrival ? [{ minutes: walkingMinutes, point: walkArrival }] : []),
          ].filter(({ minutes }) => minutes <= PARK_WALKING_RULE.accessMinutes).sort((a, b) => a.minutes - b.minutes);
          const area = current.surfaceM2 ?? geometry.surfaceM2;
          const walkingAccess = reference.scope === "park" && current.category !== "Espace vert géré"
            && (!garden || garden.publicAccess === "open") ? approaches[0] : undefined;
          const result: NeighborhoodGreenSpaceJourney = {
            greenSpace: { ...current, ...(reference.scope === "park" ? { parkMap: reference } : {}),
              ...(reference.scope === "woodland" && mainAccess ? {
                mainWalkingMinutes: mainAccess.minutes,
                woodlandMap: mainAccess.point ? { ...reference, mainAccess: mainAccess.point } : reference,
              } : {}),
              walkingMinutes, surfaceM2: area },
            journeys: best ? [best] : [],
            woodlandMainTransit: transitAccess?.reachesMainWoodland,
            parkWalking: walkingAccess ? { accessMinutes: walkingAccess.minutes! } : undefined,
            ...(garden ? { garden: { publicAccess: garden.publicAccess, entranceWalkSeconds: measured?.access === "inside" ? 0
              : measured?.access === "entrance" ? measured.route?.durationSeconds : undefined,
              entranceRoute: measured?.access === "entrance" ? measured.route : undefined } } : {}),
            transitComplete: transit.status === "fulfilled" && transit.value?.failed === false,
            fastestTransitSeconds: transit.status === "fulfilled" ? transit.value?.fastestTransitSeconds : undefined,
          };
          greenSpaceJourneys.value = [...greenSpaceJourneys.value, result];
          markCriteriaDirty(["nature-leisure"]);
          scheduleRecompute();
          if (!walkingAccess) continue;
          const walkingProfile = await loadParkWalkingProfile(geometry.boundary,
            approaches, area, signal).catch(() => undefined);
          if (signal.aborted) return;
          if (walkingProfile) {
            greenSpaceJourneys.value = greenSpaceJourneys.value.map(item => item.greenSpace.id === current.id
              ? { ...result, parkWalking: walkingProfile } : item);
            markCriteriaDirty(["nature-leisure"]);
            scheduleRecompute();
          }
        } catch {
          if (!signal.aborted) greenSpaceJourneys.value = [...greenSpaceJourneys.value, { greenSpace: current, journeys: [] }];
        }
      }
    }
    await Promise.all([load(), load()]);
    return greenSpaceJourneys.value;
  }

  function trackHospitalJourneys(
    origin: Pick<GeocoderPoint, "lon" | "lat">,
    originKey: string,
    token: number,
    journeyDateTime?: string,
  ): void {
    const key = JSON.stringify([originKey, journeyDateTime, currentVersion]);
    if (hospitalResultKey === key && hospitalResultsComplete) return;
    hospitalDiscoveryController?.abort();
    const controller = new AbortController();
    hospitalDiscoveryController = controller;
    if (hospitalResultKey !== key) {
      hospitalJourneys.value = {};
      hospitalResultsComplete = false;
    }
    hospitalResultKey = key;
    const isHospital = (place: NearbyPlace) => normalizeScoreText(place.kind) === "hospital";
    const promise = (async () => {
      const nearby = await placesProvider.searchNearby({ origin, radiusMeters: HOSPITAL_ACCESS_RULE.searchRadiusMeters }, controller.signal);
      const targets = nearby.filter(isHospital);
      if (token !== requestToken) return { targets, journeys: {}, complete: false };
      const entries = await Promise.allSettled(targets.map(async (place) => {
        const destination = { id: place.id, lon: place.lon, lat: place.lat };
        const journeyKey = journeyCacheKey(originKey, place.id, destination, journeyDateTime, "hospital");
        const journeys = await loadJourneyProbe(origin, destination, journeyDateTime, journeyKey, 3, undefined, HOSPITAL_ACCESS_RULE.maxTransfers);
        return [place.id, journeys] as const;
      }));
      return { targets, journeys: Object.fromEntries(entries.flatMap(entry => entry.status === "fulfilled" ? [entry.value] : [])),
        complete: entries.every(entry => entry.status === "fulfilled") };
    })();
    trackTask(
      "hospital-routes",
      promise,
      token,
      (next) => {
        hospitalPlaces.value = next.targets;
        hospitalJourneys.value = next.journeys;
        hospitalResultsComplete = next.complete;
        updatedAt.value = Date.now();
      },
      false,
      undefined,
      ["health"],
    );
  }

  function loadTopology(lineId: string): Promise<LineTopology | undefined> {
    const active = topologyRequests.get(lineId);
    if (active) return active.promise;
    const controller = new AbortController();
    const promise = requestScheduler.schedule(signal => fetchTopology(lineId, signal), controller.signal, 2)
      .then(next => {
        controller.signal.throwIfAborted();
        topologyResults.set(lineId, next);
        return next;
      }).finally(() => {
        if (topologyRequests.get(lineId)?.promise === promise) topologyRequests.delete(lineId);
      });
    topologyRequests.set(lineId, { controller, promise });
    return promise;
  }

  function loadFrequency(lineId: string): Promise<GtfsLineFrequencyResponse> {
    const cached = frequencyResults.get(lineId);
    if (cached) return Promise.resolve(cached);
    const active = frequencyRequests.get(lineId);
    if (active) return active.promise;
    const controller = new AbortController();
    const promise = timetableRequestScheduler.schedule(
      (signal) => frequencyTimetable.getFrequencies(lineId, undefined, { signal }),
      controller.signal,
      2,
    )
      .then((next) => {
        controller.signal.throwIfAborted();
        frequencyResults.set(lineId, next);
        return next;
      })
      .finally(() => {
        if (frequencyRequests.get(lineId)?.promise === promise) frequencyRequests.delete(lineId);
      });
    frequencyRequests.set(lineId, { controller, promise });
    return promise;
  }

  function loadLastService(
    lineId: string,
    stationId?: string,
    priority = 2,
  ): Promise<Awaited<ReturnType<typeof frequencyTimetable.getLastService>>> {
    const key = JSON.stringify([lineId, stationId]);
    if (lastServiceResults.has(key)) return Promise.resolve(lastServiceResults.get(key));
    const active = lastServiceRequests.get(key);
    if (active) return active.promise;
    const controller = new AbortController();
    const promise = timetableRequestScheduler.schedule(
      (signal) => frequencyTimetable.getLastService(lineId, stationId, { signal, serviceDate: options.timetableDate?.value }),
      controller.signal,
      priority,
    )
      .then((next) => {
        controller.signal.throwIfAborted();
        lastServiceResults.set(key, next);
        return next;
      })
      .finally(() => {
        if (lastServiceRequests.get(key)?.promise === promise) lastServiceRequests.delete(key);
      });
    lastServiceRequests.set(key, { controller, promise });
    return promise;
  }

  function loadBackendVerdict(origin: Pick<GeocoderPoint, "lon" | "lat">, originKey: string, walkingEnrichment = false): Promise<PublicNeighborhoodVerdict> {
    const cached = verdictResults.get(originKey);
    if (cached) return Promise.resolve(cached);
    const active = verdictRequests.get(originKey);
    if (active) return active.promise;
    const controller = new AbortController();
    const promise = requestScheduler.schedule(
      (signal) => fetchNeighborhoodVerdict(origin.lat, origin.lon, signal, options.documentaryFirst ? { includeWalking: walkingEnrichment, routingPolicy: "ors-only" } : {}),
      controller.signal,
      walkingEnrichment ? 2 : 0,
    )
      .then((next) => {
        controller.signal.throwIfAborted();
        verdictResults.set(originKey, next);
        return next;
      })
      .finally(() => { if (verdictRequests.get(originKey)?.promise === promise) verdictRequests.delete(originKey); });
    verdictRequests.set(originKey, { controller, promise });
    return promise;
  }

  function trackTransportTask<T>(
    taskId: string,
    load: () => Promise<T>,
    token: number,
    apply: (value: T) => void,
    source: "routes" | "timetables" | "satisfaction",
  ): void {
    const run = (): Promise<void> => {
      if (disposed || token !== requestToken || pendingTasks.has(taskId)) return Promise.resolve();
      const promise = Promise.resolve().then(() => {
        if (token !== requestToken || taskPromises.get(taskId) !== completion) throw createNeighborhoodAbortError();
        return load();
      });
      const completion: Promise<void> = trackTask(taskId, promise, token, apply, source !== "satisfaction", source, ["transport"], run);
      return completion;
    };
    void run();
  }

  async function retryFailedTransport(source?: NeighborhoodScoreErrorSource): Promise<void> {
    const retries = [...taskErrors.values()].flatMap(entry => entry.retry && (!source || entry.source === source) ? [entry.retry] : []);
    await Promise.all(retries.map(retry => retry()));
  }

  async function waitForTransport(): Promise<void> {
    const token = requestToken;
    while (token === requestToken) {
      const tasks = [...taskPromises].filter(([id]) => activeCriteriaTasks.get(id)?.includes("transport"));
      if (!tasks.length) return;
      await Promise.all(tasks.map(([, promise]) => promise));
    }
  }

  function trackTask<T>(
    taskId: string,
    promise: Promise<T>,
    token: number,
    apply: (value: T) => void,
    reportError: boolean,
    source?: NeighborhoodScoreErrorSource,
    dirtyCategories: readonly NeighborhoodCategoryId[] = NEIGHBORHOOD_CATEGORY_IDS,
    retry?: () => Promise<void>,
  ): Promise<void> {
    const system = taskId === "passenger-satisfaction" ? "passenger-satisfaction" : taskId.startsWith("journey:employment-") ? "employment-hubs" : taskId.startsWith("journey:") ? "large-stations"
      : taskId.startsWith("noctilien:") ? "night-transit" : taskId.startsWith("frequency:") ? "frequencies"
      : taskId.startsWith("last-service:") ? "last-services" : dirtyCategories.includes("transport") ? "transport-sources" : "other-sources";
    const finishDebug = beginVerdictDebugTask(system, taskId, { categories: dirtyCategories, source });
    const timed = taskId === "food-markets" || taskId === "cinema-access";
    const started = timed ? performance.now() : undefined;
    taskErrors.delete(taskId);
    pendingTasks.add(taskId);
    activeCriteriaTasks.set(taskId, dirtyCategories);
    updateLoadingState();
    const completion = promise
      .then((value) => {
        if (token !== requestToken || taskPromises.get(taskId) !== completion) { finishDebug("cancelled"); return; }
        apply(value);
        taskErrors.delete(taskId);
        markCriteriaDirty(dirtyCategories);
        scheduleRecompute();
        finishDebug("ready");
      })
      .catch((cause: unknown) => {
        if (token !== requestToken || taskPromises.get(taskId) !== completion) {
          finishDebug("cancelled");
          return;
        }
        finishDebug(cause instanceof Error && cause.name === "AbortError" ? "cancelled" : "error");
        if (taskId === "backend-verdict") backendVerdictReady.value = true;
        taskErrors.set(taskId, {
          categories: dirtyCategories,
          cause: cause instanceof Error ? cause : new Error("neighborhood-source-unavailable"),
          source,
          report: reportError,
          retry,
        });
        markCriteriaDirty(dirtyCategories);
        scheduleRecompute();
      })
      .finally(() => {
        if (token !== requestToken || taskPromises.get(taskId) !== completion) return;
        if (started !== undefined) datasetDurations.set(taskId, Math.round(performance.now() - started));
        pendingTasks.delete(taskId);
        taskPromises.delete(taskId);
        activeCriteriaTasks.delete(taskId);
        updateLoadingState();
      });
    taskPromises.set(taskId, completion);
    return completion;
  }

  function updateLoadingState(): void {
    isLoading.value = pendingTasks.size > 0;
    const failure = [...taskErrors.values()].find((entry) => entry.report);
    error.value = failure?.cause;
    errorSource.value = failure?.source;
    criterionRevision.value += 1;
  }

  function isRouteTask(taskId: string, categoryId: NeighborhoodCategoryId): boolean {
    if (categoryId === "transport") {
      return taskId.startsWith("journey:") || taskId.startsWith("noctilien:");
    }
    if (categoryId === "nature-leisure") return taskId === "green-space-routes";
    if (categoryId === "health") return taskId === "hospital-routes";
    return false;
  }

  function isDatasetLoading(datasetId: string, categoryId: NeighborhoodCategoryId): boolean {
    if (datasetId === "transport-bootstrap") {
      return !options.network.value && options.stationsLoading?.value === true;
    }
    if (datasetId === "osm-places") return pendingTasks.has("places");
    if (datasetId === "osm-green-space-footprints") return pendingTasks.has(datasetId);
    if (datasetId === "shopping-centres") return pendingTasks.has("shopping-centres");
    if (datasetId === "supermarket-footprints") return pendingTasks.has("supermarket-footprints");
    if (datasetId === "neighborhood-verdict") return pendingTasks.has("backend-verdict");
    if (datasetId === "neighborhood-green-spaces") {
      return pendingTasks.has("backend-verdict") || pendingTasks.has("green-space-routes");
    }
    if (datasetId === "heavy-access") return options.heavyCandidatesLoading?.value === true;
    if (datasetId === "service-quality") return options.serviceQualityLoading?.value === true;
    if (datasetId === "gtfs-frequency") {
      return [...activeTimetableTasks].some(taskId => pendingTasks.has(taskId));
    }
    if (datasetId === "walking-routes") return options.walkingRoutesLoading?.value === true;
    if (datasetId === "navitia-journeys") {
      return [...pendingTasks].some((taskId) => isRouteTask(taskId, categoryId));
    }
    return false;
  }

  function isDatasetFailed(datasetId: string, categoryId: NeighborhoodCategoryId): boolean {
    if (datasetId === "transport-bootstrap") {
      return !options.network.value && options.failedCriteria?.value.includes(categoryId) === true;
    }
    if (datasetId === "osm-places") return taskErrors.has("places");
    if (datasetId === "osm-green-space-footprints") return taskErrors.has(datasetId);
    if (datasetId === "shopping-centres") return taskErrors.has("shopping-centres");
    if (datasetId === "supermarket-footprints") return taskErrors.has("supermarket-footprints");
    if (datasetId === "neighborhood-verdict") return taskErrors.has("backend-verdict");
    if (datasetId === "neighborhood-green-spaces") return taskErrors.has("green-space-routes");
    if (datasetId === "heavy-access") {
      if (options.heavyCandidatesError !== undefined) return Boolean(options.heavyCandidatesError.value);
      return options.failedCriteria?.value.includes(categoryId) === true
        && (options.heavyCandidates?.value ?? heavyCandidates.value).length === 0;
    }
    if (datasetId === "service-quality") {
      return options.failedCriteria?.value.includes(categoryId) === true
        && !options.serviceQuality?.value;
    }
    if (datasetId === "gtfs-frequency") {
      return [...taskErrors.entries()].some(([taskId, entry]) =>
        activeTimetableTasks.has(taskId)
          && entry.categories.includes(categoryId));
    }
    if (datasetId === "walking-routes") {
      return options.failedCriteria?.value.includes(categoryId) === true
        && Object.keys({ ...walkingRoutes.value, ...(options.walkingRoutes?.value ?? {}) }).length === 0;
    }
    if (datasetId === "navitia-journeys") {
      return [...taskErrors.entries()].some(([taskId, entry]) =>
        isRouteTask(taskId, categoryId) && entry.categories.includes(categoryId));
    }
    return false;
  }

  function datasetDiagnostics(datasetId: string, category?: NeighborhoodCategoryResult) {
    if (datasetId === "neighborhood-verdict" || datasetId === "osm-green-space-footprints") {
      const taskId = datasetId === "neighborhood-verdict" ? "backend-verdict" : datasetId;
      return { error: taskErrors.get(taskId)?.cause.message };
    }
    if (datasetId === "passenger-satisfaction") {
      const coverage = category?.passengerSatisfaction;
      return {
        durationMs: pendingTasks.has(datasetId) ? undefined : datasetDurations.get(datasetId),
        source: PASSENGER_SATISFACTION_SOURCE,
        error: taskErrors.get(datasetId)?.cause.message,
        satisfactionCoverage: coverage && { coverage: coverage.coverage, covered: coverage.covered, total: coverage.total },
      };
    }
    if (datasetId !== "food-markets" && datasetId !== "cinema-access") return {};
    const venue = datasetId === "food-markets" ? foodMarkets.value : cinemas.value;
    return {
      durationMs: pendingTasks.has(datasetId) ? undefined : datasetDurations.get(datasetId),
      source: venue?.source,
      error: taskErrors.get(datasetId)?.cause.message ?? venue?.error,
    };
  }

  function currentDatasetStatus(
    datasetId: string,
    maxAgeMs: number | undefined,
    categoryId: NeighborhoodCategoryId,
  ): NeighborhoodDatasetStatus {
    if (datasetId === "passenger-satisfaction") {
      if (pendingTasks.has(datasetId)) return "loading";
      if (taskErrors.has(datasetId)) return "error";
      const coverage = result.value.categories.find(category => category.id === categoryId)?.passengerSatisfaction;
      if (coverage?.coverage === "loading") return "loading";
      if (coverage?.coverage === "stale") return "stale";
      return coverage?.covered ? "ready" : "missing";
    }
    if (isDatasetLoading(datasetId, categoryId)) return "loading";
    if (isDatasetFailed(datasetId, categoryId)) return "error";
    if (datasetId === "food-markets" || datasetId === "cinema-access") {
      if (pendingTasks.has(datasetId)
        || (datasetId === "food-markets" && pendingTasks.has("food-market-transit"))
        || (datasetId === "cinema-access" && options.calendarReady?.value === false)) return "loading";
      const venue = datasetId === "food-markets" ? foodMarkets.value : cinemas.value;
      return taskErrors.has(datasetId) ? "error" : venue?.status ?? "missing";
    }
    if (datasetId === "transport-bootstrap") return options.network.value ? "ready" : "missing";
    if (datasetId === "osm-places") return placesLoaded.value ? "ready" : "missing";
    if (datasetId === "osm-green-space-footprints") return greenSpaceFootprints.value ? "ready" : "missing";
    if (datasetId === "shopping-centres") return shoppingCentresLoaded.value ? "ready" : "missing";
    if (datasetId === "supermarket-footprints") return supermarketFootprintsLoaded.value ? "ready" : "missing";
    if (datasetId === "neighborhood-green-spaces") {
      return backendVerdict.value?.nearbyGreenSpaces !== undefined ? "ready" : "missing";
    }
    if (datasetId === "heavy-access") {
      return (options.heavyCandidates?.value ?? heavyCandidates.value).length > 0 ? "ready" : "missing";
    }
    if (datasetId === "neighborhood-verdict") {
      const backendCategory = backendVerdict.value?.categories.find((entry) => entry.id === categoryId);
      if (backendCategory?.status === "stale") return "stale";
      if (backendCategory?.status !== "available") return "missing";
      // The backend has already evaluated the relevant official sources. Annual
      // observations do not expire 24h after their compiled artifact was written.
      return "ready";
    }
    if (datasetId === "service-quality") {
      const quality = options.serviceQuality?.value;
      return quality ? quality.sources.some(source => source.freshness.status === "stale") ? "stale" : "ready" : "missing";
    }
    if (datasetId === "gtfs-frequency") return frequencyResults.size > 0 ? "ready" : "missing";
    if (datasetId === "walking-routes") {
      const routeCount = Object.keys({ ...walkingRoutes.value, ...(options.walkingRoutes?.value ?? {}) }).length;
      return routeCount > 0 ? "ready" : "missing";
    }
    if (datasetId === "navitia-journeys") {
      const hasJourneys = categoryId === "transport"
        ? chateletJourneys.value.length > 0 || journeyBenchmarks.value.some((benchmark) => benchmark.journeys.length > 0) || noctilienJourneys.value.length > 0
        : categoryId === "nature-leisure"
          ? greenSpaceJourneys.value.length > 0
          : categoryId === "health"
            ? Object.values(hospitalJourneys.value).some((journeys) => (journeys?.length ?? 0) > 0)
            : false;
      return hasJourneys ? "ready" : "missing";
    }
    return "missing";
  }

  function abortActiveRequests(abortOriginSources = true): void {
    hospitalDiscoveryController?.abort();
    greenSpaceController?.abort();
    greenSpaceController = undefined;
    venuesController?.abort();
    venuesController = undefined;
    noctilienController?.abort();
    noctilienController = undefined;
    for (const [key, request] of topologyRequests) {
      request.controller.abort();
      topologyRequests.delete(key);
    }
    if (abortOriginSources) {
      for (const [key, request] of placeRequests) {
        request.controller.abort();
        placeRequests.delete(key);
      }
      for (const [key, request] of verdictRequests) {
        request.controller.abort();
        verdictRequests.delete(key);
      }
    }
    for (const [key, request] of shoppingCentreRequests) {
      request.controller.abort();
      shoppingCentreRequests.delete(key);
    }
    for (const [key, request] of supermarketFootprintRequests) {
      request.controller.abort();
      supermarketFootprintRequests.delete(key);
    }
    for (const [key, request] of journeyRequests) {
      request.controller.abort();
      journeyRequests.delete(key);
    }
    for (const [key, request] of frequencyRequests) {
      request.controller.abort();
      frequencyRequests.delete(key);
    }
    for (const [key, request] of lastServiceRequests) {
      request.controller.abort();
      lastServiceRequests.delete(key);
    }
    for (const request of eveningRequests.values()) request.abort();
    eveningRequests.clear();
  }

  watch(
    () => [
      options.origin.value?.lon,
      options.origin.value?.lat,
      options.network.value,
      options.stationsLoading?.value,
      options.stations.value.map((entry) => entry.id).join(","),
      resolveNearbyJourneyDateTime(options.journeyDateTime),
      resolveNearbyJourneyDateTime(options.nightJourneyDateTime),
      options.journeyDepartureTime?.value,
      options.nightDepartureTime?.value,
      options.gtfsVersion?.value,
      options.calendarReady?.value,
      options.timetableDate?.value,
    ] as const,
    () => {
      markCriteriaDirty(["transport"]);
      recompute();
      scheduleRefresh();
    },
    { immediate: true },
  );
  watch(
    () => Object.entries(options.walkingRoutes?.value ?? {})
      .map(([id, route]) => `${id}:${route?.durationSeconds ?? ""}:${route?.distanceMeters ?? ""}`)
      .join(","),
    () => {
      markCriteriaDirty(ROUTE_CRITERIA);
      scheduleRecompute();
    },
  );
  watch(
    () => backendVerdictReady.value,
    (ready) => { if (ready) loadTransportLineDetails(); },
  );
  watch(
    () => (options.heavyCandidates?.value ?? heavyCandidates.value)
      .map((candidate) => `${candidate.id}:${candidate.lines.map((line) => line.id).join("|")}:${candidate.access.totalSeconds}`)
    .join(","),
    () => {
      markCriteriaDirty(["transport"]);
      scheduleRecompute();
      loadTransportLineDetails();
    },
  );
  watch(
    () => [options.heavyCandidatesLoading?.value, options.heavyCandidatesError?.value] as const,
    () => {
      markCriteriaDirty(["transport"]);
      scheduleRecompute();
    },
  );
  watch(() => eveningTargets.value.map(target => target.key).join("|"), () => loadTransportLineDetails());
  if (options.heavyCandidatesPreview) {
    watch(() => options.heavyCandidatesPreview?.value, () => {
      markCriteriaDirty(["transport"]);
      scheduleRecompute();
    });
  }
  watch(
    () => options.stationsLoading?.value,
    () => {
      if (options.origin.value && !options.network.value && !journeyBenchmarks.value.some((benchmark) => benchmark.id === "chatelet")) {
        chateletJourneyStatus.value = options.stationsLoading?.value === true ? "loading" : "unavailable";
      }
      if (options.origin.value && options.stationsLoading?.value !== true) {
        journeyBenchmarks.value = journeyBenchmarks.value.map((benchmark) =>
          benchmark.status === "loading" && !pendingTasks.has(`journey:${benchmark.id}`)
            ? { ...benchmark, status: "unavailable" }
            : benchmark,
        );
      }
      markCriteriaDirty(["transport"]);
      scheduleRecompute();
    },
  );
  watch(
    () => options.personalJourneys?.value,
    () => { markCriteriaDirty(["transport"]); scheduleRecompute(); },
  );
  watch(
    () => options.serviceQuality?.value,
    () => {
      markCriteriaDirty(["transport"]);
      scheduleRecompute();
    },
  );

  onBeforeUnmount(() => {
    disposed = true;
    requestToken += 1;
    refreshQueued = false;
    satisfactionController?.abort();
    abortActiveRequests();
  });

  const criteria = computed<NeighborhoodCriterionState[]>(() => {
    // Keep the task map non-reactive; this revision is incremented once for
    // each batched task-state update and is the only dependency needed here.
    criterionRevision.value;
    return NEIGHBORHOOD_CRITERION_REGISTRY.map((definition) => {
      const category = result.value.categories.find((candidate) => candidate.id === definition.id);
      const taskLoading = (definition.id === "transport" && (
        options.heavyCandidatesLoading?.value === true
        || options.stationsLoading?.value === true
        || options.serviceQualityLoading?.value === true
      ))
        || (PLACES_CRITERIA.includes(definition.id) && options.walkingRoutesLoading?.value === true)
        || [...activeCriteriaTasks.values()].some((ids) => ids.includes(definition.id));
      const failed = options.failedCriteria?.value.includes(definition.id) === true
        || [...taskErrors.values()].some((entry) => entry.categories.includes(definition.id));
      const datasets = definition.datasets.filter(dataset => dataset.id !== "passenger-satisfaction" || options.fetchPassengerSatisfaction).map((dataset) => ({
        ...dataset,
        id: dataset.id === "navitia-journeys" && options.journeySource === "gtfs" ? "gtfs-journeys" : dataset.id,
        status: currentDatasetStatus(dataset.id, dataset.maxAgeMs, definition.id),
        ...datasetDiagnostics(dataset.id, category),
      } satisfies typeof dataset & { status: NeighborhoodDatasetStatus })).filter(dataset =>
        // Loaded categories with no documentary facts do not consume this
        // optional source. Keep real loading/errors and mandatory coverage.
        dataset.id !== "neighborhood-verdict" || dataset.required || dataset.status !== "missing"
          || !backendVerdictReady.value || !backendVerdict.value);
      const categoryHasUsableData = Boolean(category?.available
        || category?.positiveFacts.length
        || category?.negativeFacts.length
        || category?.neutralFacts.length);
      const loading = datasets.some((dataset) => dataset.required && dataset.status === "loading")
        || (taskLoading && !categoryHasUsableData)
        || (datasets.some((dataset) => dataset.status === "loading") && !categoryHasUsableData);
      const datasetFailed = datasets.some((dataset) => dataset.status === "error");
      const categoryFailed = failed || datasetFailed;
      const staleDataset = datasets.some((dataset) => dataset.status === "stale");
      const status: NeighborhoodCriterionStatus = loading
        ? "loading"
        : categoryFailed
          ? category?.available ? "degraded" : "error"
        : staleDataset
          ? category?.available ? "degraded" : "unavailable"
        : category?.available
          ? "ready"
          : category?.neutralFacts.length || category?.positiveFacts.length || category?.negativeFacts.length
            ? "degraded"
            : "unavailable";
      return {
        id: definition.id,
        status,
        score: category?.score,
        confidence: status === "ready" ? 1 : status === "degraded" ? 0.5 : 0,
        reasons: [
          ...(category?.positiveFacts ?? []),
          ...(category?.negativeFacts ?? []),
          ...(category?.neutralFacts ?? []),
        ],
        datasets,
      };
    });
  });
  const loadingCriteria = computed(() => criteria.value.filter((criterion) => criterion.status === "loading").map((criterion) => criterion.id));
  const completedCriteria = computed(() => criteria.value.filter((criterion) => criterion.status !== "loading").map((criterion) => criterion.id));
  const degradedCriteria = computed(() => criteria.value.filter((criterion) => criterion.status === "degraded" || criterion.status === "error").map((criterion) => criterion.id));

  return {
    result: shallowReadonly(result),
    countStructuralLinesFor(heavyCandidates: readonly NearbyHeavyTransportCandidate[]) {
      return buildTransportFactsContext({
        stations: options.stations.value,
        stationsLoaded: Boolean(options.network.value),
        places: [],
        placesLoaded: false,
        heavyCandidates,
        backendVerdict: effectiveBackendVerdict.value,
      }).structuralLineCount;
    },
    journeyPreview: computed(() => {
      const run = benchmarkRun.value;
      const origin = options.origin.value;
      if (!run || !origin || run.origin.lat !== origin.lat || run.origin.lon !== origin.lon || !run.destinations.length) return undefined;
      const benchmarks = journeyBenchmarks.value;
      const hasChatelet = benchmarks.some(benchmark => benchmark.id === "chatelet");
      return { ...run, benchmarks: hasChatelet ? benchmarks : [{ id: "chatelet", label: "Châtelet", journeys: [], status: "unavailable" as const }, ...benchmarks],
        active: benchmarks.some(benchmark => benchmark.status === "loading") };
    }),
    transportPending: computed(() => {
      criterionRevision.value;
      return [...activeCriteriaTasks].filter(([, categories]) => categories.includes("transport")).map(([id]) => id);
    }),
    /** Evaluated only by the opt-in verdict diagnostic panel. */
    diagnostics: computed(() => {
      criterionRevision.value;
      return {
        pendingTasks: [...pendingTasks],
        foodMarkets: foodMarkets.value,
        marketTransit: marketTransit.value,
        cinemas: cinemas.value,
        errors: [...taskErrors].map(([taskId, entry]) => ({ taskId, source: entry.source,
          categories: entry.categories, name: entry.cause.name, message: entry.cause.message })),
        lineTargets: getRelevantLineTargets(options.stations.value, options.heavyCandidates?.value ?? heavyCandidates.value),
        frequencies: [...frequencyProfiles.value.values()],
        topologies: [...lineTopologies.value].map(([lineId, topology]) => ({ lineId, available: Boolean(topology), stations: topology?.stations.length })),
        lastServices: [...lastServiceByLine.value.entries()],
        eveningServices: eveningServices.value,
        benchmarks: journeyBenchmarks.value,
        noctilienJourneys: noctilienJourneys.value,
        backendVerdict: backendVerdict.value,
      };
    }),
    places: readonly(places),
    placesLoaded: readonly(placesLoaded),
    effectiveWalkingRoutes,
    /** Public GPE metadata is also consumed by the heavy-access resolver. */
    backendVerdict: readonly(backendVerdict),
    greenSpaceJourneys,
    greenSpaceSiteBoundaries,
    prepareGreenSpaces(focus: string | undefined) {
      preferredGreenSpace = focus?.match(/^nature:(?:park|woodland):(.+)$/u)?.[1];
      const origin = options.origin.value;
      const verdict = backendVerdict.value;
      if (focus && origin && backendVerdictReady.value && neighborhoodOriginKey(origin) === activeOriginKey) {
        startGreenSpaceLoad(origin, verdict?.nearbyGreenSpaces ?? [], resolveNearbyJourneyDateTime(options.journeyDateTime), requestToken);
      }
    },
    backendVerdictReady: readonly(backendVerdictReady),
    isLoading: readonly(isLoading),
    error: readonly(error),
    errorSource: readonly(errorSource),
    transportErrorSource: computed(() => {
      criterionRevision.value;
      const retryable = [...taskErrors.values()].filter(entry => entry.retry);
      return (retryable.find(entry => entry.source !== "satisfaction") ?? retryable[0])?.source;
    }),
    gtfsCoverageMissing: computed(() => {
      criterionRevision.value;
      return [...taskErrors.values()].some(entry => entry.cause instanceof NeighborhoodGtfsCoverageError);
    }),
    updatedAt: readonly(updatedAt),
    criteria,
    loadingCriteria,
    completedCriteria,
    degradedCriteria,
    globalScore: computed(() => result.value.score),
    confidence: computed(() => result.value.coverageRatio),
    isComplete: computed(() => loadingCriteria.value.length === 0),
    refresh,
    retryFailedTransport,
    waitForTransport,
  };
}

function resolveChateletDestination(network: TransportMapNetwork | undefined): GlobalMapStation | undefined {
  if (!network) return undefined;
  return [...network.stations]
    .filter((station) => isHeavyTransportStation(network, station))
    .filter((station) => {
      const name = normalizeScoreText(station.name);
      return name.includes("chatelet") || name.includes("les halles");
    })
    .sort((left, right) => {
      const leftName = normalizeScoreText(left.name);
      const rightName = normalizeScoreText(right.name);
      // Prefer the canonical Châtelet–Les Halles stop area to an individual
      // quay. A quay can be several hundred metres away and makes the
      // benchmark depend on the selected platform rather than on the actual
      // central destination.
      const leftCanonical = leftName.includes("chatelet") && leftName.includes("les halles") ? 0 : leftName === "chatelet" ? 1 : leftName.includes("chatelet") ? 2 : 3;
      const rightCanonical = rightName.includes("chatelet") && rightName.includes("les halles") ? 0 : rightName === "chatelet" ? 1 : rightName.includes("chatelet") ? 2 : 3;
      const leftPhysical = left.id.includes("monomodalStopPlace") ? 0 : 1;
      const rightPhysical = right.id.includes("monomodalStopPlace") ? 0 : 1;
      return leftCanonical - rightCanonical
        || leftPhysical - rightPhysical
        || Number(right.isHub) - Number(left.isHub)
        || right.lineIds.length - left.lineIds.length
        || left.id.localeCompare(right.id);
    })[0];
}

interface JourneyBenchmarkDestination extends Pick<GlobalMapStation, "id" | "lon" | "lat"> {
  label: string;
  stationLabel?: string;
  destinationRef?: string;
}

function resolveJourneyBenchmarks(network: TransportMapNetwork | undefined): JourneyBenchmarkDestination[] {
  if (!network) return [];
  const destinations: JourneyBenchmarkDestination[] = [];
  const chatelet = resolveChateletDestination(network);
  if (chatelet) destinations.push({
    ...chatelet,
    id: "chatelet",
    label: "Châtelet",
    destinationRef: resolveNavitiaStopAreaReference(chatelet),
  });

  destinations.push(...resolveReferenceBenchmarkDestinations(network));
  return destinations;
}

function resolveNavitiaStopAreaReference(
  station: Pick<GlobalMapStation, "rawRefs">,
): string | undefined {
  return getOfficialStationReference(station);
}

const NOCTILIEN_PROBE_MAX_METERS = 2_500;
const NOCTILIEN_PROBE_LIMIT = 16;

function resolveNoctilienTargets(
  network: TransportMapNetwork | undefined,
  origin: Pick<GeocoderPoint, "lon" | "lat">,
): Array<Pick<GlobalMapStation, "id" | "lon" | "lat">> {
  if (!network) return [];
  return network.stations
    .filter((station) => station.lineIds.some((lineId) => network.linesById.get(lineId)?.mode === "NOCTILIEN"))
    .map((station) => ({
      station,
      distance: getDistanceMeters(origin, station),
    }))
    .filter((candidate) => candidate.distance <= NOCTILIEN_PROBE_MAX_METERS)
    .sort((left, right) => left.distance - right.distance || left.station.name.localeCompare(right.station.name, "fr"))
    .slice(0, NOCTILIEN_PROBE_LIMIT)
    .map(({ station }) => station);
}

function getDistanceMeters(
  origin: Pick<GeocoderPoint, "lon" | "lat">,
  destination: Pick<GlobalMapStation, "lon" | "lat">,
): number {
  const latMeters = (destination.lat - origin.lat) * 111_320;
  const lonMeters = (destination.lon - origin.lon) * 111_320 * Math.cos((origin.lat * Math.PI) / 180);
  return Math.sqrt(latMeters ** 2 + lonMeters ** 2);
}

function isHeavyTransportStation(
  network: TransportMapNetwork,
  station: GlobalMapStation,
): boolean {
  return station.lineIds.some((lineId) => {
    const mode = network.linesById.get(lineId)?.mode;
    return Boolean(mode && NEARBY_HEAVY_TRANSPORT_MODES.includes(mode));
  });
}

function journeyCacheKey(
  originKey: string,
  destinationId: string,
  destination: Pick<GlobalMapStation, "id" | "lon" | "lat"> & { destinationRef?: string },
  datetime: string | undefined,
  kind = "day",
): string {
  return `nearby-route-v4:${kind}:${originKey}:${destinationId}:${destination.id}:${destination.destinationRef ?? ""}:${destination.lat.toFixed(5)}:${destination.lon.toFixed(5)}:${datetime?.trim() || "live"}`;
}

function hasNoctilienTransitSection(journey: NearbyJourney): boolean {
  return journey.sections.some((section) => {
    if (!isNearbyJourneyTransitSection(section)) return false;
    if (section.lineMode === "NOCTILIEN") return true;
    const references = [section.lineCode, ...(section.lineAliases ?? [])]
      .filter((value): value is string => Boolean(value?.trim()))
      .map((value) => normalizeScoreText(value).replace(/[^a-z0-9]+/gu, ""));
    return references.some((reference) => /^n\d+$/u.test(reference));
  });
}

function nearbyJourneyDeduplicationKey(journey: NearbyJourney): string {
  const id = journey.id?.trim();
  if (id) return `id:${id}`;

  // Navitia does not always expose journey.id for scheduled journeys. Do not
  // collapse every such response into the first line that happened to return:
  // the route identity is reconstructed from its stable visible sections.
  return JSON.stringify({
    durationSeconds: journey.durationSeconds,
    departureDateTime: journey.departureDateTime,
    arrivalDateTime: journey.arrivalDateTime,
    transferCount: journey.transferCount,
    sections: journey.sections.map((section) => ({
      type: section.type,
      mode: section.mode,
      durationSeconds: section.durationSeconds,
      departureDateTime: section.departureDateTime,
      arrivalDateTime: section.arrivalDateTime,
      lineId: section.lineId,
      lineCode: section.lineCode,
      lineAliases: section.lineAliases,
      lineMode: section.lineMode,
      fromStopPointId: section.fromStopPointId,
      toStopPointId: section.toStopPointId,
      fromName: section.fromName,
      toName: section.toName,
    })),
  });
}

interface NearbyFrequencyTarget {
  lineId: string;
  stationId?: string;
}

const NEIGHBORHOOD_FREQUENCY_WALKING_LIMIT_METERS = 10 * 80;

function getRelevantLineTargets(
  stations: readonly NearbyStationEntry[],
  candidates: readonly NearbyHeavyTransportCandidate[],
): NearbyFrequencyTarget[] {
  const heavyModes = new Set<GlobalMapMode>(["METRO", "RER", "TRAIN", "TRANSILIEN", "TRAM", "CABLE"]);
  const targets = new Map<string, NearbyFrequencyTarget>();
  const add = (lineId: string, stationId: string | undefined): void => {
    if (!targets.has(lineId)) targets.set(lineId, { lineId, stationId });
  };
  for (const entry of stations) {
    for (const line of entry.lines) {
      const lineDistance = entry.lineDistanceMeters?.[line.id] ?? entry.distanceMeters;
      if (!heavyModes.has(line.mode)
        || entry.lineInsideRadius?.[line.id] === false
        || lineDistance > NEIGHBORHOOD_FREQUENCY_WALKING_LIMIT_METERS) continue;
      const station = entry.memberStations.find((candidate) => candidate.lineIds.includes(line.id));
      add(line.id, station?.id ?? entry.station.id);
    }
  }
  for (const candidate of candidates) {
    for (const line of candidate.lines) {
      // Future stations have access journeys, but no operating GTFS timetable.
      if (candidate.futureProjectsByLine?.[line.id]) continue;
      if (heavyModes.has(line.mode)) add(line.id, candidate.station.id);
    }
  }
  return [...targets.values()].sort((left, right) => left.lineId.localeCompare(right.lineId));
}

function snapshotForOrigin(
  snapshot: NearbyNeighborhoodScoreSnapshot | undefined,
  originKey: string,
): NearbyNeighborhoodScoreSnapshot | undefined {
  if (!snapshot || Date.now() - snapshot.savedAt > 10 * 60_000) return undefined;
  return neighborhoodOriginKey(snapshot.origin) === originKey ? snapshot : undefined;
}

function hasMajorShoppingCentreScaleEvidence(
  centre: NeighborhoodShoppingCentreAccess,
  places: readonly NearbyPlace[],
): boolean {
  if (centre.areaM2 === undefined || centre.areaM2 >= MAJOR_SHOPPING_CENTRE_DETECTION_RULES.minimumMallSurfaceM2) {
    return true;
  }
  const supportingPlaces = places.filter((place) =>
    placeDistanceMeters(centre, place) <= MAJOR_SHOPPING_CENTRE_DETECTION_RULES.supportRadiusMeters);
  const shopCount = new Set(supportingPlaces.filter((place) => Boolean(place.tags?.shop)).map((place) => place.id)).size;
  const cinemaCount = supportingPlaces.filter((place) => place.tags?.amenity === "cinema").length;
  return shopCount >= MAJOR_SHOPPING_CENTRE_DETECTION_RULES.minimumNearbyShopCount || cinemaCount > 0;
}

function neighborhoodOriginKey(origin: Pick<GeocoderPoint, "lon" | "lat">): string {
  return `${origin.lat.toFixed(5)}:${origin.lon.toFixed(5)}`;
}

function normalizeScoreText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("fr-FR");
}

function freshnessStatus(generatedAt: string | undefined, maxAgeMs: number | undefined): NeighborhoodDatasetStatus {
  if (!generatedAt) return "missing";
  const timestamp = Date.parse(generatedAt);
  if (!Number.isFinite(timestamp)) return "missing";
  return maxAgeMs !== undefined && Date.now() - timestamp > maxAgeMs ? "stale" : "ready";
}

interface NeighborhoodScheduledRequest {
  run: (signal: AbortSignal) => Promise<unknown>;
  controller: AbortController;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  signal?: AbortSignal;
  priority: number;
  sequence: number;
  started: boolean;
  cleanup: () => void;
}

function createNeighborhoodRequestScheduler(maxConcurrency: number, timeoutMs?: number) {
  let active = 0;
  let sequence = 0;
  const queue: NeighborhoodScheduledRequest[] = [];

  const pump = (): void => {
    while (active < maxConcurrency && queue.length > 0) {
      queue.sort((left, right) => left.priority - right.priority || left.sequence - right.sequence);
      const request = queue.shift()!;
      if (request.signal?.aborted) {
        request.cleanup();
        request.reject(request.signal.reason ?? createNeighborhoodAbortError());
        continue;
      }
      request.started = true;
      active += 1;
      // Bound both the response and its body, even if a provider ignores abort.
      // A replaced batch must also release its slots immediately.
      const controller = request.controller;
      let onAbort: () => void;
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(controller.signal.reason ?? createNeighborhoodAbortError());
        controller.signal.addEventListener("abort", onAbort, { once: true });
        if (controller.signal.aborted) onAbort();
      });
      void Promise.race([
        aborted,
        Promise.resolve().then(() => {
          controller.signal.throwIfAborted();
          return runNetworkTask(request.run, controller.signal, timeoutMs);
        }),
      ])
        .then(request.resolve, request.reject)
        .finally(() => {
          controller.signal.removeEventListener("abort", onAbort);
          active -= 1;
          request.cleanup();
          pump();
        });
    }
  };

  function schedule<T>(
    run: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
    priority = 0,
  ): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? createNeighborhoodAbortError());
    return new Promise<T>((resolve, reject) => {
      const request = {} as NeighborhoodScheduledRequest;
      const onAbort = (): void => {
        request.controller.abort(signal?.reason ?? createNeighborhoodAbortError());
        if (request.started) return;
        const index = queue.indexOf(request);
        if (index >= 0) queue.splice(index, 1);
        request.cleanup();
        reject(signal?.reason ?? createNeighborhoodAbortError());
      };
      request.run = run;
      request.controller = new AbortController();
      request.resolve = (value) => resolve(value as T);
      request.reject = reject;
      request.signal = signal;
      request.priority = priority;
      request.sequence = sequence++;
      request.started = false;
      request.cleanup = () => signal?.removeEventListener("abort", onAbort);
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(request);
      pump();
    });
  }

  return { schedule };
}

function createNeighborhoodAbortError(): DOMException {
  return new DOMException("The operation was aborted", "AbortError");
}
