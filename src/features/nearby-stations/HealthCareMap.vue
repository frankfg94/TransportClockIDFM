<script setup lang="ts">
import { computed, ref } from "vue";
import type { GreenPoint } from "../../../shared/natureInCity";
import { useI18n } from "../../i18n";
import type { HealthCareAccess } from "./healthCareModel";
import VerdictPdfMap from "./VerdictPdfMap.vue";
import type { VerdictPdfMapContext } from "./verdictPdfMaps";
import { DEFAULT_VERDICT_PDF_OPTIONS, type VerdictPdfOptions } from "./verdictPdfReport";

const props = defineProps<{
  origin?: GreenPoint;
  originIcon?: string;
  accesses: readonly HealthCareAccess[];
  selectedKey?: string;
  accessMode?: HealthCareAccess["mode"];
  expanded?: boolean;
  options?: VerdictPdfOptions;
}>();
const emit = defineEmits<{ select: [key: string] }>();
const { t } = useI18n();
const map = ref<InstanceType<typeof VerdictPdfMap>>();
const context = computed<VerdictPdfMapContext>(() => ({
  origin: props.origin,
  originIcon: props.originIcon,
  healthAccesses: props.accesses,
  areas: [],
  selectedCodes: [],
  greenReferences: [],
  canopyReferences: [],
  greenAccesses: [],
  employmentHubs: [],
}));
const page = computed(() => ({
  id: "health-access-map",
  kind: "map" as const,
  mapType: "health-access" as const,
  title: t("nearbyStations.neighborhoodScore.pdfReport.healthAccessMap"),
  subtitle: t("nearbyStations.neighborhoodScore.pdfReport.healthAccessMapDescription"),
}));
// The renderer takes a snapshot on mount. Refresh it when the routes or address change.
const mapKey = computed(() => JSON.stringify(context.value));
defineExpose({ async waitUntilReady() { await map.value?.waitUntilReady(); } });
</script>

<template>
  <VerdictPdfMap :key="mapKey" ref="map" kind="health-access" :page="page" :context="context"
    :options="options ?? DEFAULT_VERDICT_PDF_OPTIONS" :expanded-health="expanded" :selected-access-key="selectedKey"
    :health-access-mode="accessMode"
    @select-access="emit('select', $event)" />
</template>
