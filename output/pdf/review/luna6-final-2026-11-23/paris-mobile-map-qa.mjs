import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const dir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(path.dirname(fileURLToPath(import.meta.url)), "paris");
const address = "20 avenue René Coty, 75014 Paris";
const browser = await puppeteer.launch({
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-webgl", "--ignore-gpu-blocklist",
    "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: false, hasTouch: true });

const result = {
  viewport: { width: 390, height: 844 },
  address,
  menu: { opened: false, closed: false, actionCount: 0 },
  mapSection: { opened: false },
  clusterTouch: { attempted: false, zoomChanged: false },
  smallGroupTouch: { attempted: false, selected: false },
};

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function tapSelector(selector) {
  const node = await page.$(selector);
  if (!node) return false;
  const box = await node.boundingBox();
  if (!box) return false;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  return true;
}
async function smallGroupCandidate() {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas[data-nearby-place-canvas]");
    const component = canvas?.__vueParentComponent;
    const state = component?.setupState ?? {};
    const unwrap = value => value && typeof value === "object" && "value" in value ? value.value : value;
    const groups = unwrap(state.markerGroups);
    const camera = component?.props?.camera;
    const rect = canvas?.getBoundingClientRect();
    if (!Array.isArray(groups) || !camera || !rect) {
      return { available: false, stateKeys: Object.keys(state), markerGroupCount: Array.isArray(groups) ? groups.length : null };
    }
    const scale = 256 * 2 ** camera.zoom;
    const cells = new Map();
    const busStops = [...document.querySelectorAll("button.nearby-map__marker--bus")].map(button => {
      const bounds = button.getBoundingClientRect();
      return { label: button.getAttribute("aria-label"), x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    });
    for (const marker of groups) {
      if (marker.kind !== "place") continue;
      const item = marker.item;
      const key = `${Math.floor(item.worldX * scale / 56)}:${Math.floor(item.worldY * scale / 56)}`;
      const cell = cells.get(key) ?? [];
      cell.push(item);
      cells.set(key, cell);
    }
    const candidates = [];
    for (const [cell, items] of cells) {
      if (items.length < 2 || items.length > 4) continue;
      for (const item of items) {
        const x = (item.worldX - camera.centerWorldX) * scale + camera.viewportWidthCssPx / 2 + item.scatterX;
        const y = (item.worldY - camera.centerWorldY) * scale + camera.viewportHeightCssPx / 2 + item.scatterY;
        if (x < 24 || y < 24 || x > rect.width - 24 || y > rect.height - 24) continue;
        const element = document.elementFromPoint(rect.left + x, rect.top + y);
        if (element?.closest(".nearby-map__primary-controls, .nearby-map__display-controls, #nearby-map-mobile-controls")) continue;
        const screenX = rect.left + x;
        const screenY = rect.top + y;
        const hit = document.elementFromPoint(screenX, screenY);
        const nearestBus = busStops.map(stop => ({ ...stop, distance: Math.hypot(stop.x - screenX, stop.y - screenY) }))
          .sort((left, right) => left.distance - right.distance)[0];
        candidates.push({ cell, count: items.length, id: item.place.id, name: item.place.name, x: screenX, y: screenY,
          hitTarget: hit ? { tag: hit.tagName, className: typeof hit.className === "string" ? hit.className : "", label: hit.getAttribute("aria-label") } : null,
          nearestBus: nearestBus ? { label: nearestBus.label, distance: Math.round(nearestBus.distance) } : null });
      }
    }
    const separatedFromBus = candidates.filter(candidate => (candidate.nearestBus?.distance ?? Infinity) > 38);
    const orderedCandidates = separatedFromBus.length ? separatedFromBus : candidates;
    orderedCandidates.sort((a, b) => (a.nearestBus?.distance ?? Infinity) - (b.nearestBus?.distance ?? Infinity)
      || a.cell.localeCompare(b.cell) || a.id.localeCompare(b.id));
    return { available: true, stateKeys: Object.keys(state), markerGroupCount: groups.length, candidates: orderedCandidates.slice(0, 20) };
  });
}
async function mapState() {
  return page.evaluate(() => {
    const canvases = [...document.querySelectorAll("canvas[data-nearby-place-canvas]")];
    const unwrap = value => value && typeof value === "object" && "value" in value ? value.value : value;
    return {
      canvases: canvases.map(canvas => {
        const component = canvas.__vueParentComponent;
        const camera = component?.props?.camera;
        const groups = unwrap(component?.setupState?.markerGroups);
        const bounds = canvas.getBoundingClientRect();
        return { zoom: camera?.zoom ?? null, selectedPlaceId: component?.props?.selectedPlaceId ?? null,
          groupCount: Array.isArray(groups) ? groups.length : null,
          groupKinds: Array.isArray(groups) ? groups.reduce((counts, group) => ({ ...counts, [group.kind]: (counts[group.kind] ?? 0) + 1 }), {}) : null,
          x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height),
          visibleClusters: [...(canvas.parentElement?.querySelectorAll("button.nearby-map__place-cluster-target:not([aria-hidden='true'])") ?? [])]
            .map(button => { const box = button.getBoundingClientRect(); return { label: button.getAttribute("aria-label"), x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }; }),
        };
      }),
      busMarkers: [...document.querySelectorAll("button.nearby-map__marker--bus")].map(button => {
        const box = button.getBoundingClientRect();
        return { label: button.getAttribute("aria-label"), x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      }),
    };
  });
}

try {
  await page.goto("http://localhost:3000/nearby-stations", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForSelector("#my-nearby-address-preset", { timeout: 60_000 });
  await page.waitForFunction(() => !document.querySelector("#my-nearby-address-preset")?.disabled, { timeout: 90_000 });
  await page.$eval("#my-nearby-address-preset", element => element.click());
  await page.waitForFunction(() => document.querySelector('[role="listbox"] [role="option"]'), { timeout: 10_000 });
  const selected = await page.$$eval('[role="option"]', (items, expected) => {
    const option = items.find(item => item.textContent?.trim().toLocaleLowerCase() === expected.toLocaleLowerCase());
    if (!option) return false;
    option.click();
    return true;
  }, address);
  if (!selected) throw new Error(`Address not listed: ${address}`);
  await page.waitForFunction(expected => {
    const button = document.querySelector("#my-nearby-address-preset");
    return button && !button.disabled && button.innerText.trim().toLocaleLowerCase() === expected.toLocaleLowerCase();
  }, { timeout: 90_000 }, address);
  await page.waitForSelector(".nearby-map__place-canvas", { timeout: 60_000 });
  await page.waitForSelector(".nearby-map__zoom-level", { timeout: 60_000 });
  await sleep(2_000);

  const menuToggle = await page.$("button.nearby-map__display-toggle");
  if (menuToggle && await tapSelector("button.nearby-map__display-toggle")) {
    await page.waitForFunction(() => document.querySelector("button.nearby-map__display-toggle")?.getAttribute("aria-expanded") === "true", { timeout: 5_000 });
    result.menu.opened = true;
    result.menu.label = await menuToggle.evaluate(button => button.getAttribute("aria-label"));
    result.menu.controlsVisible = Boolean(await page.$("#nearby-map-mobile-controls"));
    result.menu.actionCount = await page.$$eval("#nearby-map-mobile-controls .nearby-map__mobile-action", actions => actions.length);
    const closeSelector = 'button[data-testid="draggable-bottom-sheet-close"]';
    const closeButton = await page.$(closeSelector);
    result.menu.closeButtonFound = Boolean(closeButton);
    result.menu.closeButtonBox = closeButton ? await closeButton.boundingBox() : null;
    result.menu.closeLabel = closeButton ? await closeButton.evaluate(button => button.getAttribute("aria-label")) : null;
    result.menu.closeTapped = await tapSelector(closeSelector);
    await page.waitForFunction(() => document.querySelector("button.nearby-map__display-toggle")?.getAttribute("aria-expanded") !== "true", { timeout: 5_000 }).catch(() => {});
    result.menu.closed = await page.$eval("button.nearby-map__display-toggle", button => button.getAttribute("aria-expanded") !== "true");
    if (!result.menu.closed && closeButton) {
      await closeButton.evaluate(button => button.click());
      await page.waitForFunction(() => document.querySelector("button.nearby-map__display-toggle")?.getAttribute("aria-expanded") !== "true", { timeout: 5_000 }).catch(() => {});
      result.menu.closed = await page.$eval("button.nearby-map__display-toggle", button => button.getAttribute("aria-expanded") !== "true");
      result.menu.closedByDOMClickFallback = result.menu.closed;
    }
  }

  const mapSectionToggle = await page.$(".nearby-directory__map-toggle");
  if (mapSectionToggle) {
    result.mapSection.label = await mapSectionToggle.evaluate(button => button.innerText);
    result.mapSection.expandedBefore = await mapSectionToggle.evaluate(button => button.getAttribute("aria-expanded"));
    if (result.mapSection.expandedBefore !== "true") result.mapSection.tapOpened = await tapSelector(".nearby-directory__map-toggle");
    await page.waitForFunction(() => document.querySelector(".nearby-directory__map-toggle")?.getAttribute("aria-expanded") === "true", { timeout: 5_000 }).catch(() => {});
    result.mapSection.opened = await page.$eval(".nearby-directory__map-toggle", button => button.getAttribute("aria-expanded") === "true");
    await sleep(1_000);
  }
  result.mapSection.state = await mapState();
  await page.evaluate(() => {
    const canvas = [...document.querySelectorAll("canvas[data-nearby-place-canvas]")]
      .sort((left, right) => right.getBoundingClientRect().height - left.getBoundingClientRect().height)[0];
    canvas?.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  });
  await sleep(400);
  result.mapSection.stateAfterScroll = await mapState();

  const deadline = Date.now() + 90_000;
  for (let zoomAttempt = 0; zoomAttempt < 16 && Date.now() < deadline; zoomAttempt++) {
    const beforeState = await mapState();
    const clusters = await page.$$('button.nearby-map__place-cluster-target:not([aria-hidden="true"])');
    const clusterCandidate = await page.evaluate(() => {
        const buttons = [...document.querySelectorAll('button.nearby-map__place-cluster-target:not([aria-hidden="true"])')];
        const buses = [...document.querySelectorAll("button.nearby-map__marker--bus")].map(button => {
          const box = button.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, label: button.getAttribute("aria-label") };
        });
        const candidates = buttons.map((button, index) => {
          const box = button.getBoundingClientRect();
          const x = box.x + box.width / 2, y = box.y + box.height / 2;
          const inViewport = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
          const hit = document.elementFromPoint(x, y);
          const hitsClusterTarget = hit?.closest(".nearby-map__place-cluster-target") === button;
          const nearestBus = buses.map(bus => ({ ...bus, distance: Math.hypot(bus.x - x, bus.y - y) })).sort((a, b) => a.distance - b.distance)[0];
          const count = Number(button.getAttribute("aria-label")?.match(/([\d\s]+) lieux? regroupés/)?.[1]?.replace(/\s/g, "") ?? Infinity);
          return { index, label: button.getAttribute("aria-label"), x, y, count, inViewport,
            hitsClusterTarget, hitTag: hit?.tagName ?? null, hitClass: typeof hit?.className === "string" ? hit.className : "",
            nearestBus: nearestBus ? { label: nearestBus.label, distance: Math.round(nearestBus.distance) } : null };
        }).filter(candidate => candidate.inViewport && candidate.hitsClusterTarget
          && (candidate.nearestBus?.distance ?? Infinity) > 38 && (candidate.nearestBus?.distance ?? Infinity) < 160);
        candidates.sort((a, b) => (a.nearestBus?.distance ?? Infinity) - (b.nearestBus?.distance ?? Infinity) || a.count - b.count);
        return candidates[0] ?? null;
      });
    if (clusters.length && clusterCandidate) {
      const cluster = clusters[clusterCandidate.index] ?? clusters[0];
      result.clusterTouch.attempted = true;
      const label = await cluster.evaluate(button => button.getAttribute("aria-label"));
      const box = await cluster.boundingBox();
      const cameraBefore = beforeState.canvases.find(canvas => canvas.width > 0 && canvas.height > 0)?.zoom ?? null;
      result.clusterTouch.nearestBus ??= clusterCandidate.nearestBus;
      result.clusterTouch.hit = { hitsClusterTarget: clusterCandidate.hitsClusterTarget, tag: clusterCandidate.hitTag,
        className: clusterCandidate.hitClass, coordinates: { x: Math.round(clusterCandidate.x), y: Math.round(clusterCandidate.y) } };
      result.clusterTouch.zoomLabelBefore = await page.$eval(".nearby-map__zoom-level", output => output.innerText.trim()).catch(() => null);
      await page.touchscreen.tap(clusterCandidate.x, clusterCandidate.y);
      await page.waitForFunction(before => {
        const canvas = [...document.querySelectorAll("canvas[data-nearby-place-canvas]")]
          .sort((left, right) => right.getBoundingClientRect().height - left.getBoundingClientRect().height)[0];
        return canvas?.__vueParentComponent?.props?.camera?.zoom > before;
      }, { timeout: 5_000 }, cameraBefore).catch(() => {});
      const afterState = await mapState();
      const cameraAfter = afterState.canvases.find(canvas => canvas.width > 0 && canvas.height > 0)?.zoom ?? null;
      result.clusterTouch.attempts ??= [];
      result.clusterTouch.attempts.push({ label, cameraBefore, cameraAfter, changed: cameraAfter !== null && cameraBefore !== null && cameraAfter > cameraBefore,
        visibleClusterCount: afterState.canvases[0]?.visibleClusters?.length ?? 0 });
      result.clusterTouch.zoomBefore ??= cameraBefore;
      result.clusterTouch.zoomAfter = cameraAfter;
      result.clusterTouch.zoomLabelAfter = await page.$eval(".nearby-map__zoom-level", output => output.innerText.trim()).catch(() => null);
      result.clusterTouch.zoomChanged ||= cameraAfter !== null && cameraBefore !== null && cameraAfter > cameraBefore;
    }
    const candidateResult = await smallGroupCandidate();
    result.smallGroupTouch.componentStateAvailable = candidateResult.available;
    result.smallGroupTouch.stateKeys = candidateResult.stateKeys;
    result.smallGroupTouch.markerGroupCount = candidateResult.markerGroupCount;
    result.smallGroupTouch.candidateCells = candidateResult.candidates;
    if (candidateResult.candidates?.length) {
      const candidate = candidateResult.candidates[0];
      result.smallGroupTouch.attempted = true;
      result.smallGroupTouch.candidate = candidate;
      await page.touchscreen.tap(candidate.x, candidate.y);
      await page.waitForFunction(id => [...document.querySelectorAll("canvas[data-nearby-place-canvas]")]
        .some(canvas => canvas.__vueParentComponent?.props?.selectedPlaceId === id), { timeout: 5_000 }, candidate.id).catch(() => {});
      const selectedState = await mapState();
      result.smallGroupTouch.selected = selectedState.canvases.some(canvas => canvas.selectedPlaceId === candidate.id);
      result.smallGroupTouch.tooltip = await page.$eval(".nearby-map__place-active .place-tooltip", node => node.innerText.trim()).catch(() => null);
      break;
    }
    if (!clusters.length || !clusterCandidate || (result.clusterTouch.attempts?.at(-1)?.changed !== true)) break;
  }

  result.layout = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    mapCanvasWidth: document.querySelector("canvas[data-nearby-place-canvas]")?.getBoundingClientRect().width ?? null,
    placeClusters: [...document.querySelectorAll('button.nearby-map__place-cluster-target:not([aria-hidden="true"])')]
      .map(button => button.getAttribute("aria-label")),
  }));
  await page.screenshot({ path: path.join(dir, "mobile-map-touch-selected.png"), fullPage: false });
} catch (error) {
  result.error = error.stack || error.message;
} finally {
  await page.screenshot({ path: path.join(dir, "mobile-map-touch-selected.png"), fullPage: false }).catch(() => {});
  await fs.writeFile(path.join(dir, "mobile-map-touch-qa.json"), JSON.stringify(result, null, 2), "utf8");
  await browser.close();
}

process.stdout.write(`${JSON.stringify(result)}\n`);
if (result.error) process.exitCode = 1;
