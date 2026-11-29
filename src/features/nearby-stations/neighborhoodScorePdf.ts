import { toServerApiUrl } from "../../services/serverApi";
import type { NearbyRealEstatePdfReport } from "./realEstatePdfModel";

export interface NeighborhoodScorePdfSection {
  title: string;
  subtitle?: string;
  items: readonly string[];
}

export interface NearbyRealEstatePdfState {
  loading: boolean;
  section?: NeighborhoodScorePdfSection;
  report?: NearbyRealEstatePdfReport;
  market?: { status: "ready" | "loading" | "missing" | "stale" | "error"; rentStatus: "ready" | "loading" | "missing" | "error"; historyStatus?: "ready" | "missing"; typeStatus?: "missing"; durationMs?: number; coverage?: "neighborhood" | "city" | "undivided-city" };
}

export type NearbyTrafficPdfState = NearbyRealEstatePdfState;

export interface PreparedNeighborhoodPdf {
  bytes: Uint8Array;
  /** The same page images embedded in the resulting A4 PDF. */
  pages: readonly string[];
}

export async function prepareNeighborhoodScorePdf(
  root: HTMLElement,
  title: string,
  signal: AbortSignal,
): Promise<PreparedNeighborhoodPdf> {
  const sheets = Array.from(root.querySelectorAll<HTMLElement>("[data-verdict-pdf-sheet]"));
  if (!sheets.length) throw new Error("Verdict PDF has no pages");
  // Inline official images before html2canvas copies the page. A logo can be
  // visible in the browser while its remote URL is unusable in the capture.
  const embeddedIcons = new Map<string, Promise<string>>();
  const iconData = new Map<string, string>();
  const externalIconSources = new Set<string>();
  await Promise.all(Array.from(root.querySelectorAll<HTMLImageElement>(".line-icon-badge img")).map(async image => {
    const source = image.currentSrc || image.src;
    const url = new URL(source, location.href);
    if (url.origin === location.origin || url.protocol === "data:") return;
    const attributeSource = image.getAttribute("src") ?? source;
    externalIconSources.add(source);
    externalIconSources.add(attributeSource);
    let embedded = embeddedIcons.get(source);
    if (!embedded) {
      embedded = (async () => {
        const iconSignal = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
        const candidates = JSON.parse(image.getAttribute("data-line-icon-candidates") ?? "[]") as string[];
        for (const candidate of new Set([source, ...candidates])) {
          iconSignal.throwIfAborted();
          try {
            return await embedLineIcon(candidate, iconSignal);
          } catch {
            // The next official image may be available when this host or asset is not.
          }
        }
        throw new Error("Official line pictogram unavailable");
      })();
      embeddedIcons.set(source, embedded);
    }
    try {
      const data = await embedded;
      iconData.set(source, data);
      iconData.set(attributeSource, data);
    } catch {
      signal.throwIfAborted();
      // The clone receives a text badge below when this optional icon failed.
    }
  }));
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import("html2canvas"), import("jspdf")]);
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true, putOnlyUsedFonts: true });
  pdf.setProperties({ title, creator: "TransportClock" });
  const pages: string[] = [];
  for (const [index, sheet] of sheets.entries()) {
    signal.throwIfAborted();
    const canvas = await html2canvas(sheet, {
      backgroundColor: "#ffffff",
      logging: false,
      scale: 2,
      windowWidth: 1000,
      windowHeight: 1200,
      scrollX: 0,
      scrollY: 0,
      ignoreElements: element => (
        element.parentElement === document.body && element !== root
        && element.tagName !== "STYLE" && element.tagName !== "LINK"
      ) || (element.parentElement === root && element !== sheet.parentElement),
      onclone: (_, clonedSheet) => {
        for (const image of clonedSheet.querySelectorAll<HTMLImageElement>(".line-icon-badge img")) {
          const attributeSource = image.getAttribute("src") ?? "";
          const source = image.currentSrc || image.src || attributeSource;
          const embedded = iconData.get(attributeSource) ?? iconData.get(source);
          if (embedded) {
            image.setAttribute("src", embedded);
          } else if (externalIconSources.has(attributeSource) || externalIconSources.has(source)) {
            const fallback = image.ownerDocument.createElement("span");
            fallback.className = "line-icon-badge__fallback";
            fallback.setAttribute("role", "img");
            const label = image.alt.replace(/^\s*(?:ligne|line)\s+/iu, "").trim() || "?";
            fallback.setAttribute("aria-label", image.alt || label);
            fallback.textContent = label;
            Object.assign(fallback.style, {
              alignItems: "center", background: "#eef0f7", border: "1px solid #d5dae6",
              borderRadius: "5px", boxSizing: "border-box", color: "#202240", display: "inline-flex",
              fontFamily: "Arial, sans-serif", fontSize: "10px", fontWeight: "700", height: "22px",
              justifyContent: "center", lineHeight: "1", maxWidth: "58px", minWidth: label.length > 2 ? "34px" : "28px",
              overflow: "hidden", padding: "0 4px", whiteSpace: "nowrap",
            });
            image.replaceWith(fallback);
          }
        }
        // Lay the current page at the origin in the capture iframe.
        Object.assign(clonedSheet.closest<HTMLElement>(".verdict-pdf")!.style, {
          position: "absolute", inset: "0 auto auto 0",
        });
      },
    });
    try {
      if (index > 0) pdf.addPage();
      signal.throwIfAborted();
      const image = canvas.toDataURL("image/jpeg", 0.94);
      pdf.addImage(image, "JPEG", 0, 0,
        pdf.internal.pageSize.getWidth(), pdf.internal.pageSize.getHeight());
      pages.push(image);
      const bounds = sheet.getBoundingClientRect?.();
      if (bounds?.width && bounds.height) {
        const sx = pdf.internal.pageSize.getWidth() / bounds.width;
        const sy = pdf.internal.pageSize.getHeight() / bounds.height;
        for (const anchor of sheet.querySelectorAll<HTMLAnchorElement>("a[href]")) {
          if (!/^https?:\/\//iu.test(anchor.href)) continue;
          for (const rect of anchor.getClientRects()) {
            if (rect.width > 0 && rect.height > 0) pdf.link((rect.left - bounds.left) * sx, (rect.top - bounds.top) * sy,
              rect.width * sx, rect.height * sy, { url: anchor.href });
          }
        }
      }
    } finally {
      canvas.width = canvas.height = 0;
    }
  }
  signal.throwIfAborted();
  return { bytes: new Uint8Array(pdf.output("arraybuffer")), pages };
}

async function embedLineIcon(source: string, signal: AbortSignal): Promise<string> {
  const url = new URL(source, location.href);
  const isRatp = url.hostname === "www.ratp.fr";
  const request = isRatp ? toServerApiUrl(`/api/verdict-line-icon?url=${encodeURIComponent(url.href)}`) : url.href;
  if (url.protocol !== "https:" && url.origin !== location.origin) throw new Error("Unsupported pictogram URL");
  const response = await fetch(request, { signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]) });
  if (!response.ok) throw new Error("Official line pictogram unavailable");
  const blob = await response.blob();
  if (!blob.type.startsWith("image/")) throw new Error("Pictogram response is not an image");
  const imageUrl = URL.createObjectURL(blob);
  try {
    const logo = new Image();
    logo.src = imageUrl;
    await logo.decode();
    const canvas = document.createElement("canvas");
    const scale = Math.min(184 / logo.naturalWidth, 104 / logo.naturalHeight);
    canvas.width = Math.max(1, Math.round(logo.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(logo.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Line pictogram rasterization unavailable");
    context.drawImage(logo, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}
