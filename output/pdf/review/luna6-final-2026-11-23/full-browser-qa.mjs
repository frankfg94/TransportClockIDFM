import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const root = path.dirname(fileURLToPath(import.meta.url));
const id = process.argv[2] || "chatenay";
const addresses = {
  chatenay: { label: "277 avenue de la division leclerc chatenay malabry", slug: "chatenay", expectedCity: "Châtenay-Malabry" },
  paris: { label: "20 avenue René Coty, 75014 Paris", slug: "paris", expectedCity: "Paris" },
};
const scenario = addresses[id];
if (!scenario) throw new Error(`Unknown address scenario: ${id}`);
const dir = process.argv[3] ? path.resolve(process.argv[3]) : path.join(root, scenario.slug);
const downloads = path.join(dir, "downloads");
await fs.mkdir(downloads, { recursive: true });

const browserErrors = [];
const httpErrors = [];
const browser = await puppeteer.launch({
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-webgl", "--ignore-gpu-blocklist",
    "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function attachDiagnostics(page, label) {
  page.on("console", message => {
    if (message.type() === "error") browserErrors.push({ page: label, kind: "console", message: message.text() });
  });
  page.on("pageerror", error => browserErrors.push({ page: label, kind: "pageerror", message: error.stack || error.message }));
  page.on("response", response => {
    if (response.status() >= 400) httpErrors.push({ page: label, status: response.status(), url: response.url() });
  });
  page.on("requestfailed", request => httpErrors.push({ page: label, failed: request.failure()?.errorText, url: request.url() }));
}
async function statusSnapshot(page) {
  return page.evaluate(() => {
    const button = document.querySelector('[data-testid="verdict-export-pdf"]');
    const alerts = [...document.querySelectorAll('[role="status"], [role="alert"]')]
      .map(node => node.innerText.trim()).filter(Boolean).slice(0, 30);
    const loading = [...document.querySelectorAll('[aria-busy="true"], [role="progressbar"]')]
      .map(node => ({ tag: node.tagName, label: node.getAttribute("aria-label"), text: node.innerText?.trim().slice(0, 80) })).slice(0, 30);
    return { exportDisabled: button?.disabled ?? null, exportTitle: button?.title ?? "missing",
      mainBusy: document.querySelector("main")?.getAttribute("aria-busy"), loading, alerts,
      visibleText: document.body.innerText.slice(0, 1800) };
  });
}
async function waitForExportReady(page) {
  const deadline = Date.now() + 300_000;
  let lastLog = 0;
  while (Date.now() < deadline) {
    const state = await statusSnapshot(page);
    if (state.exportDisabled === false) return state;
    if (Date.now() - lastLog > 9_000) {
      process.stdout.write(`WAIT ${id} ${JSON.stringify({ mainBusy: state.mainBusy, loading: state.loading, alerts: state.alerts.slice(0, 6) })}\n`);
      await fs.writeFile(path.join(dir, "loading-progress.json"), JSON.stringify({ at: new Date().toISOString(), state, browserErrors, httpErrors }, null, 2), "utf8");
      lastLog = Date.now();
    }
    await sleep(1_500);
  }
  const state = await statusSnapshot(page);
  await fs.writeFile(path.join(dir, "loading-timeout.json"), JSON.stringify({ at: new Date().toISOString(), state, browserErrors, httpErrors }, null, 2), "utf8");
  throw new Error(`PDF export did not reach ready within five minutes: ${JSON.stringify(state)}`);
}
async function waitForDownload(page, exportStartedAt) {
  const deadline = Date.now() + 600_000;
  let lastLog = 0;
  while (Date.now() < deadline) {
    const exportStatus = await page.$eval('[data-testid="verdict-pdf-export-status"]', node => ({
      text: node.innerText.trim(), role: node.getAttribute("role"),
    })).catch(() => null);
    const buttonState = await page.$eval('[data-testid="verdict-export-pdf"]', button => ({
      disabled: button.disabled, busy: button.getAttribute("aria-busy"), text: button.innerText.trim(),
    })).catch(() => null);
    if (exportStatus?.role === "alert") throw new Error(`PDF export failed: ${exportStatus.text}`);
    const names = await fs.readdir(downloads);
    const candidates = names.filter(name => name.toLowerCase().endsWith(".pdf"));
    for (const name of candidates) {
      const fullPath = path.join(downloads, name);
      const stats = await fs.stat(fullPath);
      if (stats.size > 10_000 && stats.mtimeMs >= Date.parse(exportStartedAt) - 1_000) {
        return { name, path: fullPath, size: stats.size, mtime: stats.mtime.toISOString() };
      }
    }
    if (Date.now() - lastLog > 10_000) {
      process.stdout.write(`EXPORT_WAIT ${id} ${JSON.stringify({ exportStatus, buttonState, files: names.filter(name => name.toLowerCase().endsWith(".pdf")) })}\n`);
      lastLog = Date.now();
    }
    await sleep(750);
  }
  throw new Error("The export button did not produce a downloaded PDF file");
}

try {
  const nearby = await browser.newPage();
  attachDiagnostics(nearby, "nearby-stations");
  await nearby.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await nearby.goto("http://localhost:3000/nearby-stations", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await nearby.waitForSelector("#my-nearby-address-preset");
  await nearby.waitForFunction(() => !document.querySelector("#my-nearby-address-preset")?.disabled, { timeout: 90_000 });
  await nearby.$eval("#my-nearby-address-preset", element => element.click());
  await nearby.waitForFunction(() => document.querySelector('[role="listbox"] [role="option"]'), { timeout: 10_000 });
  const selected = await nearby.$$eval('[role="option"]', (items, expected) => {
    const match = items.find(item => item.textContent?.trim().toLocaleLowerCase() === expected.toLocaleLowerCase());
    if (!match) return false;
    match.click();
    return true;
  }, scenario.label);
  if (!selected) throw new Error(`The requested address was not offered by the app: ${scenario.label}`);
  await nearby.waitForFunction(expected => {
    const trigger = document.querySelector("#my-nearby-address-preset");
    return trigger && !trigger.disabled && trigger.innerText.trim().toLocaleLowerCase() === expected.toLocaleLowerCase();
  }, { timeout: 90_000 }, scenario.label);
  await nearby.waitForSelector('button[aria-label="Évaluer le quartier autour de cette adresse"]', { timeout: 60_000 });
  await nearby.screenshot({ path: path.join(dir, "address-selected-desktop.png"), fullPage: false });

  const launcher = 'button[aria-label="Évaluer le quartier autour de cette adresse"]';
  const verdictTarget = browser.waitForTarget(target => target.type() === "page" && target.url().includes("nearby-neighborhood-score"), { timeout: 30_000 });
  await nearby.click(launcher);
  const target = await verdictTarget;
  const verdict = await target.page();
  if (!verdict) throw new Error("The neighborhood Verdict tab did not open");
  attachDiagnostics(verdict, "verdict");
  await verdict.waitForSelector('[data-testid="verdict-export-pdf"]', { timeout: 90_000 });
  const verdictUrl = verdict.url();
  const parsedUrl = new URL(verdictUrl);
  const origin = { lat: Number(parsedUrl.searchParams.get("lat")), lon: Number(parsedUrl.searchParams.get("lon")),
    address: parsedUrl.searchParams.get("address"), city: parsedUrl.searchParams.get("city") };
  if (origin.city !== scenario.expectedCity) throw new Error(`App selected unexpected city: ${origin.city}`);
  if (scenario.slug === "paris" && (origin.lat !== 48.829464 || origin.lon !== 2.333974)) {
    throw new Error(`René Coty coordinates changed: ${JSON.stringify(origin)}`);
  }
  if (scenario.slug === "chatenay" && (Math.abs(origin.lat - 48.764151) > 0.00001 || Math.abs(origin.lon - 2.267785) > 0.00001)) {
    throw new Error(`Châtenay address coordinates changed from verified geocoder result: ${JSON.stringify(origin)}`);
  }
  await fs.writeFile(path.join(dir, "location.json"), JSON.stringify({ selectedLabel: scenario.label, verdictUrl, origin,
    selectedAt: new Date().toISOString() }, null, 2), "utf8");

  process.stdout.write(`OPENED ${id} ${verdictUrl}\n`);
  const readyState = await waitForExportReady(verdict);
  await fs.writeFile(path.join(dir, "terminal-state.json"), JSON.stringify({ at: new Date().toISOString(), origin, readyState,
    browserErrors, httpErrors }, null, 2), "utf8");
  await verdict.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await verdict.screenshot({ path: path.join(dir, "verdict-desktop.png"), fullPage: false });

  const links = await verdict.$$eval("a[href]", anchors => anchors.map(anchor => ({ text: anchor.innerText.trim(),
    label: anchor.getAttribute("aria-label") || anchor.title || "", href: anchor.href,
    visible: Boolean(anchor.getClientRects().length) })).filter(anchor => anchor.visible));
  const panelButtons = await verdict.$$eval("button[aria-label]", buttons => buttons.map(button => ({ label: button.getAttribute("aria-label"),
    title: button.title, disabled: button.disabled })).filter(item => /sant|health|pharm|hôpital/i.test(`${item.label} ${item.title}`)));
  let natureSourceEvidence = null;
  for (const trigger of await verdict.$$(".nearby-neighborhood-score-fact__trigger")) {
    const label = await trigger.evaluate(button => button.innerText.trim());
    if (!/ville arborée/i.test(label)) continue;
    await trigger.click();
    await sleep(150);
    natureSourceEvidence = await trigger.evaluate(button => {
      const fact = button.closest(".nearby-neighborhood-score-fact");
      const sourceRow = [...(fact?.querySelectorAll("dl > div") ?? [])]
        .find(row => /source/i.test(row.querySelector("dt")?.innerText ?? ""));
      const link = sourceRow?.querySelector("a[href]");
      return { fact: button.innerText.trim(), sourceName: sourceRow?.querySelector("dd")?.innerText.trim() ?? null,
        linkText: link?.innerText.trim() ?? null, href: link?.href ?? null };
    });
    await trigger.click();
    break;
  }
  const mobile = await browser.newPage();
  attachDiagnostics(mobile, "verdict-mobile");
  let mobileReadyState = null;
  let mobileLayout = null;
  const mobileMenu = { buttonFound: false, opened: false, controlsVisible: false, actionCount: 0, closed: false };
  const healthResult = { expandButton: null, listCount: 0, mapStatus: null, selectedByTouch: false,
    selectedByKeyboard: false, focusQueryAfterSelect: null, modalClosed: false, selectedAccesses: [], cameraPins: [] };
  const expandSelector = 'button[aria-label="Agrandir la carte des lieux de santé"]';
  try {
    await mobile.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: false, hasTouch: true });
    await mobile.goto(verdictUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await mobile.waitForSelector('[data-testid="verdict-export-pdf"]', { timeout: 90_000 });
    await mobile.waitForSelector(expandSelector, { timeout: 90_000 }).catch(() => {});
    mobileReadyState = await statusSnapshot(mobile);
    mobileLayout = await mobile.evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight,
    documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth,
    bodyTextLength: document.body.innerText.length,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    overflowElements: [...document.querySelectorAll("body *")].flatMap(element => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.right > window.innerWidth + 2 && style.position !== "fixed"
        ? [{ tag: element.tagName, className: String(element.className || "").slice(0, 100), right: Math.round(rect.right), text: element.innerText?.trim().slice(0, 70) }]
        : [];
      }).slice(0, 30) }));
    await mobile.screenshot({ path: path.join(dir, "verdict-mobile-390x844.png"), fullPage: false });
    try {
      const menuToggle = await mobile.$("button.nearby-map__display-toggle");
      if (menuToggle) {
        mobileMenu.buttonFound = true;
        mobileMenu.buttonLabel = await menuToggle.evaluate(button => button.getAttribute("aria-label"));
        await mobile.click("button.nearby-map__display-toggle");
        await mobile.waitForFunction(() => document.querySelector("button.nearby-map__display-toggle")?.getAttribute("aria-expanded") === "true",
          { timeout: 5_000 });
        mobileMenu.opened = true;
        mobileMenu.controlsVisible = Boolean(await mobile.$("#nearby-map-mobile-controls"));
        mobileMenu.actionCount = await mobile.$$eval("#nearby-map-mobile-controls .nearby-map__mobile-action", actions => actions.length);
        const closeMenu = await mobile.$('button[aria-label="Fermer le menu de la carte"]');
        if (closeMenu) {
          await closeMenu.click();
          await mobile.waitForFunction(() => document.querySelector("button.nearby-map__display-toggle")?.getAttribute("aria-expanded") !== "true",
            { timeout: 5_000 });
          mobileMenu.closed = true;
        }
      }
    } catch (error) {
      mobileMenu.error = error.message;
    }

    const expand = await mobile.$(expandSelector);
    if (expand) {
      healthResult.expandButton = await expand.evaluate(button => ({ disabled: button.disabled, label: button.getAttribute("aria-label") }));
      if (!healthResult.expandButton.disabled) {
        await mobile.click(expandSelector);
        await mobile.waitForSelector(".health-care-panel__controls", { timeout: 10_000 });
        await sleep(1_500);
        healthResult.listCount = await mobile.$$eval("button[data-health-access]", items => items.length);
        healthResult.selectedAccesses = await mobile.$$eval("button[data-health-access]", items => items.map(item => ({ key: item.dataset.healthAccess,
        name: item.innerText.trim(), pressed: item.getAttribute("aria-pressed") })));
        healthResult.mapStatus = await mobile.$eval(".health-care-map", map => ({ status: map.dataset.status, baseUnavailable: map.dataset.baseUnavailable }));
        if (healthResult.listCount) {
          const buttons = await mobile.$$("button[data-health-access]");
          const first = buttons[0];
          await first.evaluate(button => button.scrollIntoView({ block: "center" }));
          const bounds = await first.boundingBox();
          if (bounds) {
            await mobile.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
            await mobile.waitForFunction(key => document.querySelector(`button[data-health-access="${CSS.escape(key)}"]`)?.getAttribute("aria-pressed") === "true",
            { timeout: 5_000 }, healthResult.selectedAccesses[0].key);
            healthResult.selectedByTouch = await first.evaluate(button => button.getAttribute("aria-pressed") === "true");
            healthResult.focusQueryAfterSelect = new URL(mobile.url()).searchParams.get("focus");
            healthResult.cameraPins.push(await mobile.$eval(".health-care-map__pin--selected", pin => {
              const rect = pin.getBoundingClientRect(); return { x: Math.round(rect.x), y: Math.round(rect.y), mapStatus: pin.closest(".health-care-map")?.dataset.status };
            }).catch(() => null));
            if (buttons.length > 1) {
              await buttons[0].focus();
              await mobile.keyboard.press("ArrowDown");
              await mobile.waitForFunction(key => document.querySelector(`button[data-health-access="${CSS.escape(key)}"]`)?.getAttribute("aria-pressed") === "true",
                { timeout: 5_000 }, healthResult.selectedAccesses[1].key);
              healthResult.selectedByKeyboard = await buttons[1].evaluate(button => button.getAttribute("aria-pressed") === "true"
                && document.activeElement === button);
              healthResult.focusQueryAfterSelect = new URL(mobile.url()).searchParams.get("focus");
              healthResult.cameraPins.push(await mobile.$eval(".health-care-map__pin--selected", pin => {
                const rect = pin.getBoundingClientRect(); return { x: Math.round(rect.x), y: Math.round(rect.y), mapStatus: pin.closest(".health-care-map")?.dataset.status };
              }).catch(() => null));
            }
            await mobile.screenshot({ path: path.join(dir, "health-map-mobile-selected.png"), fullPage: false });
          }
        }
        await mobile.keyboard.press("Escape");
        await sleep(300);
        healthResult.modalClosed = !(await mobile.$(".modal-backdrop"));
      }
    }
  } catch (error) {
    healthResult.error = error.stack || error.message;
  } finally {
    await mobile.close().catch(() => {});
  }
  const natureLinks = links.filter(link => /nature|ign|institut paris/i.test(link.text) || /nature|ign\.fr|paris\.fr/i.test(link.href));
  await fs.writeFile(path.join(dir, "browser-ui-audit.json"), JSON.stringify({ origin, readyState, mobileReadyState, mobileLayout, panelButtons,
    mobileMenu, healthResult, natureLinks, natureSourceEvidence, browserErrors, httpErrors }, null, 2), "utf8");

  const preview = await browser.newPage();
  attachDiagnostics(preview, "pdf-preview");
  await preview.setViewport({ width: 1100, height: 1000, deviceScaleFactor: 1 });
  const previewUrl = new URL(verdictUrl);
  previewUrl.searchParams.set("pdf", "1");
  await preview.goto(previewUrl.toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
  await preview.waitForFunction(() => document.querySelectorAll(".verdict-pdf--preview [data-verdict-pdf-sheet]").length > 0, { timeout: 300_000 });
  await preview.waitForFunction(() => [...document.querySelectorAll(".verdict-pdf--preview [data-verdict-pdf-sheet]")]
    .every(sheet => !sheet.querySelector(".vr-map-loading")), { timeout: 120_000 }).catch(() => {});
  await sleep(5_000);
  const previewLayout = await preview.$eval(".verdict-pdf--preview", root => ({
    error: root.querySelector(".vr-layout-error")?.innerText.trim() || null,
    pages: [...root.querySelectorAll("[data-verdict-pdf-sheet]")].map((sheet, index) => {
      const body = sheet.querySelector("[data-pdf-body]");
      const flow = body?.firstElementChild;
      return { page: index + 1, id: sheet.dataset.verdictPdfSheet, title: sheet.querySelector("h2")?.innerText.trim() || "",
        bodyHeight: body?.clientHeight ?? 0, flowHeight: flow?.offsetHeight ?? 0 };
    }),
  }));
  const pages = await preview.$$eval(".verdict-pdf--preview [data-verdict-pdf-sheet]", sheets => sheets.map((sheet, index) => ({
    page: index + 1, id: sheet.dataset.verdictPdfSheet, title: sheet.querySelector("h2")?.textContent?.trim() || "",
    text: sheet.innerText.trim(), mapNotices: [...sheet.querySelectorAll(".vr-map-notice")].map(node => node.innerText.trim()),
  })));
  const employmentMapEvidence = await preview.$$eval('.vr-map-figure[data-verdict-map="employment-hubs"]', figures => figures.map(figure => {
    const component = figure.__vueParentComponent;
    const state = component?.setupState ?? {};
    const unwrap = value => value && typeof value === "object" && "value" in value ? value.value : value;
    const features = unwrap(state.employmentRouteFeatures);
    const props = component?.props ?? {};
    const context = props.context;
    return { componentName: component?.type?.__name ?? null, featureCount: features?.features?.length ?? null,
      features: features?.features?.map(feature => ({ ...feature.properties, points: feature.geometry?.coordinates?.length ?? 0 })) ?? [],
      hubs: context?.employmentHubs?.map(hub => ({ id: hub.id, name: hub.name, routeGeometryAvailable: hub.routeGeometryAvailable,
        journeySource: hub.journey?.source ?? null, geometrySections: hub.journey?.sections.filter(section => (section.geometry?.length ?? 0) > 1).length ?? 0 })) ?? null };
  }));
  await fs.writeFile(path.join(dir, "preview-pages.json"), JSON.stringify({ previewUrl: preview.url(), layout: previewLayout, pages, employmentMapEvidence,
    previewErrors: browserErrors.filter(error => error.page === "pdf-preview"), previewHttpErrors: httpErrors.filter(error => error.page === "pdf-preview") }, null, 2), "utf8");
  if (previewLayout.error) throw new Error(`PDF preview layout failed: ${previewLayout.error}; pages: ${JSON.stringify(previewLayout.pages.filter(page => page.flowHeight > page.bodyHeight + 1))}`);
  await preview.screenshot({ path: path.join(dir, "pdf-preview-first-page.png"), fullPage: false });
  const previewMobile = await preview.evaluate(() => ({ width: window.innerWidth, documentWidth: document.documentElement.scrollWidth,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1 }));
  await preview.close();

  // Recheck readiness after the mobile and preview audits: expensive route
  // work can finish or restart while those checks are running.
  const exportReadyState = await waitForExportReady(verdict);
  const cdp = await verdict.target().createCDPSession();
  await cdp.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  const exportStartedAt = new Date().toISOString();
  process.stdout.write(`CLICK_EXPORT ${id} ${exportStartedAt} ${JSON.stringify(exportReadyState)}\n`);
  await verdict.bringToFront();
  await verdict.click('[data-testid="verdict-export-pdf"]', { timeout: 60_000 });
  await verdict.waitForFunction(() => {
    const button = document.querySelector('[data-testid="verdict-export-pdf"]');
    return button?.getAttribute("aria-busy") === "true"
      || Boolean(document.querySelector('[data-testid="verdict-pdf-export-status"]'));
  }, { timeout: 15_000 }).catch(async () => {
    // A DOM click diagnoses browser pointer targeting while preserving the
    // same application handler and the genuine downloaded file.
    await verdict.$eval('[data-testid="verdict-export-pdf"]', button => button.click());
    await verdict.waitForFunction(() => {
      const button = document.querySelector('[data-testid="verdict-export-pdf"]');
      return button?.getAttribute("aria-busy") === "true"
        || Boolean(document.querySelector('[data-testid="verdict-pdf-export-status"]'));
    }, { timeout: 15_000 });
  });
  const downloaded = await waitForDownload(verdict, exportStartedAt);
  await sleep(1_200);
  const exportStatus = await verdict.$eval('[data-testid="verdict-pdf-export-status"]', node => node.innerText.trim()).catch(() => "missing");
  const outcome = { id, origin, verdictUrl, previewUrl: preview.url(), previewPageCount: pages.length, previewLayout, employmentMapEvidence,
    previewPageTitles: pages.map(page => page.title), previewMobile, exportStartedAt, downloaded, exportStatus,
    mobileLayout, mobileMenu, panelButtons, healthResult, natureLinks, natureSourceEvidence, browserErrors, httpErrors };
  await fs.writeFile(path.join(dir, "final-browser-qa.json"), JSON.stringify(outcome, null, 2), "utf8");
  process.stdout.write(`DONE ${JSON.stringify(outcome)}\n`);
  await browser.close();
} catch (error) {
  await fs.writeFile(path.join(dir, "browser-qa-failure.json"), JSON.stringify({ id, at: new Date().toISOString(),
    message: error.stack || error.message, browserErrors, httpErrors }, null, 2), "utf8");
  await browser.close();
  throw error;
}
