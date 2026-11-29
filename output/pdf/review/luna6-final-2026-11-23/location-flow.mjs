import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const root = path.dirname(fileURLToPath(import.meta.url));
const address = process.argv[2] || "277 avenue de la division leclerc chatenay malabry";
const browser = await puppeteer.launch({
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-webgl", "--ignore-gpu-blocklist",
    "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const browserErrors = [];
  page.on("console", message => { if (message.type() === "error") browserErrors.push(`console: ${message.text()}`); });
  page.on("pageerror", error => browserErrors.push(`pageerror: ${error.stack || error.message}`));
  await page.goto("http://localhost:3000/nearby-stations", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForSelector("#my-nearby-address-preset");
  await page.waitForFunction(() => !document.querySelector("#my-nearby-address-preset")?.disabled, { timeout: 90_000 });
  await page.$eval("#my-nearby-address-preset", element => element.click());
  await page.waitForFunction(() => document.querySelector('[role="listbox"] [role="option"]'), { timeout: 10_000 });
  const option = await page.$$eval('[role="option"]', (items, expected) => {
    const match = items.find(item => item.textContent?.trim().toLocaleLowerCase() === expected.toLocaleLowerCase());
    if (!match) return false;
    match.click();
    return true;
  }, address);
  if (!option) throw new Error(`The exact saved address option was not available: ${address}`);
  await page.waitForFunction(expected => {
    const trigger = document.querySelector("#my-nearby-address-preset");
    return trigger && !trigger.disabled && trigger.innerText.trim().toLocaleLowerCase() === expected.toLocaleLowerCase();
  }, { timeout: 90_000 }, address);
  await page.waitForSelector('button[aria-label="Évaluer le quartier autour de cette adresse"]', { timeout: 60_000 });
  await page.screenshot({ path: path.join(root, "chatenay-address-selected.png"), fullPage: false });
  const launcher = 'button[aria-label="Évaluer le quartier autour de cette adresse"]';
  const targetPromise = browser.waitForTarget(target => target.type() === "page" && target.url().includes("nearby-neighborhood-score"), { timeout: 30_000 });
  await page.click(launcher);
  const target = await targetPromise;
  const verdict = await target.page();
  if (!verdict) throw new Error("The neighborhood Verdict tab did not open");
  await verdict.waitForSelector("[data-testid=verdict-export-pdf]", { timeout: 90_000 });
  const location = { sourceUrl: page.url(), selectedAddress: await page.$eval("#my-nearby-address-preset .material-combobox__value", el => el.textContent?.trim()),
    verdictUrl: verdict.url(), origin: Object.fromEntries(new URL(verdict.url()).searchParams),
    exportReady: await verdict.$eval("[data-testid=verdict-export-pdf]", button => ({ disabled: button.disabled, title: button.title })),
    browserErrors };
  await verdict.screenshot({ path: path.join(root, "chatenay-verdict-initial.png"), fullPage: false });
  await fs.writeFile(path.join(root, "chatenay-location.json"), JSON.stringify(location, null, 2), "utf8");
  process.stdout.write(JSON.stringify(location, null, 2));
  await browser.close();
} catch (error) {
  await browser.close();
  throw error;
}
