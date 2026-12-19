import type { FreshnessLevel } from "../../../src/types/measurement";
import type { StationWithFreshness } from "../../../src/types/station";
import type {
  GroundedTelemetryResult,
  HistoricalTrendEvidence,
  TelemetryAlertEvidence,
} from "./assistant-context";

export const AWS_ANALYTICS_PROVIDER_LABEL = "AWS Analytics Engine";
export const MIN_TREND_POINTS = 3;
export const MIN_ANOMALY_POINTS = 6;
export const MIN_FORECAST_POINTS = 6;
export const FORECAST_HORIZON_HOURS = [1, 2, 3] as const;

export interface IndexedHourlyPoint {
  offsetHour: number;
  observedAtUtc: string;
  observedAtIst: string;
  value: number;
}

export interface MovingAverageSummary {
  ma3: number | null;
  ma6: number | null;
  ma24: number | null;
}

export interface SafePercentageChangeResult {
  percent: number | null;
  reason?: string;
}

export interface TrendDirectionResult {
  direction: "rising" | "falling" | "stable" | "insufficient_data";
  slopePerHour: number | null;
  sampleCount: number;
}

export interface AnomalyDetectionResult {
  method: string;
  evaluatedCount: number;
  anomalies: Array<{
    observedAtUtc: string;
    observedAtIst: string;
    value: number;
    score: number;
  }>;
  note?: string;
}

export interface ShortTermForecastResult {
  available: boolean;
  modelName: string;
  sampleCount: number;
  horizonEstimates: Array<{
    horizonHours: number;
    targetUtc: string;
    estimatedValue: number;
    unit: "µg/m³";
  }>;
  limitations: string;
  reasonIfUnavailable?: string;
}

function round1(value: number): number {
  return Number(value.toFixed(1));
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function median(sortedValues: number[]): number {
  const n = sortedValues.length;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) {
    return sortedValues[mid];
  }
  return (sortedValues[mid - 1] + sortedValues[mid]) / 2;
}

export function computeMovingAverage(
  values: number[],
  windowSize: number
): number | null {
  if (windowSize <= 0 || values.length < windowSize) {
    return null;
  }
  const slice = values.slice(-windowSize);
  const sum = slice.reduce((acc, v) => acc + v, 0);
  return round1(sum / slice.length);
}

export function computeMovingAveragesSummary(
  values: number[]
): MovingAverageSummary {
  return {
    ma3: computeMovingAverage(values, 3),
    ma6: computeMovingAverage(values, 6),
    ma24: computeMovingAverage(values, 24),
  };
}

/**
 * Computes percentage change only when baseline is a valid positive value >= 1 µg/m³.
 * Avoids dividing by zero or blowing up near-zero sensor baselines.
 */
export function computeSafePercentageChange(
  baseline: number | null,
  current: number | null
): SafePercentageChangeResult {
  if (
    baseline === null ||
    current === null ||
    !Number.isFinite(baseline) ||
    !Number.isFinite(current)
  ) {
    return {
      percent: null,
      reason: "Insufficient non-missing baseline or latest reading.",
    };
  }
  if (baseline < 1) {
    return {
      percent: null,
      reason:
        "Percentage change omitted because baseline concentration is below 1 µg/m³.",
    };
  }
  return {
    percent: round1(((current - baseline) / baseline) * 100),
  };
}

/**
 * Ordinary least-squares slope over recent valid hourly observations.
 */
export function computeTrendDirection(
  points: Array<{ offsetHour: number; value: number }>
): TrendDirectionResult {
  const n = points.length;
  if (n < MIN_TREND_POINTS) {
    return {
      direction: "insufficient_data",
      slopePerHour: null,
      sampleCount: n,
    };
  }

  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;

  for (const pt of points) {
    sumX += pt.offsetHour;
    sumY += pt.value;
    sumXX += pt.offsetHour * pt.offsetHour;
    sumXY += pt.offsetHour * pt.value;
  }

  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) {
    return {
      direction: "stable",
      slopePerHour: 0,
      sampleCount: n,
    };
  }

  const slope = (n * sumXY - sumX * sumY) / denom;
  const roundedSlope = round2(slope);
  const direction =
    slope > 0.75 ? "rising" : slope < -0.75 ? "falling" : "stable";

  return {
    direction,
    slopePerHour: roundedSlope,
    sampleCount: n,
  };
}

/**
 * Detects hourly concentration anomalies using Absolute Modified Z-Score >= 3.0 (MAD-based),
 * falling back to Sample Z-Score (>= 2.0) when MAD == 0 and stddev > 0.
 * Requires at least 6 valid hourly observations.
 */
export function detectStatisticalAnomalies(
  points: Array<{
    observedAtUtc: string;
    observedAtIst: string;
    value: number;
  }>
): AnomalyDetectionResult {
  const n = points.length;
  if (n < MIN_ANOMALY_POINTS) {
    return {
      method:
        "Absolute Modified Z-Score >= 3.0 with Sample Z-Score (>= 2.0) fallback",
      evaluatedCount: n,
      anomalies: [],
      note: `Insufficient observations for anomaly detection (${n} valid hours; requires at least ${MIN_ANOMALY_POINTS}).`,
    };
  }

  const sorted = [...points.map((p) => p.value)].sort((a, b) => a - b);
  const med = median(sorted);
  const absDevs = sorted.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const mad = median(absDevs);

  if (mad > 0) {
    const method = "Absolute Modified Z-Score >= 3.0";
    const anomalies = points
      .map((pt) => ({
        ...pt,
        score: round2((0.6745 * Math.abs(pt.value - med)) / mad),
      }))
      .filter((pt) => pt.score >= 3.0);
    return { method, evaluatedCount: n, anomalies };
  }

  const mean = points.reduce((acc, p) => acc + p.value, 0) / n;
  const variance =
    points.reduce((acc, p) => acc + (p.value - mean) ** 2, 0) / (n - 1);
  const stddev = Math.sqrt(variance);
  const method = "Sample Z-Score (threshold >= 2.0; MAD was zero)";

  if (stddev === 0) {
    return {
      method,
      evaluatedCount: n,
      anomalies: [],
      note: "Series variance is zero across evaluated hours.",
    };
  }

  const anomalies = points
    .map((pt) => ({
      ...pt,
      score: round2(Math.abs(pt.value - mean) / stddev),
    }))
    .filter((pt) => pt.score >= 2.0);

  return { method, evaluatedCount: n, anomalies };
}

/**
 * Produces explicitly labeled 1h-3h short-term estimates using a damped local linear trend
 * over at least 6 recent valid hourly observations when the latest reading is not stale/unavailable.
 */
export function computeShortTermEstimate(
  points: IndexedHourlyPoint[],
  latestFreshness: FreshnessLevel
): ShortTermForecastResult {
  const modelName =
    "Damped Linear Persistence Estimate (0.5x OLS hourly slope, clamped >= 0 µg/m³)";
  const limitations =
    "Statistical estimate only — assumes short-term concentration persistence without meteorological, wind, traffic, or emission inputs. Never a predictive atmospheric dispersion model or medical guidance.";

  if (latestFreshness === "stale" || latestFreshness === "unavailable") {
    return {
      available: false,
      modelName,
      sampleCount: points.length,
      horizonEstimates: [],
      limitations,
      reasonIfUnavailable: `Forecast omitted because latest telemetry channel status is "${latestFreshness}".`,
    };
  }

  if (points.length < MIN_FORECAST_POINTS) {
    return {
      available: false,
      modelName,
      sampleCount: points.length,
      horizonEstimates: [],
      limitations,
      reasonIfUnavailable: `Forecast omitted because only ${points.length} valid hourly points were retrieved (minimum ${MIN_FORECAST_POINTS} required).`,
    };
  }

  const recentWindow = points.slice(-12);
  const trend = computeTrendDirection(recentWindow);
  const lastPoint = recentWindow[recentWindow.length - 1];
  const lastMs = Date.parse(lastPoint.observedAtUtc);
  const slope = trend.slopePerHour ?? 0;

  const horizonEstimates = FORECAST_HORIZON_HOURS.map((h) => {
    const damping = 1 - Math.pow(0.5, h);
    const projected = Math.max(
      0,
      round1(lastPoint.value + slope * damping * 1.5)
    );
    return {
      horizonHours: h,
      targetUtc: new Date(lastMs + h * 3600 * 1000).toISOString(),
      estimatedValue: projected,
      unit: "µg/m³" as const,
    };
  });

  return {
    available: true,
    modelName,
    sampleCount: recentWindow.length,
    horizonEstimates,
    limitations,
  };
}

function formatChannelSummary(
  st: StationWithFreshness,
  pollutant: "pm25" | "pm10"
): string {
  const value = pollutant === "pm25" ? st.latestPm25 : st.latestPm10;
  const fresh = pollutant === "pm25" ? st.pm25Freshness : st.pm10Freshness;
  const channelObservedAt =
    pollutant === "pm25" ? st.pm25ObservedAt : st.pm10ObservedAt;
  const label = pollutant === "pm25" ? "PM2.5" : "PM10";
  const valueStr =
    value !== null ? `**${value} ${st.unit}**` : "**Unavailable** (missing)";
  const timeStr =
    value === null
      ? "Unavailable"
      : (channelObservedAt !== undefined
          ? channelObservedAt
          : st.lastObservedAt) || "Unavailable";
  const statusLabel = value === null ? "Unavailable" : fresh.label;

  return `- **${label}**: ${valueStr} · Status: *${statusLabel}* · Observed: \`${timeStr}\``;
}

function toIndexedPoints(
  channel: NonNullable<HistoricalTrendEvidence["pm25"]>
): IndexedHourlyPoint[] {
  const validChronological = channel.recentChronologicalPoints
    .filter(
      (pt) =>
        !pt.isMissing &&
        pt.value !== null &&
        Number.isFinite(Date.parse(pt.observedAtUtc))
    )
    .sort(
      (a, b) => Date.parse(a.observedAtUtc) - Date.parse(b.observedAtUtc)
    );

  if (validChronological.length === 0) {
    return [];
  }

  const baseMs = Date.parse(validChronological[0].observedAtUtc);

  return validChronological.map((pt) => ({
    offsetHour: Math.round((Date.parse(pt.observedAtUtc) - baseMs) / 3600_000),
    observedAtUtc: pt.observedAtUtc,
    observedAtIst: pt.observedAtIst,
    value: pt.value as number,
  }));
}

function buildTrendIntelligenceLines(
  trend: HistoricalTrendEvidence,
  station: StationWithFreshness | undefined,
  includeForecast: boolean
): string[] {
  const lines: string[] = [
    `### ${trend.stationName} (${trend.city}) — Window \`${trend.windowStartIst}\` to \`${trend.windowEndIst}\``,
  ];

  for (const pollutant of ["pm25", "pm10"] as const) {
    const ch = trend[pollutant];
    if (!ch) continue;
    const tag = pollutant === "pm25" ? "PM2.5" : "PM10";
    const indexed = toIndexedPoints(ch);
    const values = indexed.map((p) => p.value);
    const trendDir = computeTrendDirection(indexed);
    const ma = computeMovingAveragesSummary(values);
    const firstValid = values.length > 0 ? values[0] : null;
    const pct = computeSafePercentageChange(firstValid, ch.latest);
    const anomalyRes = detectStatisticalAnomalies(indexed);

    if (ch.validHoursCount === 0) {
      lines.push(
        `- **${tag}**: **Unavailable** (0 valid hourly readings; ${ch.missingHoursCount} missing hours in window).`
      );
      continue;
    }

    const maParts = [
      ma.ma3 !== null ? `3h MA: ${ma.ma3} ${ch.unit}` : null,
      ma.ma6 !== null ? `6h MA: ${ma.ma6} ${ch.unit}` : null,
      ma.ma24 !== null ? `24h MA: ${ma.ma24} ${ch.unit}` : null,
    ].filter(Boolean);

    const pctText =
      pct.percent !== null
        ? `${pct.percent > 0 ? "+" : ""}${pct.percent}%`
        : `Unavailable (${pct.reason})`;

    lines.push(
      `- **${tag}** (${ch.validHoursCount} valid / ${ch.missingHoursCount} missing hours): Avg **${ch.avg} ${ch.unit}**, Min **${ch.min} ${ch.unit}**, Max **${ch.max} ${ch.unit}**, Latest **${ch.latest} ${ch.unit}**`
    );
    lines.push(
      `  - **Trend Direction**: *${trendDir.direction}*${trendDir.slopePerHour !== null
        ? ` (${trendDir.slopePerHour > 0 ? "+" : ""}${trendDir.slopePerHour} ${ch.unit}/hr)`
        : ""
      } · **Window Change**: ${pctText}`
    );
    const slopeDisagreesWithWindow =
      pct.percent !== null &&
      ((trendDir.direction === "rising" && pct.percent < -1) ||
        (trendDir.direction === "falling" && pct.percent > 1) ||
        (trendDir.direction === "stable" && Math.abs(pct.percent) >= 5));
    if (slopeDisagreesWithWindow) {
      lines.push(
        `  - **Why Trend & Window Change Differ**: The fitted OLS linear slope reflects the overall direction across all ${ch.validHoursCount} valid hours, whereas Window Change compares only the first valid hour to the latest observation.`
      );
    }
    if (maParts.length > 0) {
      lines.push(`  - **Moving Averages**: ${maParts.join(" · ")}`);
    }
    if (anomalyRes.anomalies.length > 0) {
      const flagged = anomalyRes.anomalies
        .slice(0, 3)
        .map((a) => `${a.observedAtIst}: ${a.value} ${ch.unit} (score ${a.score})`)
        .join("; ");
      lines.push(`  - **Anomalies** (${anomalyRes.method}): ${flagged}`);
    } else {
      lines.push(
        `  - **Anomalies** (${anomalyRes.method}): ${anomalyRes.note ?? "None detected."
        }`
      );
    }

    if (includeForecast) {
      const channelFreshness: FreshnessLevel = station
        ? pollutant === "pm25"
          ? station.pm25Freshness.status
          : station.pm10Freshness.status
        : "unavailable";
      const forecast = computeShortTermEstimate(indexed, channelFreshness);
      if (forecast.available) {
        const estText = forecast.horizonEstimates
          .map((e) => `+${e.horizonHours}h: ~${e.estimatedValue} ${e.unit}`)
          .join(" · ");
        lines.push(
          `  - **Short-Term Statistical Estimate** (*${forecast.modelName}*, n=${forecast.sampleCount}): ${estText}`
        );
        lines.push(`  - **Estimate Limitations**: ${forecast.limitations}`);
      } else {
        lines.push(
          `  - **Short-Term Estimate**: ${forecast.reasonIfUnavailable}`
        );
      }
    }
  }

  return lines;
}

function buildStationLookupSection(grounding: GroundedTelemetryResult): string[] {
  const lines: string[] = [];
  if (grounding.notFoundStationIds.length > 0) {
    lines.push(
      `Requested station ID(s) not found in DynamoDB: \`${grounding.notFoundStationIds.join(", ")}\`.`
    );
  }
  for (const st of grounding.stations) {
    lines.push(`### ${st.name} (${st.city}) — \`${st.id}\``);
    lines.push(formatChannelSummary(st, "pm25"));
    lines.push(formatChannelSummary(st, "pm10"));
  }
  return lines;
}

function buildCityOrComparisonSection(
  grounding: GroundedTelemetryResult,
  mode: "city" | "compare" | "hotspot"
): string[] {
  const { stations, classification } = grounding;
  const lines: string[] = [];

  if (stations.length === 0) {
    return [
      "No monitoring stations matched the requested city or station filter in ClearAirStations.",
    ];
  }

  const validPm25 = stations
    .filter(
      (s) =>
        s.latestPm25 !== null &&
        (s.pm25Freshness.status === "fresh" ||
          s.pm25Freshness.status === "delayed")
    )
    .sort((a, b) => (b.latestPm25 ?? 0) - (a.latestPm25 ?? 0));

  const validPm10 = stations
    .filter(
      (s) =>
        s.latestPm10 !== null &&
        (s.pm10Freshness.status === "fresh" ||
          s.pm10Freshness.status === "delayed")
    )
    .sort((a, b) => (b.latestPm10 ?? 0) - (a.latestPm10 ?? 0));

  const staleOrMissing = stations.filter(
    (s) =>
      s.pm25Freshness.status === "stale" ||
      s.pm10Freshness.status === "stale" ||
      s.latestPm25 === null ||
      s.latestPm10 === null
  );

  const avg = (arr: number[]) =>
    arr.length > 0 ? round1(arr.reduce((a, b) => a + b, 0) / arr.length) : null;

  if (mode === "city") {
    const cityLabel = classification.requestedCity ?? "monitored network";
    const pm25Avg = avg(validPm25.map((s) => s.latestPm25 as number));
    const pm10Avg = avg(validPm10.map((s) => s.latestPm10 as number));
    lines.push(
      `Summary across **${stations.length} station(s)** in **${cityLabel}** (current averages exclude stale and unavailable channels):`
    );
    lines.push(
      `- **PM2.5 Current Mean**: ${pm25Avg !== null
        ? `**${pm25Avg} µg/m³** across ${validPm25.length} reporting station(s)`
        : "**Unavailable** (no fresh or delayed PM2.5 readings)"
      }`
    );
    lines.push(
      `- **PM10 Current Mean**: ${pm10Avg !== null
        ? `**${pm10Avg} µg/m³** across ${validPm10.length} reporting station(s)`
        : "**Unavailable** (no fresh or delayed PM10 readings)"
      }`
    );
  }

  if (mode === "hotspot" || mode === "compare") {
    lines.push(
      `Compared **${stations.length} station(s)** using identical pollutants and units (\`µg/m³\`; stale and unavailable readings excluded from current rankings):`
    );
    if (mode === "hotspot") {
      lines.push(
        `- **Coverage Scope**: Bounded query inspecting **${stations.length} recently active station(s)** from \`ClearAirStations\` (${classification.requestedCity ? `CityObservedIndex for ${classification.requestedCity}` : "CatalogPartitionIndex top subset"}) — not an exhaustive nationwide scan of every catalog station.`
      );
    }
    if (validPm25.length > 0 && classification.pollutantFocus !== "pm10") {
      lines.push("**PM2.5 Ranking (Highest Current Valid Readings):**");
      for (const st of validPm25.slice(0, 5)) {
        lines.push(
          `- **${st.name}** (${st.city}): **${st.latestPm25} ${st.unit}** — *${st.pm25Freshness.label}* (\`${st.pm25ObservedAt ?? st.lastObservedAt}\`)`
        );
      }
    }
    if (validPm10.length > 0 && classification.pollutantFocus !== "pm25") {
      lines.push("**PM10 Ranking (Highest Current Valid Readings):**");
      for (const st of validPm10.slice(0, 5)) {
        lines.push(
          `- **${st.name}** (${st.city}): **${st.latestPm10} ${st.unit}** — *${st.pm10Freshness.label}* (\`${st.pm10ObservedAt ?? st.lastObservedAt}\`)`
        );
      }
    }
    if (validPm25.length === 0 && validPm10.length === 0) {
      lines.push(
        "No fresh or delayed readings were available for current ranking; only stale or unavailable channels were observed."
      );
    }
  } else {
    for (const st of stations.slice(0, 6)) {
      lines.push(
        `- **${st.name}** (${st.city}): PM2.5 ${st.latestPm25 ?? "Unavailable"} ${st.unit} (*${st.pm25Freshness.label}*), PM10 ${st.latestPm10 ?? "Unavailable"} ${st.unit} (*${st.pm10Freshness.label}*)`
      );
    }
  }

  if (staleOrMissing.length > 0) {
    lines.push(
      `- **Data Integrity Note**: ${staleOrMissing.length} retrieved station(s) have missing (\`Unavailable\`) or \`Stale\` channels and were excluded from live severity/current rankings.`
    );
  }

  return lines;
}

function buildAlertsSection(alerts: TelemetryAlertEvidence[]): string[] {
  if (alerts.length === 0) {
    return [
      "No elevated threshold alerts (`PM2.5 > 35 µg/m³` or `PM10 > 80 µg/m³` on fresh/delayed channels) or stale-channel advisories were triggered across the retrieved stations.",
    ];
  }

  return alerts.slice(0, 8).map(
    (a) =>
      `- **[${a.severity.toUpperCase()}] ${a.stationName} (${a.city})**: ${a.note} (\`${a.observedAt}\`)`
  );
}

function buildGeneralSection(grounding: GroundedTelemetryResult): string[] {
  const base = [
    "- **PM2.5 (Fine Particulate Matter, `µg/m³`)**: Inhalable particles `<= 2.5 µm` in diameter (WHO 24-hour reference guideline: `15 µg/m³`; ClearAir operational alert threshold: `35 µg/m³`).",
    "- **PM10 (Coarse Particulate Matter, `µg/m³`)**: Inhalable particles `<= 10 µm` in diameter — **PM10 encompasses PM2.5 as a subset** (WHO 24-hour reference guideline: `45 µg/m³`; ClearAir operational alert threshold: `80 µg/m³`).",
    "- **Guidelines vs Operational Thresholds**: WHO 24-hour guidelines apply to 24-hour averaged concentrations; a single hourly reading does not prove a 24-hour guideline exceedance. ClearAir operational thresholds (`35` / `80 µg/m³`) are monitoring alert triggers, not medical safety guarantees.",
    "- **Freshness Integrity**: Readings are classified from actual sensor observation timestamps (`Live` <= 60m, `Delayed` <= 240m and never labeled live, `Stale` > 240m and excluded from current severity, or `Unavailable` when missing).",
  ];

  if (grounding.stations.length > 0) {
    base.push("", ...buildStationLookupSection(grounding));
  }
  return base;
}

export function generateAnalyticsAssistantResponse(input: {
  prompt: string;
  grounding: GroundedTelemetryResult;
}): {
  content: string;
  providerLabel: string;
} {
  const { prompt, grounding } = input;
  const { classification, stations, alerts, histories } = grounding;
  const wantsForecast =
    /\b(forecast|forecasts|forecasting|predict|estimate|next\s+\d+\s*h)\b/i.test(
      prompt
    );

  const header =
    "**AWS Analytics Engine** *(Deterministic DynamoDB telemetry & statistical analysis — no generative AI model invoked)*";

  let bodyLines: string[];

  if (
    !grounding.hasVerifiedTelemetry &&
    classification.intent !== "general_air_quality_question"
  ) {
    if (grounding.notFoundStationIds.length > 0) {
      bodyLines = [
        `Requested monitoring station ID(s) \`${grounding.notFoundStationIds.join(", ")}\` were not found in \`ClearAirStations\`. No readings were fabricated.`,
      ];
    } else {
      bodyLines = [
        "No matching monitoring stations or measurement records were found in DynamoDB (`ClearAirStations` / `ClearAirMeasurements`) for this query.",
        "Try selecting a monitored city or active Indian station, or ask a general air-quality question.",
      ];
    }
  } else {
    switch (classification.intent) {
      case "historical_trend": {
        if (histories.length === 0) {
          bodyLines = [
            "No historical measurement series were retrieved from `ClearAirMeasurements` for the selected station(s).",
          ];
        } else {
          bodyLines = [];
          for (const trend of histories) {
            const matchedStation = stations.find(
              (s) => s.id === trend.stationId
            );
            bodyLines.push(
              ...buildTrendIntelligenceLines(
                trend,
                matchedStation,
                wantsForecast
              )
            );
          }
        }
        break;
      }
      case "alert_summary":
        bodyLines = buildAlertsSection(alerts);
        break;
      case "pollution_comparison":
        bodyLines = buildCityOrComparisonSection(grounding, "compare");
        break;
      case "hotspot_analysis":
        bodyLines = buildCityOrComparisonSection(grounding, "hotspot");
        break;
      case "city_summary":
        bodyLines = buildCityOrComparisonSection(grounding, "city");
        break;
      case "station_lookup":
        bodyLines = buildStationLookupSection(grounding);
        break;
      case "general_air_quality_question":
      default:
        bodyLines = buildGeneralSection(grounding);
        break;
    }
  }

  if (classification.isAmbiguous) {
    bodyLines.push(
      "",
      "*Tip: Specify a city (e.g. Delhi) or monitoring station ID (e.g. openaq-2860223) for targeted historical or comparison metrics.*"
    );
  }

  return {
    content: [header, "", ...bodyLines].join("\n"),
    providerLabel: AWS_ANALYTICS_PROVIDER_LABEL,
  };
}

