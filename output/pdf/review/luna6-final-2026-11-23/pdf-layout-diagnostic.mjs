import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const root = path.dirname(fileURLToPath(import.meta.url));
const origin = JSON.parse(await fs.readFile(path.join(root, "chatenay", "location.json"), "utf8"));
const url = new URL(origin.verdictUrl);
url.searchParams.set("pdf", "1");
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-webgl",
  "--ignore-gpu-blocklist", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", error => errors.push(error.stack || error.message));
  await page.setViewport({ width: 1100, height: 1000, deviceScaleFactor: 1 });
  await page.goto(url.toString(), { waitUntil: "domcontentloaded", timeout: 90_000 });
  await page.waitForFunction(() => document.querySelectorAll(".verdict-pdf--preview [data-verdict-pdf-sheet]").length > 0, { timeout: 300_000 });
  await page.waitForFunction(() => [...document.querySelectorAll(".verdict-pdf--preview [data-verdict-pdf-sheet]")]
    .every(sheet => !sheet.querySelector(".vr-map-loading")), { timeout: 120_000 }).catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 5_000));
  const result = await page.evaluate(() => {
    const root = document.querySelector(".verdict-pdf--preview");
    const sheets = [...document.querySelectorAll(".verdict-pdf--preview [data-verdict-pdf-sheet]")];
    return { url: location.href, pageCount: sheets.length,
      layoutError: root?.querySelector(".vr-layout-error")?.innerText ?? null,
      pages: sheets.map((sheet, index) => {
        const body = sheet.querySelector("[data-pdf-body]");
        const flow = body?.firstElementChild;
        const figure = sheet.querySelector(".vr-map-figure");
        return { page: index + 1, id: sheet.dataset.verdictPdfSheet, title: sheet.querySelector("h2")?.innerText?.trim() ?? "",
          sheet: { width: sheet.clientWidth, height: sheet.clientHeight },
          body: body && { width: body.clientWidth, height: body.clientHeight, scrollHeight: body.scrollHeight },
          flow: flow && { width: flow.clientWidth, height: flow.offsetHeight, scrollHeight: flow.scrollHeight },
          map: figure && { kind: figure.dataset.verdictMap, height: figure.clientHeight, image: Boolean(figure.querySelector(".vr-map-image")),
            loading: Boolean(figure.querySelector(".vr-map-loading")), notice: figure.querySelector(".vr-map-notice")?.innerText?.trim() ?? null },
          accessRows: sheet.querySelectorAll(".vr-access-row").length,
        };
      }),
    };
  });
  result.browserErrors = errors;
  await fs.writeFile(path.join(root, "chatenay", "pdf-layout-diagnostic.json"), JSON.stringify(result, null, 2), "utf8");
  process.stdout.write(JSON.stringify({ pageCount: result.pageCount, layoutError: result.layoutError,
    overflows: result.pages.filter(page => page.body && page.flow && page.flow.height > page.body.height + 1)
      .map(page => ({ page: page.page, id: page.id, title: page.title, flowHeight: page.flow.height, bodyHeight: page.body.height })),
    mapFailures: result.pages.filter(page => page.map && (page.map.loading || !page.map.image)).map(page => ({ page: page.page, id: page.id, ...page.map })),
    browserErrors: errors.length }) + "\n");
} finally {
  await browser.close();
}
