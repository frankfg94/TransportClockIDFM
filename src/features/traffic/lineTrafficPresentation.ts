import { getTrafficAlertPresentation, type TrafficAlertSymbol, type TrafficTone } from "./trafficPresentation";
import { getCurrentTrafficDisruptions, getUpcomingTrafficDisruptions } from "./trafficTiming";
import type { TrafficLineReport, TrafficLineStatus } from "./types";

export type TrafficLineSymbol = TrafficAlertSymbol | "roadwork" | "";

export function getLineTrafficPresentation(report: TrafficLineReport | undefined): {
  status: TrafficLineStatus;
  symbol: TrafficLineSymbol;
  tone?: TrafficTone;
} {
  if (!report) return { status: "unknown", symbol: "" };
  const current = getCurrentTrafficDisruptions(report.disruptions);
  const alert = getTrafficAlertPresentation(current);
  const status = report.status;
  if (alert) return { status, symbol: alert.symbol, tone: alert.tone };
  if (!current.length && getUpcomingTrafficDisruptions(report.disruptions).length) {
    return { status: "normal", symbol: "roadwork" };
  }
  if (status === "disrupted" || status === "error") return { status, symbol: "x" };
  if (status === "planned" || status === "information") return { status, symbol: "!" };
  return { status, symbol: "" };
}
