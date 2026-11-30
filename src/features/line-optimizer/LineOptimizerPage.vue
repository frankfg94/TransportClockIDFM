<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from "vue";
import { ArrowLeftRight, BookUser, Clock3, Footprints, House, RefreshCw, TramFront } from "lucide-vue-next";
import LineIconBadge from "../../components/LineIconBadge.vue";
import PlaceAutocompleteInput from "../transport-map/search/PlaceAutocompleteInput.vue";
import AdressBook from "../address-book/AdressBook.vue";
import { useI18n } from "../../i18n";
import { useLineOptimizer } from "./useLineOptimizer";
import type { LineOptimizerConfig } from "./optimizerConfig";
import type { LineOptimizerCandidate } from "./lineOptimizer";
import { createLineOptimizerTimeline } from "./lineOptimizerTimeline";
import OptimizerAnimatedValue from "./OptimizerAnimatedValue.vue";
import { turboSignature } from "../nearby-stations/travelTurbo";
import { itineraryStepAttributes } from "../line-map/globalTransportPlanItinerary";

const GlobalTransportPlanTravel = defineAsyncComponent(
  () => import("../line-map/GlobalTransportPlanTravel.vue"),
);

const props = defineProps<{ config: LineOptimizerConfig; title?: string; allowEndpointSwap?: boolean }>();
const { t, d, n } = useI18n();
const optimizer = useLineOptimizer(props.config);
const {
  originQuery,
  destinationQuery,
  originPoint,
  destinationPoint,
  reversed,
  settings,
  result,
  status,
  errorPhase,
  simulationTime,
  candidates,
  winner,
  now,
} = optimizer;
const genericConnectionLabels = computed(() => props.config.destinationOptimizer || reversed.value);
const addressSide = ref<"origin" | "destination">();
const useProviderWalk = computed({
  get: () => settings.value.walkSeconds === undefined,
  set: (value: boolean) => {
    settings.value.walkSeconds = value ? undefined : 90;
  },
});
const useProviderTransfer = computed({
  get: () => settings.value.transferSeconds === undefined,
  set: (value: boolean) => {
    settings.value.transferSeconds = value ? undefined : 180;
  },
});
const arrivalDelayMinutes = computed({
  get: () => settings.value.maxArrivalDelaySeconds / 60,
  set: (value: number) => {
    settings.value.maxArrivalDelaySeconds = value * 60;
  },
});
const departureWindowMinutes = computed({
  get: () => settings.value.departureWindowSeconds / 60,
  set: (value: number) => {
    settings.value.departureWindowSeconds = value * 60;
  },
});
const clock = (epoch: number) =>
  d(new Date(epoch), {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Paris",
  });
const duration = (seconds: number) =>
  t("lineOptimizer.minutes", { value: n(seconds / 60, { maximumFractionDigits: 1 }) });
const serviceLabel = (candidate: LineOptimizerCandidate) =>
  candidate.serviceType === "semi-direct"
    ? t("lineOptimizer.semiDirect")
    : candidate.serviceType === "omnibus"
      ? t("lineOptimizer.omnibus")
      : t("lineOptimizer.unknownStoppingPattern");
const timingLabel = (source: string) =>
  source === "realtime"
    ? t("lineOptimizer.realtime")
    : source === "estimated"
      ? t("lineOptimizer.estimated")
      : t("lineOptimizer.schedule");
const timeline = computed(() =>
  winner.value
    ? createLineOptimizerTimeline(winner.value, originPoint.value, destinationPoint.value)
    : undefined,
);
const itineraryIdentity = computed(() => winner.value ? turboSignature(winner.value.route) : "");
const legs = computed(() => timeline.value?.route.transitSections ?? []);
const connections = computed(() => timeline.value?.connections ?? []);
const accessWalk = computed(() =>
  timeline.value?.steps.find((step) => step.kind === "walk" && step.courseIndex === 0),
);
const finalWalk = computed(() =>
  timeline.value?.steps.find((step) => step.kind === "walk" && step.courseIndex === undefined),
);
const mapItinerary = computed(() =>
  timeline.value && originPoint.value && destinationPoint.value && winner.value
    ? {
        ...timeline.value,
        origin: originPoint.value,
        destination: destinationPoint.value,
        totalWaitSeconds: winner.value.totalWaitSeconds,
      }
    : undefined,
);
const remaining = computed(() =>
  winner.value ? duration(Math.max(0, (winner.value.leaveAt - now.value) / 1000)) : "",
);
</script>

<template>
  <main class="line-optimizer">
    <header class="line-optimizer__header">
      <span class="line-optimizer__eyebrow"
        ><TramFront :size="18" aria-hidden="true" /> {{ t("lineOptimizer.eyebrow") }}</span
      >
      <h1>{{ title || (config.destinationOptimizer ? t("lineOptimizer.velizyTitle") : t("lineOptimizer.title", { line: config.lineCode })) }}</h1>
      <p>
        {{
          config.destinationOptimizer ? t(title ? "lineOptimizer.customDescription" : "lineOptimizer.velizyDescription") : t(reversed ? "lineOptimizer.reverseDescription" : "lineOptimizer.description", {
            line: config.lineCode,
            connection: config.connectingLineCode,
            station: config.transferName,
          })
        }}
      </p>
    </header>

    <form class="line-optimizer__form" @submit.prevent="optimizer.refresh()">
      <div class="line-optimizer__addresses" :class="{ 'line-optimizer__addresses--swap': allowEndpointSwap }">
        <div class="line-optimizer__field">
          <label for="optimizer-origin">{{ t("lineOptimizer.origin") }}</label>
          <div class="line-optimizer__address-control">
            <PlaceAutocompleteInput
              id="optimizer-origin"
              v-model="originQuery"
              required
              @select="optimizer.selectPoint($event, 'origin')"
            /><button
              type="button"
              :aria-label="t('lineOptimizer.originBook')"
              @click="addressSide = 'origin'"
            >
              <BookUser :size="20" aria-hidden="true" />
            </button>
          </div>
          <small v-if="originPoint?.label">{{ originPoint.label }}</small>
        </div>
        <button
          v-if="allowEndpointSwap"
          class="line-optimizer__swap"
          type="button"
          :aria-label="t('lineOptimizer.swapEndpoints')"
          :title="t('lineOptimizer.swapEndpoints')"
          @click="optimizer.swapEndpoints()"
        >
          <ArrowLeftRight :size="20" aria-hidden="true" />
        </button>
        <div class="line-optimizer__field">
          <label for="optimizer-destination">{{ t("lineOptimizer.destination") }}</label>
          <div class="line-optimizer__address-control">
            <PlaceAutocompleteInput id="optimizer-destination" v-model="destinationQuery" @select="optimizer.selectPoint($event, 'destination')" /><button
              type="button"
              :aria-label="t('lineOptimizer.destinationBook')"
              @click="addressSide = 'destination'"
            >
              <BookUser :size="20" aria-hidden="true" />
            </button>
          </div>
          <small v-if="destinationPoint?.label">{{ destinationPoint.label }}</small>
        </div>
      </div>
      <div class="line-optimizer__parameters">
        <label
          >{{ t("lineOptimizer.exitSeconds")
          }}<input
            v-model.number="settings.exitSeconds"
            type="number"
            min="0"
            max="3600"
            step="15"
            required
        /></label>
        <label
          >{{ t("lineOptimizer.walkSeconds")
          }}<input
            v-model.number="settings.walkSeconds"
            type="number"
            min="0"
            max="7200"
            step="15"
            :disabled="useProviderWalk"
            :required="!useProviderWalk"
        /></label>
        <label
          >{{ t(genericConnectionLabels ? "lineOptimizer.genericTransfer" : "lineOptimizer.transferSeconds")
          }}<input
            v-model.number="settings.transferSeconds"
            type="number"
            min="0"
            max="3600"
            step="15"
            :disabled="useProviderTransfer"
            :required="!useProviderTransfer"
        /></label>
        <label
          >{{ t(genericConnectionLabels ? "lineOptimizer.genericMargin" : "lineOptimizer.marginSeconds")
          }}<input
            v-model.number="settings.marginSeconds"
            type="number"
            min="0"
            max="600"
            step="15"
            required
        /></label>
      </div>
      <div class="line-optimizer__parameters">
        <label for="optimizer-simulation-time">{{ t("lineOptimizer.simulationTime") }}
          <input id="optimizer-simulation-time" v-model="simulationTime" type="time" />
          <small>{{ t("lineOptimizer.simulationHint") }}</small>
        </label>
      </div>
      <div class="line-optimizer__checks">
        <label
          ><input v-model="useProviderWalk" type="checkbox" />{{
            t("lineOptimizer.providerWalk")
          }}</label
        >
        <label
          ><input v-model="useProviderTransfer" type="checkbox" />{{
            t("lineOptimizer.providerTransfer")
          }}</label
        >
        <label v-if="config.destinationOptimizer"
          ><input v-model="settings.minimizeBusTransfers" type="checkbox" @change="optimizer.refresh()" />{{
            t("lineOptimizer.minimizeBusTransfers")
          }}</label
        >
        <label v-if="config.destinationOptimizer"
          ><input v-model="settings.limitConnections" type="checkbox" @change="optimizer.refresh()" />{{
            t("lineOptimizer.limitConnections")
          }}</label
        >
        <label v-if="!genericConnectionLabels"
          ><input v-model="settings.preferSemiDirect" type="checkbox" />{{
            t("lineOptimizer.preferSemiDirect")
          }}</label
        >
      </div>
      <details class="line-optimizer__advanced">
        <summary>{{ t("lineOptimizer.advanced") }}</summary>
        <div class="line-optimizer__parameters">
          <label v-if="!config.destinationOptimizer"
            >{{ t("lineOptimizer.arrivalDelay")
            }}<input v-model.number="arrivalDelayMinutes" type="number" min="0" max="60" required
          /></label>
          <label v-if="!genericConnectionLabels"
            >{{ t("lineOptimizer.semiDirectTolerance")
            }}<input
              v-model.number="settings.semiDirectWaitToleranceSeconds"
              type="number"
              min="0"
              max="600"
              step="15"
              required
          /></label>
          <label
            >{{ t("lineOptimizer.departureWindow")
            }}<input
              v-model.number="departureWindowMinutes"
              type="number"
              min="5"
              max="60"
              required
          /></label>
        </div>
      </details>
      <button class="line-optimizer__calculate" type="submit" :disabled="status === 'loading'">
        <RefreshCw
          :size="18"
          :class="{ 'line-optimizer__spin': status === 'loading' }"
          aria-hidden="true"
        />{{ t(status === "loading" ? "lineOptimizer.loading" : "lineOptimizer.calculate") }}
      </button>
    </form>

    <div class="line-optimizer__state" role="status" aria-live="polite">
      <p v-if="status === 'loading'">{{ t(winner ? "lineOptimizer.refreshingPrevious" : "lineOptimizer.loadingDetails") }}</p>
      <p v-else-if="status === 'error'" class="line-optimizer__error">
        {{
          t(
            winner ? "lineOptimizer.refreshFailedPrevious" : errorPhase === "simulation"
              ? "lineOptimizer.simulationInvalid" : errorPhase === "locations"
              ? "lineOptimizer.locationError"
              : "lineOptimizer.journeyError",
          )
        }}
      </p>
      <p v-else-if="status === 'empty' || (result && !winner)">
        {{ genericConnectionLabels ? t("lineOptimizer.genericEmpty") : t("lineOptimizer.empty", { line: config.lineCode, station: config.transferName }) }}
      </p>
      <p v-else-if="status === 'idle'">{{ t("lineOptimizer.idle") }}</p>
    </div>

    <section
      v-if="winner"
      class="line-optimizer__recommendation"
      :aria-label="t('lineOptimizer.recommendation')"
    >
      <p v-if="config.destinationOptimizer && settings.limitConnections && winner.route.transitSections.length > 2" class="line-optimizer__evidence">{{ t("lineOptimizer.limitConnectionsFallback") }}</p>
      <div class="line-optimizer__recommendation-head">
        <span>{{ t("lineOptimizer.recommendation") }}</span
        ><span class="line-optimizer__wait"
          ><Clock3 :size="16" aria-hidden="true" />{{
            t(genericConnectionLabels ? "lineOptimizer.genericWait" : "lineOptimizer.waitAtRer", { duration: duration(winner.waitSeconds) })
          }}</span
        >
      </div>
      <div class="line-optimizer__totals">
        <div>
          <span>{{ t("lineOptimizer.totalTravel") }}</span
          ><OptimizerAnimatedValue :value="duration((winner.arriveAt - winner.leaveAt) / 1000)" :itinerary="itineraryIdentity" /><small>{{ t("lineOptimizer.doorToDoor") }}</small>
        </div>
        <div>
          <span>{{ t("lineOptimizer.totalWaiting") }}</span
          ><OptimizerAnimatedValue :value="duration(winner.totalWaitSeconds)" :itinerary="itineraryIdentity" /><small>{{
            t(genericConnectionLabels ? "lineOptimizer.genericBreakdown" : "lineOptimizer.waitingBreakdown", { duration: duration(winner.waitSeconds) })
          }}</small>
        </div>
      </div>
      <h2>{{ t(simulationTime ? "lineOptimizer.simulatedLeaveAt" : "lineOptimizer.leaveAt", { time: clock(winner.leaveAt) }) }}</h2>
      <p>{{ t(simulationTime ? "lineOptimizer.simulatedWait" : "lineOptimizer.stayHome", { duration: remaining }) }}</p>
      <div class="line-optimizer__journey" :data-itinerary-id="timeline?.route.id">
        <div class="line-optimizer__chronology">
          <ol class="line-optimizer__timeline">
            <li v-bind="itineraryStepAttributes(timeline?.steps[0])">
              <House :size="22" aria-hidden="true" />
              <div>
                <OptimizerAnimatedValue :value="clock(winner.leaveAt)" :itinerary="itineraryIdentity" /><span>{{ t("lineOptimizer.leaveHome") }}</span
                ><small>{{
                  t("lineOptimizer.preparation", { duration: duration(settings.exitSeconds) })
                }}</small>
              </div>
            </li>
            <li v-if="accessWalk" v-bind="itineraryStepAttributes(accessWalk)">
              <Footprints :size="22" aria-hidden="true" />
              <div>
                <OptimizerAnimatedValue :value="clock(winner.walkAt)" :itinerary="itineraryIdentity" /><span>{{
                  t("lineOptimizer.walkTo", { station: legs[0]?.fromName ?? config.lineCode })
                }}</span
                ><small>{{ duration(winner.walkSeconds) }}</small>
              </div>
            </li>
            <template v-for="(course, index) in winner.courses" :key="index">
              <li
                v-for="step in connections[index]"
                v-bind="itineraryStepAttributes(step)"
                :key="step.kind"
                :data-connection-kind="step.kind"
                :data-course-index="index"
              >
                <Footprints v-if="step.kind === 'walk'" :size="22" aria-hidden="true" />
                <Clock3 v-else :size="22" aria-hidden="true" />
                <div>
                  <OptimizerAnimatedValue :value="clock(step.startAt)" :itinerary="itineraryIdentity" />
                  <span v-if="step.kind === 'walk'">{{
                    t("lineOptimizer.transferTo", { station: legs[index]?.fromName ?? "" })
                  }}</span>
                  <span v-else>{{
                    t("lineOptimizer.connectionWait", { duration: duration(step.durationSeconds) })
                  }}</span>
                  <small v-if="step.kind === 'walk'">{{ duration(step.durationSeconds) }}</small>
                  <small v-else>{{ legs[index]?.fromName }}</small>
                </div>
              </li>
              <li v-bind="itineraryStepAttributes(timeline?.transitSteps[index])">
                <LineIconBadge
                  v-if="legs[index]"
                  class="line-optimizer__line-badge"
                  :line="{
                    id: legs[index]!.lineId,
                    ref: legs[index]!.lineId,
                    label: legs[index]!.lineCode,
                    mode: legs[index]!.lineMode,
                    color: legs[index]!.lineColor,
                    textColor: legs[index]!.lineTextColor,
                  }"
                  compact
                  eager
                />
                <div>
                  <OptimizerAnimatedValue :value="clock(course.departure)" :itinerary="itineraryIdentity" />
                  <span
                    >{{
                      t("lineOptimizer.boardTram", {
                        line:
                          legs[index]?.lineMode === "RER"
                            ? t("lineOptimizer.rer", { line: legs[index]?.lineCode ?? "" })
                            : (legs[index]?.lineCode ?? ""),
                        direction:
                          course.direction ?? legs[index]?.direction ?? legs[index]?.toName ?? "",
                      })
                    }}<template v-if="index === winner.corridorIndex + 1 && legs[index]?.lineMode === 'RER'">
                      · {{ serviceLabel(winner) }}</template
                    ></span
                  >
                  <small
                    >{{
                      t("lineOptimizer.arriveTransfer", {
                        time: clock(course.arrival),
                        station: legs[index]?.toName ?? "",
                      })
                    }}
                    · {{ timingLabel(course.source) }}</small
                  >
                </div>
              </li>
            </template>
            <li v-if="finalWalk" v-bind="itineraryStepAttributes(finalWalk)" data-final-walk>
              <Footprints :size="22" aria-hidden="true" />
              <div>
                <OptimizerAnimatedValue :value="clock(finalWalk.startAt)" :itinerary="itineraryIdentity" />
                <span>{{
                  t("lineOptimizer.walkTo", {
                    station: destinationPoint?.label ?? destinationQuery,
                  })
                }}</span>
                <small>{{ duration(finalWalk.durationSeconds) }}</small>
              </div>
            </li>
            <li>
              <Clock3 :size="22" aria-hidden="true" />
              <div>
                <OptimizerAnimatedValue :value="clock(winner.arriveAt)" :itinerary="itineraryIdentity" /><span>{{
                  t("lineOptimizer.arrival", {
                    destination: destinationPoint?.label ?? destinationQuery,
                  })
                }}</span
                ><small>{{
                  t("lineOptimizer.totalDuration", {
                    duration: duration((winner.arriveAt - winner.leaveAt) / 1000),
                  })
                }}</small>
              </div>
            </li>
          </ol>
        </div>
        <div
          v-if="mapItinerary"
          class="line-optimizer__divider"
          role="separator"
          aria-orientation="vertical"
        />
        <GlobalTransportPlanTravel
          v-if="mapItinerary"
          class="line-optimizer__map"
          :itinerary="mapItinerary"
        />
      </div>
      <p class="line-optimizer__evidence">
        {{
          t("lineOptimizer.providerDurations", {
            walk: duration(winner.providerWalkSeconds),
            transfer: duration(winner.providerTransferSeconds),
          })
        }}
      </p>
      <p
        v-if="
          winner.transferSeconds < winner.providerTransferSeconds ||
          winner.walkSeconds < winner.providerWalkSeconds
        "
        class="line-optimizer__evidence"
      >
        {{ t("lineOptimizer.personalTiming") }}
      </p>
      <details v-if="winner.train.stopNames?.length" class="line-optimizer__stops">
        <summary>{{ t(genericConnectionLabels ? "lineOptimizer.genericStops" : "lineOptimizer.stops") }}</summary>
        <p>{{ winner.train.stopNames.join(" → ") }}</p>
      </details>
      <p class="line-optimizer__evidence">
        {{ t(result?.complete ? "lineOptimizer.coverageReady" : "lineOptimizer.coveragePartial") }}
      </p>
    </section>

    <section
      v-if="candidates.length > 1"
      class="line-optimizer__alternatives"
      :aria-label="t('lineOptimizer.alternatives')"
    >
      <h2>{{ t("lineOptimizer.alternatives") }}</h2>
      <div class="line-optimizer__table-wrap">
        <table>
          <thead>
            <tr>
              <th>{{ t("lineOptimizer.home") }}</th>
              <th>{{ config.destinationOptimizer ? t("lineOptimizer.genericFirst") : reversed ? t("lineOptimizer.rer", { line: config.connectingLineCode }) : config.lineCode }}</th>
              <th>{{ config.destinationOptimizer ? t("lineOptimizer.genericNext") : reversed ? config.lineCode : t("lineOptimizer.rer", { line: config.connectingLineCode }) }}</th>
              <th>{{ t(genericConnectionLabels ? "lineOptimizer.genericWaitColumn" : "lineOptimizer.wait") }}</th>
              <th>{{ t("lineOptimizer.arrivalColumn") }}</th>
              <th>{{ t("lineOptimizer.service") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="candidate in candidates.slice(1, 6)" :key="candidate.id">
              <td>{{ clock(candidate.leaveAt) }}</td>
              <td>{{ clock(candidate.tram.departure) }}</td>
              <td>{{ config.destinationOptimizer && candidate.courses.length === 1 ? "—" : clock(candidate.train.departure) }}</td>
              <td>{{ duration(candidate.waitSeconds) }}</td>
              <td>{{ clock(candidate.arriveAt) }}</td>
              <td>{{ candidate.route.transitSections[candidate.corridorIndex + 1]?.lineMode === "RER" ? serviceLabel(candidate) : "—" }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <footer class="line-optimizer__footer">
      <p v-if="result">
        {{
          t("lineOptimizer.updated", { time: clock(result.analyzedAt), count: result.courseCount })
        }}
      </p>
      <p>{{ t(config.destinationOptimizer ? (settings.minimizeBusTransfers ? "lineOptimizer.genericMethodMinBus" : "lineOptimizer.genericMethod") : reversed ? "lineOptimizer.reverseMethod" : "lineOptimizer.method") }}</p>
      <p v-if="config.destinationOptimizer && settings.limitConnections">{{ t("lineOptimizer.limitConnectionsMethod") }}</p>
      <p>{{ t(simulationTime ? "lineOptimizer.simulationActive" : "lineOptimizer.autoRefresh") }}</p>
    </footer>
    <AdressBook
      :open="Boolean(addressSide)"
      selection-mode
      :selection-description="t('lineOptimizer.bookDescription')"
      @close="addressSide = undefined"
      @select="
        (entry) => {
          optimizer.selectAddress(entry, addressSide ?? 'origin');
          addressSide = undefined;
        }
      "
    />
  </main>
</template>

<style scoped>
.line-optimizer {
  max-width: 1480px;
  margin: 0 auto;
  padding: var(--space-6) var(--space-4) 120px;
  color: var(--ink);
}
.line-optimizer__header {
  margin-bottom: var(--space-6);
}
.line-optimizer__eyebrow {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--idfm-blue);
  font-weight: 700;
}
h1 {
  font-size: clamp(2rem, 5vw, 3rem);
  margin: var(--space-2) 0;
  letter-spacing: -0.035em;
}
.line-optimizer__header p,
.line-optimizer__footer,
small {
  color: var(--muted);
}
.line-optimizer__form,
.line-optimizer__recommendation,
.line-optimizer__alternatives {
  padding: var(--space-6);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-card);
}
.line-optimizer__addresses {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-4);
}
.line-optimizer__addresses--swap {
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
}
.line-optimizer__swap {
  align-self: start;
  margin-top: 1lh;
  font-size: 0.95rem;
}
.line-optimizer__field {
  min-width: 0;
}
label {
  display: grid;
  gap: var(--space-2);
  font-size: 0.95rem;
  font-weight: 600;
}
.line-optimizer__address-control {
  display: flex;
  gap: var(--space-2);
}
input:not([type="checkbox"]) {
  width: 100%;
  min-width: 0;
  min-height: var(--control-height);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: var(--space-2) var(--space-3);
  color: var(--ink);
  background: var(--surface-soft);
  font: inherit;
}
input:disabled {
  opacity: 0.5;
}
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: var(--control-height);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: var(--space-2) var(--space-3);
  cursor: pointer;
  background: var(--surface-soft);
  color: var(--ink);
  font: inherit;
}
button:focus-visible,
input:focus-visible,
summary:focus-visible {
  outline: 3px solid var(--idfm-blue);
  outline-offset: 2px;
}
.line-optimizer__parameters {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-4);
  margin-top: var(--space-5);
}
.line-optimizer__checks {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4);
  margin-top: var(--space-4);
}
.line-optimizer__checks label {
  display: flex;
  align-items: center;
  font-weight: 400;
}
.line-optimizer__checks input {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}
.line-optimizer__advanced {
  margin: var(--space-4) 0;
}
summary {
  cursor: pointer;
  color: var(--muted);
}
.line-optimizer__calculate {
  background: var(--idfm-blue);
  color: var(--surface);
  font-weight: 700;
  width: 100%;
  margin-top: var(--space-4);
}
button:disabled {
  opacity: 0.65;
  cursor: wait;
}
.line-optimizer__state {
  min-height: var(--space-5);
}
.line-optimizer__error {
  color: var(--danger);
}
.line-optimizer__recommendation {
  margin-top: var(--space-4);
  border-top: 4px solid var(--idfm-blue);
}
.line-optimizer__totals {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-4);
  margin: var(--space-5) 0;
}
.line-optimizer__totals > div {
  display: grid;
  gap: var(--space-2);
  padding: var(--space-3);
  background: var(--surface-soft);
  border-radius: var(--radius-sm);
}
.line-optimizer__totals strong {
  font-size: 1.7rem;
  font-variant-numeric: tabular-nums;
}
.line-optimizer__totals small {
  line-height: 1.4;
}
.line-optimizer__recommendation-head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  justify-content: space-between;
  align-items: center;
  font-weight: 700;
  color: var(--idfm-blue);
}
.line-optimizer__wait {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  border-radius: var(--radius-pill);
  background: var(--surface-muted);
  padding: var(--space-2) var(--space-3);
}
h2 {
  margin: var(--space-4) 0 var(--space-2);
  font-size: 1.5rem;
}
.line-optimizer__timeline {
  list-style: none;
  padding: 0;
  margin: var(--space-6) 0;
  display: grid;
  gap: var(--space-4);
}
.line-optimizer__journey {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 1px minmax(0, 1.2fr);
  gap: var(--space-5);
  margin: var(--space-6) 0;
}
.line-optimizer__chronology {
  min-width: 0;
}
.line-optimizer__journey .line-optimizer__timeline {
  margin: 0;
}
.line-optimizer__divider {
  background: var(--border);
}
.line-optimizer__map {
  min-height: 560px;
  position: sticky;
  top: var(--space-4);
  align-self: start;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  overflow: hidden;
}
.line-optimizer__timeline li {
  display: grid;
  grid-template-columns: 58px minmax(0, 1fr);
  gap: var(--space-3);
}
.line-optimizer__timeline li > svg {
  color: var(--idfm-blue);
  margin-top: 2px;
}
.line-optimizer__timeline li div {
  display: grid;
  grid-template-columns: 95px minmax(0, 1fr);
  gap: var(--space-1) var(--space-3);
}
.line-optimizer__timeline small {
  grid-column: 2;
}
.line-optimizer__evidence {
  font-size: 0.9rem;
  color: var(--muted);
}
.line-optimizer__stops p {
  line-height: 1.7;
}
.line-optimizer__alternatives {
  margin-top: var(--space-5);
}
.line-optimizer__alternatives h2 {
  margin-top: 0;
}
.line-optimizer__table-wrap {
  overflow-x: auto;
}
table {
  border-collapse: collapse;
  width: 100%;
  font-variant-numeric: tabular-nums;
  font-size: 0.9rem;
}
th,
td {
  text-align: left;
  padding: var(--space-3) var(--space-2);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.line-optimizer__footer {
  font-size: 0.9rem;
  margin-top: var(--space-5);
  line-height: 1.6;
}
.line-optimizer__spin {
  animation: optimizer-spin 1s linear infinite;
}
@keyframes optimizer-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (max-width: 1000px) {
  .line-optimizer__journey {
    grid-template-columns: minmax(0, 1fr);
  }
  .line-optimizer__divider {
    height: 1px;
  }
  .line-optimizer__map {
    position: static;
    min-height: 500px;
  }
}
@media (max-width: 600px) {
  .line-optimizer__addresses {
    grid-template-columns: 1fr;
  }
  .line-optimizer__swap {
    justify-self: end;
    margin-top: 0;
  }
  .line-optimizer__swap svg {
    transform: rotate(90deg);
  }
  .line-optimizer__parameters {
    grid-template-columns: 1fr 1fr;
  }
  .line-optimizer__form,
  .line-optimizer__recommendation,
  .line-optimizer__alternatives {
    padding: var(--space-4);
  }
  .line-optimizer__timeline li div {
    grid-template-columns: 1fr;
  }
  .line-optimizer__timeline small {
    grid-column: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .line-optimizer__spin {
    animation: none;
  }
}
</style>
