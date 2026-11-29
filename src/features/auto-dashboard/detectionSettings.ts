export const AUTO_DASHBOARD_MODES = ["BUS", "NOCTILIEN", "TRAM", "RER"] as const;
export type AutoDashboardMode = (typeof AUTO_DASHBOARD_MODES)[number];

export const AUTO_DASHBOARD_MAX_RADIUS_METERS = 5_000;
export const AUTO_DASHBOARD_RADII = [500, 1_000, 1_500, 2_000, 3_000, AUTO_DASHBOARD_MAX_RADIUS_METERS] as const;

export interface AutoDashboardDetection {
  radiusMeters: number;
  walkingMinutes: Readonly<Record<AutoDashboardMode, number>>;
}

export const DEFAULT_AUTO_DASHBOARD_DETECTION: AutoDashboardDetection = {
  radiusMeters: 1_500,
  walkingMinutes: { BUS: 5, NOCTILIEN: 5, TRAM: 10, RER: 15 },
};

export function normalizeAutoDashboardDetection(value: unknown): AutoDashboardDetection {
  const input = value && typeof value === "object" ? (value as Partial<AutoDashboardDetection>) : {};
  const defaults = DEFAULT_AUTO_DASHBOARD_DETECTION;
  function minutes(mode: AutoDashboardMode): number {
    const limit = input.walkingMinutes?.[mode];
    return typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= 30
      ? limit : defaults.walkingMinutes[mode];
  }
  return {
    radiusMeters: AUTO_DASHBOARD_RADII.find((radius) => radius === input.radiusMeters) ?? defaults.radiusMeters,
    walkingMinutes: { BUS: minutes("BUS"), NOCTILIEN: minutes("NOCTILIEN"), TRAM: minutes("TRAM"), RER: minutes("RER") },
  };
}
