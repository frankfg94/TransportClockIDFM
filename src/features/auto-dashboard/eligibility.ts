import type { GlobalMapMode } from "../transport-map/contracts/manifest";
import {
  DEFAULT_AUTO_DASHBOARD_DETECTION,
  type AutoDashboardDetection,
  type AutoDashboardMode,
} from "./detectionSettings";

export function autoDashboardLimitSeconds(
  mode: GlobalMapMode,
  detection: AutoDashboardDetection = DEFAULT_AUTO_DASHBOARD_DETECTION,
): number | undefined {
  const minutes = detection.walkingMinutes[mode as AutoDashboardMode];
  return minutes === undefined ? undefined : minutes * 60;
}

export function isAutoDashboardEligible(
  mode: GlobalMapMode,
  seconds: number | undefined,
  detection?: AutoDashboardDetection,
): boolean {
  const limit = autoDashboardLimitSeconds(mode, detection);
  return limit !== undefined && seconds !== undefined && Number.isFinite(seconds)
    && seconds >= 0 && seconds <= limit;
}
