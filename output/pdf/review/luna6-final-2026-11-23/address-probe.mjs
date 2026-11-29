import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const root = path.dirname(fileURLToPath(import.meta.url));
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.goto("http://localhost:3000/nearby-stations", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForSelector("#my-nearby-address-preset");
  await page.waitForFunction(() => !document.querySelector("#my-nearby-address-preset")?.disabled, { timeout: 60_000 });
  const before = await page.$eval("#my-nearby-address-preset", element => ({ expanded: element.getAttribute("aria-expanded"), disabled: element.disabled }));
  await page.$eval("#my-nearby-address-preset", element => element.click());
  await new Promise(resolve => setTimeout(resolve, 600));
  const after = await page.$eval("#my-nearby-address-preset", element => ({ expanded: element.getAttribute("aria-expanded"), disabled: element.disabled }));
  const options = await page.$$eval('[role="option"]', items => items.map(item => ({ text: item.innerText, html: item.outerHTML.slice(0, 1500) })));
  const openList = await page.$$eval('[role="listbox"]', items => items.map(item => item.outerHTML.slice(0, 5000)));
  await page.screenshot({ path: path.join(root, "address-suggestions.png"), fullPage: false });
  await fs.writeFile(path.join(root, "address-probe.json"), JSON.stringify({ before, after, options, openList }, null, 2), "utf8");
  process.stdout.write(JSON.stringify({ before, after, options, openList }, null, 2));
} finally { await browser.close(); }
