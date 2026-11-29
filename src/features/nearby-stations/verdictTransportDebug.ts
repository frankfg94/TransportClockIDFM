import type { VerdictDebugTask } from "../../services/verdictDebugTimeline";

type Snapshot = Record<string, any>;
const observationFields = new Set(["observedAt", "generatedAt", "computedAt", "fetchedAt", "updatedAt", "timingObservedAt"]);
function stable(value: any): any {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort()
    .filter(key => !observationFields.has(key) && value[key] !== undefined).map(key => [key, stable(value[key])]));
  return value;
}

/** Same public projection in both environments; no requests or inferred
 * counterpart. Departure times, provider versions and every route are kept. */
export function projectVerdictTransportSnapshot(snapshot: Snapshot) {
  const transport = snapshot.result?.categories?.find((category: Snapshot) => category.id === "transport");
  const facts = transport ? ["positiveFacts", "negativeFacts", "neutralFacts"].flatMap(group =>
    (transport[group] ?? []).map((fact: Snapshot) => ({ ...fact, group }))) : [];
  return stable({
    context: { lon: snapshot.origin?.lon, lat: snapshot.origin?.lat, journeyDateTime: snapshot.journeyDateTime,
      nightJourneyDateTime: snapshot.nightJourneyDateTime, gtfsReference: snapshot.gtfsReference },
    transport, heavyCandidates: snapshot.heavyCandidates,
    benchmarks: snapshot.diagnostics?.benchmarks, frequencies: snapshot.diagnostics?.frequencies,
    lastServices: snapshot.diagnostics?.lastServices, eveningServices: snapshot.diagnostics?.eveningServices,
    noctilienJourneys: snapshot.diagnostics?.noctilienJourneys,
    lineTargets: snapshot.diagnostics?.lineTargets, futureProjects: snapshot.futureProjects,
    serviceQuality: snapshot.serviceQuality,
    factIds: facts.map((fact: Snapshot) => ({ id: fact.id, kind: fact.kind, label: fact.label, labelValues: fact.labelValues, group: fact.group })),
  });
}

export function compareVerdictTransportSnapshots(current: Snapshot, reference: Snapshot) {
  const a = projectVerdictTransportSnapshot(current), b = projectVerdictTransportSnapshot(reference);
  const differences: { path: string; current: unknown; reference: unknown }[] = [];
  let differenceCount = 0;
  function compare(left: any, right: any, path: string) {
    if (JSON.stringify(left) === JSON.stringify(right)) return;
    if (!left || !right || typeof left !== "object" || typeof right !== "object") {
      differenceCount++;
      if (differences.length < 200) differences.push({ path, current: left, reference: right });
      return;
    }
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) compare(left[key], right[key], `${path}/${key}`);
  }
  compare(a, b, "");
  const ids = (value: any) => new Set<string>((value.factIds ?? []).map((fact: Snapshot) => fact.id));
  const currentIds = ids(a), referenceIds = ids(b);
  return { status: differenceCount ? "different" as const : "equal" as const,
    sameContext: JSON.stringify(a.context) === JSON.stringify(b.context),
    revisions: { current: current.revision, reference: reference.revision }, differenceCount, differences,
    missingFacts: (b.factIds ?? []).filter((fact: Snapshot) => !currentIds.has(fact.id)),
    additionalFacts: (a.factIds ?? []).filter((fact: Snapshot) => !referenceIds.has(fact.id)),
  };
}

/** Completion and data quality are distinct. A resolved fallback or filtered
 * access must never be mistaken for a fully verified transport result. */
export function buildVerdictTransportIntegrity(snapshot: Snapshot, tasks: readonly VerdictDebugTask[]) {
  const workers = tasks.filter(task => task.system === "gtfs-worker" && task.status === "ready"
    && ["transport", "transport-benchmark", "night-transport"].includes(String(task.details?.purpose)));
  const matrices = workers.flatMap(task => Array.isArray(task.details?.steps) ? task.details.steps : [])
    .filter((step: Snapshot) => step.task === "walking-matrix");
  const degradedMatrices = matrices.filter((step: Snapshot) => Number(step.details?.estimated) > 0);
  const excludedAccesses = tasks.filter(task => task.system === "heavy-targets" && task.status === "ready")
    .flatMap(task => Array.isArray(task.details?.rejected) ? task.details.rejected
      .filter((entry: Snapshot) => entry.reason === "unverified-bus-walking-access")
      .map((entry: Snapshot) => ({ station: task.details?.station, stationName: task.details?.stationName,
        lineId: task.details?.lineId, lineCode: task.details?.lineCode, ...entry })) : []);
  const excludedFeeders = workers.flatMap(task => Array.isArray(task.details?.excludedFeederAccesses) ? task.details.excludedFeederAccesses : []);
  const benchmarks = snapshot.diagnostics?.benchmarks ?? [];
  const missingBenchmarks = benchmarks.filter((benchmark: Snapshot) => benchmark.status !== "loading" && !benchmark.journeys?.length)
    .map((benchmark: Snapshot) => ({ id: benchmark.id, status: benchmark.status }));
  const heavyRuns = tasks.filter(task => task.system === "heavy-transports" && task.task === "resolve");
  const initialCompleted = heavyRuns.some(task => task.details?.phase === "initial" && task.status === "ready");
  const currentHeavyRun = heavyRuns.at(-1);
  const refreshInProgress = Boolean(snapshot.loading?.heavy && initialCompleted && currentHeavyRun?.details?.phase === "refresh");
  const loading = snapshot.loading?.heavy || snapshot.loading?.stations || snapshot.loading?.serviceQuality
    || (snapshot.performance?.transitions?.at(-1)?.transportPending?.length ?? 0) > 0;
  const phases = [...new Set(matrices.map((step: Snapshot) => step.details?.phase ?? "unclassified"))].map(phase => {
    const steps = matrices.filter((step: Snapshot) => (step.details?.phase ?? "unclassified") === phase);
    const requests = new Map(steps.flatMap((step: Snapshot) => (step.details?.proxyRequests ?? []).map((request: Snapshot) => [request.requestId, request])));
    return { phase, consultations: steps.length,
      pairUsages: steps.reduce((sum: number, step: Snapshot) => sum + Number(step.details?.destinations ?? 0), 0),
      uniquePairs: steps.every((step: Snapshot) => Array.isArray(step.details?.pairIds))
        ? new Set(steps.flatMap((step: Snapshot) => step.details.pairIds)).size : undefined,
      proxyHttpRequests: steps.every((step: Snapshot) => Array.isArray(step.details?.proxyRequests)) ? requests.size : undefined,
      proxyFailures: [...requests.values()].filter((request: any) => request.cause !== "success"),
      // These reference upstream work, including server cache hits, not new HTTP requests.
      providerResponses: [...new Map(steps.flatMap((step: Snapshot) => (step.details?.providerResponses ?? [])
        .map((response: Snapshot) => [JSON.stringify([response.requestId, response.cacheState, response.cause, response.observedAt]), response]))).values()],
      estimatedPairUsages: steps.reduce((sum: number, step: Snapshot) => sum + Number(step.details?.estimated ?? 0), 0) };
  });
  const issues = [
    ...(snapshot.diagnostics?.errors ?? []).filter((error: Snapshot) => error.categories?.includes("transport"))
      .map((error: Snapshot) => ({ code: "transport-task-error", taskId: error.taskId, message: error.message })),
    ...(["heavy", "serviceQuality"] as const).filter(source => snapshot.error?.[source])
      .map(source => ({ code: "transport-source-error", source })),
    ...(snapshot.gtfsReference ? [{ code: "historical-gtfs", ...snapshot.gtfsReference }] : []),
    ...(degradedMatrices.length ? [{ code: "estimated-transport-walking", matrices: degradedMatrices.length,
      estimatedPairs: degradedMatrices.reduce((count: number, step: Snapshot) => count + Number(step.details?.estimated ?? 0), 0),
      reasons: [...new Set(degradedMatrices.flatMap((step: Snapshot) => step.details?.unavailabilityReasons ?? ["unspecified"]))] }] : []),
    ...(excludedAccesses.length ? [{ code: "excluded-unverified-bus-access", accesses: excludedAccesses }] : []),
    ...(excludedFeeders.length ? [{ code: "excluded-unverified-boarding-stops", accesses: excludedFeeders }] : []),
    ...(missingBenchmarks.length ? [{ code: "missing-benchmark-journeys", destinations: missingBenchmarks }] : []),
  ];
  return { status: loading ? "loading" as const : issues.length ? "degraded" as const : "complete" as const,
    calculation: { initialCompleted, initialInProgress: Boolean(snapshot.loading?.heavy && !initialCompleted),
      refreshInProgress, reason: currentHeavyRun?.details?.reason, phase: currentHeavyRun?.details?.phase },
    walkingVolumes: { semantics: "consultations and pair usages are cumulative; unique IDs deduplicate within each phase", phases },
    comparison: "not-compared", issues,
    counts: { benchmarks: benchmarks.length, readyBenchmarks: benchmarks.filter((benchmark: Snapshot) => Boolean(benchmark.journeys?.length)).length,
      heavyStations: snapshot.heavyCandidates?.length ?? 0, frequencies: snapshot.diagnostics?.frequencies?.length ?? 0,
      lastServices: snapshot.diagnostics?.lastServices?.length ?? 0 },
    walkingProviders: [...new Set(matrices.flatMap((step: Snapshot) => step.details?.providers ?? []))],
    walkingDatasetVersions: [...new Set(matrices.flatMap((step: Snapshot) => step.details?.datasetVersions ?? []))],
  };
}
