<script setup lang="ts">
import { Footprints, TrainFront } from "lucide-vue-next";
import { useI18n } from "../../i18n";

defineProps<{ walkingDisabled?: boolean; transitDisabled?: boolean }>();
const transit = defineModel<boolean>({ required: true });
const { t } = useI18n();
const messages = "nearbyStations.neighborhoodScore.natureMap" as const;
</script>

<template>
  <div class="verdict-travel-toggle" role="group" :aria-label="t(`${messages}.travelMode`)">
    <button type="button" :aria-label="t(`${messages}.walk`)" :title="t(`${messages}.walk`)"
      :aria-pressed="!transit" :disabled="walkingDisabled" @click="transit = false">
      <Footprints :size="17" aria-hidden="true" />
    </button>
    <button type="button" :aria-label="t(`${messages}.transitToggle`)" :title="t(`${messages}.transitToggle`)"
      :aria-pressed="transit" :disabled="transitDisabled" @click="transit = true">
      <TrainFront :size="17" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.verdict-travel-toggle {
  display: flex;
  flex: 0 0 auto;
  border-radius: var(--radius-md);
  background: var(--surface-muted);
}
.verdict-travel-toggle button {
  display: grid;
  place-items: center;
  width: 2.5rem;
  min-height: 2.75rem;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--ink);
  cursor: pointer;
}
.verdict-travel-toggle button[aria-pressed="true"] { background: #174ac2; color: #fff; }
.verdict-travel-toggle button:focus-visible { outline: 2px solid #174ac2; outline-offset: 2px; }
.verdict-travel-toggle button:disabled { opacity: .4; cursor: default; }
</style>
