import { flushPromises, mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import TransportVerdictPanel from "../src/features/nearby-stations/TransportVerdictPanel.vue";
import type { NearbyJourney } from "../src/features/nearby-stations/nearbyHeavyTransports";
import type { NeighborhoodFact } from "../src/features/nearby-stations/neighborhood/contracts";
import type { JourneyPreviewRun } from "../src/features/nearby-stations/neighborhood/journeyPreview";

vi.mock("../src/features/nearby-stations/NeighborhoodJourneyPreview.vue", () => ({
  __esModule: true,
  default: {
    props: ["run", "selectedDestinationId"],
    template: `<section data-testid="focus-journey" :data-selected="selectedDestinationId">
      {{ run.benchmarks.find(item => item.id === selectedDestinationId)?.label }}
      <span>{{ run.benchmarks.length }}</span>
    </section>`,
  },
}));

const origin = { lon: 2.31, lat: 48.81 };

function journey(seed: number): NearbyJourney {
  const from = { ...origin };
  const to = { lon: 2.31 + seed / 100, lat: 48.81 + seed / 100 };
  return {
    durationSeconds: seed * 60,
    transferCount: seed % 2,
    sections: [{ type: "public_transport", mode: "METRO", durationSeconds: seed * 60,
      fromName: "Départ", toName: `Station ${seed}`, lineId: `line-${seed}`, lineCode: `M${seed}`,
      fromPoint: from, toPoint: to, geometry: [from, to] }],
  };
}

function fact(seed: number, polarity: NeighborhoodFact["polarity"]): NeighborhoodFact {
  const route = journey(seed + 2);
  return {
    id: `random-transport-${seed}`, kind: "transportHub", category: "transport", family: `station-${seed}`,
    polarity, priority: seed, label: `Accès M${seed}`, tooltip: `Détail du repère ${seed}`,
    transportMapAccess: { station: { id: `station-${seed}`, name: `Station ${seed}`, ...route.sections[0]!.toPoint! }, lines: [], minutes: seed + 2 },
    travel: { journey: route, routes: [{ line: `M${seed}`, journey: route, accessMinutes: seed + 2 }] },
    evidence: { proof: "derived", observedAt: 0, rule: `Règle ${seed}` },
  };
}

it("opens the transport focus, selects varied facts and destinations, and expands their explanations", async () => {
  const first = journey(12);
  const second = journey(18);
  const run: JourneyPreviewRun = {
    token: 5,
    origin,
    destinations: [
      { id: "chatelet", label: "Châtelet", lon: 2.35, lat: 48.86 },
      { id: "defense", label: "La Défense", lon: 2.24, lat: 48.89 },
    ],
    benchmarks: [
      { id: "chatelet", label: "Châtelet", journeys: [first, second], status: "ready" },
      { id: "defense", label: "La Défense", journeys: [second], status: "ready" },
    ],
  };
  const wrapper = mount(TransportVerdictPanel, {
    attachTo: document.body,
    props: { modelValue: false, facts: [fact(1, "positive"), fact(3, "negative"), fact(7, "neutral")], origin, journeyRun: run,
      loadPaths: vi.fn().mockResolvedValue([]) },
  });

  try {
    await wrapper.get(".verdict-panel-expand").trigger("click");
    await wrapper.setProps({ modelValue: true });
    await flushPromises();

    const dialog = document.body.querySelector<HTMLElement>("[role=dialog]")!;
    expect(dialog.classList).toContain("verdict-panel-fullscreen");
    expect(dialog.textContent).toContain("Destinations de référence");
    expect(dialog.textContent).toContain("Accès aux lignes proches");
    expect(dialog.querySelectorAll(".transport-focus-list__choice")).toHaveLength(5);
    expect(dialog.querySelector('[data-testid="focus-journey"]')?.getAttribute("data-selected")).toBe("chatelet");

    const details = dialog.querySelector<HTMLButtonElement>('[aria-label="Détail du repère Accès M3"]')!;
    details.click();
    await flushPromises();
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(dialog.textContent).toContain("Détail du repère 3");

    const access = [...dialog.querySelectorAll<HTMLButtonElement>(".transport-focus-list__choice")]
      .find(button => button.textContent?.includes("Accès M1"))!;
    access.click();
    await flushPromises();
    expect(wrapper.emitted("update:selectedId")).toContainEqual(["access:random-transport-1"]);
    await wrapper.setProps({ selectedId: "access:random-transport-1" });
    await flushPromises();
    expect(dialog.querySelector('[data-testid="focus-journey"]')?.getAttribute("data-selected")).toBe("access:random-transport-1");
    expect(dialog.querySelector('[data-testid="focus-journey"]')?.textContent).toContain("Accès M1");

    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await wrapper.setProps({ modelValue: false });
    await flushPromises();
    expect(document.body.querySelector('[data-testid="focus-journey"]')).toBeNull();
  } finally {
    wrapper.unmount();
  }
});
