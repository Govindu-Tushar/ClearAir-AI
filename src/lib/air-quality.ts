import { formatRelativeMinutes, formatTimestamp } from "@/lib/date-utils";
import { isMicrogramsPerCubicMeter, mapParameterToPollutant } from "@/lib/openaq-adapter";
import type { AlertSeverity } from "@/types/alert";
import type {
  AirQualityBand,
  FreshnessEvaluation,
  Pollutant,
  PollutantCode,
  SeriesStats,
} from "@/types/measurement";
import type { Station } from "@/types/station";

export { formatRelativeMinutes, formatTimestamp };

export const POLLUTANTS: Record<PollutantCode, Pollutant> = {
  pm25: {
    code: "pm25",
    name: "Fine Particulate Matter",
    label: "PM2.5 (Fine Particulate)",
    shortLabel: "PM2.5",
    unit: "µg/m³",
    who24hGuideline: 15,
    elevatedThreshold: 35,
    description:
      "Fine inhalable particles ≤ 2.5 micrometers that penetrate deep into the respiratory tract.",
  },
  pm10: {
    code: "pm10",
    name: "Coarse Particulate Matter",
    label: "PM10 (Coarse Particulate)",
    shortLabel: "PM10",
    unit: "µg/m³",
    who24hGuideline: 45,
    elevatedThreshold: 80,
    description:
      "Inhalable dust, pollen, and road particles ≤ 10 micrometers (encompasses PM2.5 as a subset).",
  },
};

export const POLLUTANT_META = POLLUTANTS;

export function getAirQualityBand(
  pollutant: PollutantCode,
  value: number | null
): AirQualityBand {
  if (value === null || Number.isNaN(value)) return "unavailable";

  if (pollutant === "pm25") {
    if (value <= 15) return "good";
    if (value <= 35) return "moderate";
    if (value <= 55) return "elevated";
    return "unhealthy";
  }

  if (value <= 45) return "good";
  if (value <= 80) return "moderate";
  if (value <= 120) return "elevated";
  return "unhealthy";
}

export function getBandMeta(band: AirQualityBand): {
  label: string;
  textClass: string;
  bgClass: string;
  borderClass: string;
  dotColor: string;
  markerHex: string;
} {
  switch (band) {
    case "good":
      return {
        label: "Low Burden",
        textClass: "text-teal-300",
        bgClass: "bg-teal-500/15",
        borderClass: "border-teal-400/30",
        dotColor: "bg-teal-400",
        markerHex: "#2dd4bf",
      };
    case "moderate":
      return {
        label: "Moderate",
        textClass: "text-cyan-300",
        bgClass: "bg-cyan-500/15",
        borderClass: "border-cyan-400/30",
        dotColor: "bg-cyan-400",
        markerHex: "#22d3ee",
      };
    case "elevated":
      return {
        label: "Elevated",
        textClass: "text-amber-300",
        bgClass: "bg-amber-500/15",
        borderClass: "border-amber-400/30",
        dotColor: "bg-amber-400",
        markerHex: "#fbbf24",
      };
    case "unhealthy":
      return {
        label: "High Particulate",
        textClass: "text-rose-300",
        bgClass: "bg-rose-500/15",
        borderClass: "border-rose-400/30",
        dotColor: "bg-rose-400",
        markerHex: "#fb7185",
      };
    case "unavailable":
    default:
      return {
        label: "Unavailable",
        textClass: "text-slate-400",
        bgClass: "bg-slate-500/15",
        borderClass: "border-slate-500/30",
        dotColor: "bg-slate-400",
        markerHex: "#94a3b8",
      };
  }
}

export type PollutantSeverityStatus =
  | AirQualityBand
  | "historical_only"
  | "not_applicable";

export interface PollutantSeverityEvaluation {
  status: PollutantSeverityStatus;
  label: string;
  textClass: string;
  bgClass: string;
  borderClass: string;
  dotColor: string;
  markerHex: string;
  standardNote: string;
  explanation: string;
}

/**
 * Evaluates pollutant-specific severity independently from measurement freshness.
 * Never classifies stale or unavailable measurements as current air-quality conditions,
 * and never converts raw concentration into AQI.
 */
export function evaluatePollutantSeverity(params: {
  parameter: string;
  value: number | null;
  unit: string;
  freshness: FreshnessEvaluation;
}): PollutantSeverityEvaluation {
  const { parameter, value, unit, freshness } = params;

  if (value === null || Number.isNaN(value)) {
    return {
      status: "unavailable",
      label: "Unavailable",
      textClass: "text-slate-400",
      bgClass: "bg-slate-500/15",
      borderClass: "border-slate-500/30",
      dotColor: "bg-slate-400",
      markerHex: "#94a3b8",
      standardNote: "No reading reported",
      explanation:
        "Measurement is unavailable (missing sensor value; never substituted with zero).",
    };
  }

  if (
    freshness.status === "stale" ||
    freshness.status === "unavailable"
  ) {
    return {
      status: "historical_only",
      label: "Not Current (Stale)",
      textClass: "text-amber-300",
      bgClass: "bg-amber-500/10",
      borderClass: "border-amber-400/30",
      dotColor: "bg-slate-400",
      markerHex: "#64748b",
      standardNote: "Excluded from current severity",
      explanation:
        freshness.ageMinutes !== null
          ? `Observed ${formatRelativeMinutes(freshness.ageMinutes)}; excluded from current air-quality severity.`
          : "Stale observation; excluded from current air-quality severity.",
    };
  }

  const mapped = mapParameterToPollutant(parameter);
  if (mapped === "other" || !isMicrogramsPerCubicMeter(unit)) {
    return {
      status: "not_applicable",
      label: "Telemetry Only",
      textClass: "text-slate-300",
      bgClass: "bg-slate-500/12",
      borderClass: "border-slate-500/30",
      dotColor: "bg-slate-400",
      markerHex: "#94a3b8",
      standardNote: `Native unit: ${unit}`,
      explanation:
        "Auxiliary or non-standard parameter; concentration preserved without AQI conversion.",
    };
  }

  const band = getAirQualityBand(mapped, value);
  const meta = getBandMeta(band);
  const guideline = POLLUTANTS[mapped].who24hGuideline;
  const labelPrefix = POLLUTANTS[mapped].shortLabel;

  return {
    status: band,
    label: meta.label,
    textClass: meta.textClass,
    bgClass: meta.bgClass,
    borderClass: meta.borderClass,
    dotColor: meta.dotColor,
    markerHex: meta.markerHex,
    standardNote: `${labelPrefix} WHO 24h ref: ${guideline} µg/m³ (not AQI)`,
    explanation: `Concentration ${value} µg/m³ evaluated against ${labelPrefix} particulate reference bands (${guideline} µg/m³ 24h guideline).`,
  };
}

export function getSeverityMeta(severity: AlertSeverity): {
  label: string;
  textClass: string;
  bgClass: string;
  borderClass: string;
} {
  switch (severity) {
    case "critical":
      return {
        label: "Critical",
        textClass: "text-rose-300",
        bgClass: "bg-rose-500/15",
        borderClass: "border-rose-400/35",
      };
    case "warning":
      return {
        label: "Warning",
        textClass: "text-amber-300",
        bgClass: "bg-amber-500/15",
        borderClass: "border-amber-400/35",
      };
    case "advisory":
    default:
      return {
        label: "Advisory",
        textClass: "text-cyan-300",
        bgClass: "bg-cyan-500/15",
        borderClass: "border-cyan-400/35",
      };
  }
}

export function getStationPollutantValue(
  station: Pick<Station, "latestPm25" | "latestPm10">,
  pollutant: PollutantCode
): number | null {
  return pollutant === "pm25" ? station.latestPm25 : station.latestPm10;
}

export function computeSeriesStats(values: Array<number | null>): SeriesStats {
  const valid = values.filter((v): v is number => v !== null && !Number.isNaN(v));
  const total = values.length;
  const missingCount = total - valid.length;
  if (valid.length === 0) {
    return {
      min: null,
      max: null,
      avg: null,
      validCount: 0,
      missingCount,
      completenessPercent: 0,
    };
  }
  const min = Math.min(...valid);
  const max = Math.max(...valid);
  const sum = valid.reduce((acc, v) => acc + v, 0);
  return {
    min: Number(min.toFixed(1)),
    max: Number(max.toFixed(1)),
    avg: Number((sum / valid.length).toFixed(1)),
    validCount: valid.length,
    missingCount,
    completenessPercent: total > 0 ? Math.round((valid.length / total) * 100) : 0,
  };
}
