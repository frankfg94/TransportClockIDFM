<script setup lang="ts">
import { computed, type Ref } from "vue";
import { Navigation2 } from "lucide-vue-next";
import { getCoordinatesDistanceMeters } from "../../services/distance";
import type { AutoDashboardFix } from "./position";

const props = defineProps<{
  source: {
    position: Readonly<Ref<AutoDashboardFix | undefined>>;
    heading: Readonly<Ref<number | undefined>>;
  };
  stop: { lat: number; lon: number };
}>();

const bearing = computed(() => {
  const fix = props.source.position.value;
  const stop = props.stop;
  if (!fix || getCoordinatesDistanceMeters(fix.lat, fix.lon, stop.lat, stop.lon) <= Math.max(10, fix.accuracy)) return;
  const radians = Math.PI / 180;
  const from = fix.lat * radians;
  const to = stop.lat * radians;
  const longitudeDelta = (stop.lon - fix.lon) * radians;
  const east = Math.sin(longitudeDelta) * Math.cos(to);
  const north = Math.cos(from) * Math.sin(to) - Math.sin(from) * Math.cos(to) * Math.cos(longitudeDelta);
  return Math.atan2(east, north) / radians;
});

const angle = computed(() => {
  const heading = props.source.heading.value;
  if (bearing.value === undefined || heading === undefined) return;
  return bearing.value - heading;
});
</script>

<template>
  <Navigation2 v-if="angle !== undefined" class="auto-dashboard__arrow" aria-hidden="true"
    :style="{ rotate: `${angle}deg` }" />
</template>

<style scoped>
.auto-dashboard__arrow {
  display: inline-block; vertical-align: middle; width: 1.15rem; height: 1.15rem;
  color: var(--idfm-blue); fill: currentColor; filter: drop-shadow(0 2px 1px #0005);
}
</style>
