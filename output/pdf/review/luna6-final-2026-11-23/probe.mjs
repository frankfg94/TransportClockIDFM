import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const root = path.dirname(fileURLToPath(import.meta.url));
const browser = await puppeteer.launch({
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-webgl", "--ignore-gpu-blocklist",
    "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  page.on("console", message => { if (message.type() === "error") process.stderr.write(`console: ${message.text()}\n`); });
  page.on("pageerror", error => process.stderr.write(`pageerror: ${error.stack || error.message}\n`));
  await page.goto("http://localhost:3000/nearby-stations", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForSelector("#my-nearby-address-preset", { timeout: 30_000 });
  await new Promise(resolve => setTimeout(resolve, 4_000));
  const state = await page.$eval("#my-nearby-address-preset", element => ({
    tag: element.tagName,
    role: element.getAttribute("role"),
    value: element.value,
    outerHTML: element.outerHTML,
    parentHTML: element.parentElement?.outerHTML.slice(0, 5000),
  }));
  await page.screenshot({ path: path.join(root, "nearby-stations-initial.png"), fullPage: false });
  await fs.writeFile(path.join(root, "probe.json"), JSON.stringify({ url: page.url(), state }, null, 2), "utf8");
  process.stdout.write(JSON.stringify({ url: page.url(), state }, null, 2));
} finally {
  await browser.close();
}
