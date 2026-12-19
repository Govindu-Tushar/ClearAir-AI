import { formatRelativeMinutes, getElapsedMinutes } from "@/lib/date-utils";
import type {
  FreshnessEvaluation,
  FreshnessLevel,
  FreshnessThresholds,
} from "@/types/measurement";

export const DEFAULT_FRESHNESS_THRESHOLDS: FreshnessThresholds = {
  freshMaxMinutes: 60,
  delayedMaxMinutes: 240,
  staleMaxMinutes: 1440,
};

export interface EvaluateFreshnessOptions {
  /** Actual environmental observation timestamp (MUST NOT be ingestion time) */
  observedAt: string | null | undefined;
  /** Reference clock ISO timestamp or epoch ms; defaults to current wall clock */
  referenceClock?: string | number;
  /** Whether a valid numeric reading exists on this channel/station */
  hasValidMeasurement?: boolean;
  /** Configurable age thresholds in minutes */
  thresholds?: Partial<FreshnessThresholds>;
  /** Simulated demo readings are never labeled LIVE */
  isSimulated?: boolean;
}

/**
 * Classifies environmental telemetry into LIVE (Fresh Demo in demo mode),
 * DELAYED, STALE, or UNAVAILABLE using the actual observation timestamp
 * and configurable age thresholds.
 */
export function evaluateFreshness({
  observedAt,
  referenceClock = Date.now(),
  hasValidMeasurement = true,
  thresholds,
  isSimulated = false,
}: EvaluateFreshnessOptions): FreshnessEvaluation {
  const config: FreshnessThresholds = {
    ...DEFAULT_FRESHNESS_THRESHOLDS,
    ...thresholds,
  };

  const ageMinutes = getElapsedMinutes(observedAt, referenceClock);

  if (ageMinutes === null || !hasValidMeasurement) {
    return buildFreshnessEvaluation(
      "unavailable",
      ageMinutes,
      observedAt ?? null,
      isSimulated
    );
  }

  if (ageMinutes <= config.freshMaxMinutes) {
    return buildFreshnessEvaluation(
      "fresh",
      ageMinutes,
      observedAt ?? null,
      isSimulated
    );
  }

  if (ageMinutes <= config.delayedMaxMinutes) {
    return buildFreshnessEvaluation(
      "delayed",
      ageMinutes,
      observedAt ?? null,
      isSimulated
    );
  }

  return buildFreshnessEvaluation(
    "stale",
    ageMinutes,
    observedAt ?? null,
    isSimulated
  );
}

export function buildFreshnessEvaluation(
  status: FreshnessLevel,
  ageMinutes: number | null,
  observedAt: string | null,
  isSimulated = false
): FreshnessEvaluation {
  const ageHint =
    ageMinutes !== null ? formatRelativeMinutes(ageMinutes) : undefined;

  switch (status) {
    case "fresh":
      return {
        status,
        label: isSimulated ? "Fresh (Demo)" : "Live",
        shortLabel: isSimulated ? "Fresh" : "Live",
        ageMinutes,
        observedAt,
        isCurrent: true,
        description: ageHint
          ? `Observed ${ageHint} (within active freshness window).`
          : "Observed within active freshness window.",
      };
    case "delayed":
      return {
        status,
        label: "Delayed",
        shortLabel: "Delayed",
        ageMinutes,
        observedAt,
        isCurrent: false,
        description: ageHint
          ? `Observation is ${ageHint} old; telemetry lag detected (not live).`
          : "Observation is delayed beyond the live window.",
      };
    case "stale":
      return {
        status,
        label: "Stale",
        shortLabel: "Stale",
        ageMinutes,
        observedAt,
        isCurrent: false,
        description: ageHint
          ? `Stale observation (${ageHint} old). Never treat old readings as live.`
          : "Stale observation. Never treat old readings as live.",
      };
    case "unavailable":
    default:
      return {
        status: "unavailable",
        label: "Unavailable",
        shortLabel: "Unavailable",
        ageMinutes,
        observedAt,
        isCurrent: false,
        description: ageHint
          ? `Measurement unavailable (${ageHint} since last station timestamp).`
          : "Observation timestamp or measurement unavailable.",
      };
  }
}

export function getFreshnessStyles(status: FreshnessLevel): {
  textClass: string;
  bgClass: string;
  borderClass: string;
  dotClass: string;
} {
  switch (status) {
    case "fresh":
      return {
        textClass: "text-teal-300",
        bgClass: "bg-teal-500/10",
        borderClass: "border-teal-400/30",
        dotClass: "bg-teal-400",
      };
    case "delayed":
      return {
        textClass: "text-cyan-300",
        bgClass: "bg-cyan-500/10",
        borderClass: "border-cyan-400/30",
        dotClass: "bg-cyan-400",
      };
    case "stale":
      return {
        textClass: "text-amber-300",
        bgClass: "bg-amber-500/15",
        borderClass: "border-amber-400/35",
        dotClass: "bg-amber-400",
      };
    case "unavailable":
    default:
      return {
        textClass: "text-rose-300",
        bgClass: "bg-rose-500/15",
        borderClass: "border-rose-400/35",
        dotClass: "bg-rose-400",
      };
  }
}
