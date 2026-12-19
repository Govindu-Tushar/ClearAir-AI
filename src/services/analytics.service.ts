import {
  POLLUTANTS,
  computeSeriesStats,
  getAirQualityBand,
  getBandMeta,
  getStationPollutantValue,
} from "@/lib/air-quality";
import { ApiClient, getActiveDataMode } from "@/lib/api-client";
import { formatRelativeMinutes } from "@/lib/date-utils";
import {
  createMeasurementService,
  measurementService,
  type MeasurementService,
} from "@/services/measurement.service";
import {
  createStationService,
  stationService,
  type StationService,
} from "@/services/station.service";
import type { DataSourceMode } from "@/types/air-quality";
import type {
  FreshnessThresholds,
  PollutantCode,
  SeriesStats,
  StationHistory,
} from "@/types/measurement";
import type {
  ActivityHourlyPoint,
  ActivityRecommendation,
  ActivityStationComparisonItem,
  ActivityType,
  DiurnalAveragePoint,
  EnvironmentalInsight,
  StationComparison,
} from "@/types/station";

export interface HistoricalTrendSummary {
  prevAvg: number | null;
  lastAvg: number | null;
  deltaPercent: number | null;
  peakHourLabel: string;
  peakAvg: number | null;
}

export interface HistoricalAnalyticsResult {
  stationId: string;
  pollutant: PollutantCode;
  hourlyChartData: Array<{
    label: string;
    value: number | null;
    isMissing: boolean;
    hourOfDay: number;
  }>;
  dailyChartData: Array<{
    label: string;
    avg: number | null;
    min: number | null;
    max: number | null;
    completenessPercent: number;
    missingHoursCount: number;
  }>;
  stats: SeriesStats;
  trend: HistoricalTrendSummary;
  missingSlots: Array<{ label: string; hourOfDay: number }>;
}

/**
 * Derives chart series, summary statistics, and diurnal trend metrics from
 * cached station history without issuing additional network requests.
 */
export function deriveHistoricalAnalyticsFromHistory(
  history: StationHistory,
  pollutant: PollutantCode,
  viewMode: "hourly_48" | "hourly_168" | "daily"
): HistoricalAnalyticsResult {
  const allHourly = history.hourly;
  const slice = viewMode === "hourly_48" ? allHourly.slice(-48) : allHourly;

  const hourlyChartData = slice.map((obs) => ({
    label: obs.label,
    value: pollutant === "pm25" ? obs.pm25 : obs.pm10,
    isMissing: pollutant === "pm25" ? obs.isMissingPm25 : obs.isMissingPm10,
    hourOfDay: obs.hourOfDay,
  }));

  const dailyChartData = history.daily.map((d) => ({
    label: d.label,
    avg: pollutant === "pm25" ? d.pm25Avg : d.pm10Avg,
    min: pollutant === "pm25" ? d.pm25Min : d.pm10Min,
    max: pollutant === "pm25" ? d.pm25Max : d.pm10Max,
    completenessPercent: d.completenessPercent,
    missingHoursCount: d.missingHoursCount,
  }));

  const stats =
    viewMode === "daily"
      ? computeSeriesStats(
          allHourly.map((h) => (pollutant === "pm25" ? h.pm25 : h.pm10))
        )
      : computeSeriesStats(hourlyChartData.map((d) => d.value));

  const prev24 = allHourly.slice(-48, -24);
  const last24 = allHourly.slice(-24);
  const prevStats = computeSeriesStats(
    prev24.map((h) => (pollutant === "pm25" ? h.pm25 : h.pm10))
  );
  const lastStats = computeSeriesStats(
    last24.map((h) => (pollutant === "pm25" ? h.pm25 : h.pm10))
  );

  const deltaPercent =
    prevStats.avg && lastStats.avg
      ? Number(
          (((lastStats.avg - prevStats.avg) / prevStats.avg) * 100).toFixed(1)
        )
      : null;

  const byHour: Record<number, number[]> = {};
  for (const h of allHourly) {
    const v = pollutant === "pm25" ? h.pm25 : h.pm10;
    if (v !== null) {
      if (!byHour[h.hourOfDay]) byHour[h.hourOfDay] = [];
      byHour[h.hourOfDay].push(v);
    }
  }

  let peakHour = 0;
  let peakAvg = -1;
  for (const [hrStr, vals] of Object.entries(byHour)) {
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    if (avg > peakAvg) {
      peakAvg = avg;
      peakHour = Number(hrStr);
    }
  }

  return {
    stationId: history.stationId,
    pollutant,
    hourlyChartData,
    dailyChartData,
    stats,
    trend: {
      prevAvg: prevStats.avg,
      lastAvg: lastStats.avg,
      deltaPercent,
      peakHourLabel: `${String(peakHour).padStart(2, "0")}:00`,
      peakAvg: peakAvg > 0 ? Number(peakAvg.toFixed(1)) : null,
    },
    missingSlots: hourlyChartData
      .filter((d) => d.isMissing)
      .map((d) => ({ label: d.label, hourOfDay: d.hourOfDay })),
  };
}

export interface AnalyticsService {
  readonly mode: DataSourceMode;
  getEnvironmentalInsights(
    city: string,
    options?: {
      thresholds?: Partial<FreshnessThresholds>;
      signal?: AbortSignal;
    }
  ): Promise<EnvironmentalInsight[]>;
  compareStations(
    stationIds: string[],
    pollutant: PollutantCode,
    options?: {
      thresholds?: Partial<FreshnessThresholds>;
      signal?: AbortSignal;
    }
  ): Promise<StationComparison>;
  getHistoricalAnalytics(
    stationId: string,
    pollutant: PollutantCode,
    viewMode: "hourly_48" | "hourly_168" | "daily",
    options?: { signal?: AbortSignal }
  ): Promise<HistoricalAnalyticsResult>;
  getActivityRecommendation(params: {
    activity: ActivityType;
    stationId: string;
    pollutant: PollutantCode;
    dateKey: string;
    thresholds?: Partial<FreshnessThresholds>;
    signal?: AbortSignal;
  }): Promise<ActivityRecommendation | null>;
}

class UnifiedAnalyticsService implements AnalyticsService {
  private readonly stationSvc: StationService;
  private readonly measurementSvc: MeasurementService;

  constructor(stationSvc: StationService, measurementSvc: MeasurementService) {
    this.stationSvc = stationSvc;
    this.measurementSvc = measurementSvc;
  }

  get mode(): DataSourceMode {
    return this.stationSvc.mode;
  }

  async getEnvironmentalInsights(
    city: string,
    options?: {
      thresholds?: Partial<FreshnessThresholds>;
      signal?: AbortSignal;
    }
  ): Promise<EnvironmentalInsight[]> {
    const stations = await this.stationSvc.getStations({
      city,
      thresholds: options?.thresholds,
      signal: options?.signal,
    });
    const insights: EnvironmentalInsight[] = [];

    const withCurrentPm25 = stations.filter(
      (s) =>
        s.latestPm25 !== null &&
        (s.pm25Freshness.status === "fresh" ||
          s.pm25Freshness.status === "delayed")
    );
    if (withCurrentPm25.length > 0) {
      const highest = [...withCurrentPm25].sort(
        (a, b) => (b.latestPm25 ?? 0) - (a.latestPm25 ?? 0)
      )[0];
      const lowest = [...withCurrentPm25].sort(
        (a, b) => (a.latestPm25 ?? 0) - (b.latestPm25 ?? 0)
      )[0];

      insights.push({
        id: "insight-peak-pm25",
        type: "observation",
        severity: (highest.latestPm25 ?? 0) > 35 ? "warning" : "info",
        title: `Highest Recent PM2.5: ${highest.name}`,
        description: `Recorded ${highest.latestPm25} µg/m³ (${formatRelativeMinutes(
          highest.pm25Freshness.ageMinutes
        )}). ${
          (highest.latestPm25 ?? 0) > 15
            ? "Exceeds the WHO 24-hour guideline of 15 µg/m³."
            : "Within the WHO 24-hour guideline."
        }`,
        stationId: highest.id,
      });

      if (
        highest.id !== lowest.id &&
        lowest.latestPm25 !== null &&
        highest.latestPm25 !== null
      ) {
        const diff = Number((highest.latestPm25 - lowest.latestPm25).toFixed(1));
        insights.push({
          id: "insight-spread",
          type: "comparison",
          severity: "highlight",
          title: `Intra-Network PM2.5 Spread: ${diff} µg/m³`,
          description: `${highest.name} (${highest.latestPm25} µg/m³) is ${diff} µg/m³ higher than ${lowest.name} (${lowest.latestPm25} µg/m³), illustrating localized particulate variation.`,
          stationId: lowest.id,
        });
      }
    }

    const enrichedSample = stations.slice(0, 12);
    const missingChannels = enrichedSample.filter(
      (s) => s.latestPm25 === null || s.latestPm10 === null
    );
    if (missingChannels.length > 0) {
      const names = missingChannels
        .slice(0, 4)
        .map((s) => s.name)
        .join(", ");
      const suffix =
        missingChannels.length > 4
          ? ` and ${missingChannels.length - 4} more`
          : "";
      insights.push({
        id: "insight-missing-readings",
        type: "missing_data",
        severity: "warning",
        title: `${missingChannels.length} Active-Sample Station${
          missingChannels.length > 1 ? "s" : ""
        } Missing PM2.5 or PM10`,
        description: `Incomplete channels at ${names}${suffix}. Missing readings are preserved as null rather than interpolated.`,
        stationId: missingChannels[0].id,
      });
    }

    const staleChannels = enrichedSample.filter(
      (s) =>
        s.pm10Freshness.status === "stale" ||
        s.pm25Freshness.status === "stale"
    );
    if (staleChannels.length > 0) {
      const first = staleChannels[0];
      insights.push({
        id: "insight-stale-channels",
        type: "missing_data",
        severity: "warning",
        title: "Stale Channel Observations Flagged",
        description: `${staleChannels.length} sampled station${
          staleChannels.length > 1 ? "s have" : " has"
        } outdated sensor timestamps (e.g. ${first.name}), evaluated per pollutant so old readings are never labeled live.`,
        stationId: first.id,
      });
    }

    return insights;
  }

  async compareStations(
    stationIds: string[],
    pollutant: PollutantCode,
    options?: {
      thresholds?: Partial<FreshnessThresholds>;
      signal?: AbortSignal;
    }
  ): Promise<StationComparison> {
    const selected = (
      await Promise.all(
        stationIds.map((id) =>
          this.stationSvc.getStationById(id, {
            thresholds: options?.thresholds,
            signal: options?.signal,
          })
        )
      )
    ).filter((s): s is NonNullable<typeof s> => Boolean(s));

    const pollutantDef = POLLUTANTS[pollutant];

    const entries = selected.map((station) => {
      const value = getStationPollutantValue(station, pollutant);
      return {
        station,
        value,
        unit: pollutantDef.unit,
        isMissing: value === null,
      };
    });

    const histories = await Promise.all(
      selected.map(async (station) => ({
        station,
        hourly: (
          await this.measurementSvc.getStationHistory(station.id, {
            signal: options?.signal,
            pollutants: [pollutant],
          })
        ).hourly.slice(-24),
      }))
    );

    const length = histories[0]?.hourly.length ?? 0;
    const overlaySeries: Array<Record<string, string | number | null>> = [];

    for (let i = 0; i < length; i++) {
      const refSlot = histories[0].hourly[i];
      const row: Record<string, string | number | null> = {
        time: refSlot.label.split(", ").slice(-1)[0] ?? refSlot.label,
      };
      for (const h of histories) {
        const slot = h.hourly[i];
        row[h.station.id] = slot
          ? pollutant === "pm25"
            ? slot.pm25
            : slot.pm10
          : null;
      }
      overlaySeries.push(row);
    }

    return {
      pollutant: pollutantDef,
      unit: pollutantDef.unit,
      entries,
      missingCount: entries.filter((e) => e.isMissing).length,
      parityVerified: true,
      overlaySeries,
    };
  }

  async getHistoricalAnalytics(
    stationId: string,
    pollutant: PollutantCode,
    viewMode: "hourly_48" | "hourly_168" | "daily",
    options?: { signal?: AbortSignal }
  ): Promise<HistoricalAnalyticsResult> {
    const history = await this.measurementSvc.getStationHistory(stationId, {
      signal: options?.signal,
      pollutants: [pollutant],
    });
    return deriveHistoricalAnalyticsFromHistory(history, pollutant, viewMode);
  }

  async getActivityRecommendation({
    activity,
    stationId,
    pollutant,
    dateKey,
    thresholds,
    signal,
  }: {
    activity: ActivityType;
    stationId: string;
    pollutant: PollutantCode;
    dateKey: string;
    thresholds?: Partial<FreshnessThresholds>;
    signal?: AbortSignal;
  }): Promise<ActivityRecommendation | null> {
    const allStations = await this.stationSvc.getStations({ thresholds, signal });
    const station =
      (await this.stationSvc.getStationById(stationId, {
        thresholds,
        signal,
      })) ?? allStations[0];
    if (!station) return null;

    const history = await this.measurementSvc.getStationHistory(station.id, {
      signal,
      pollutants: [pollutant],
    });
    const availableDates = history.daily;
    const targetDate =
      availableDates.find((d) => d.dateKey === dateKey)?.dateKey ??
      availableDates[availableDates.length - 1]?.dateKey ??
      dateKey;

    const hourlyPoints: ActivityHourlyPoint[] = history.hourly
      .filter((h) => h.dateKey === targetDate)
      .map((h) => {
        const value = pollutant === "pm25" ? h.pm25 : h.pm10;
        const band = getAirQualityBand(pollutant, value);
        return {
          hourLabel: `${String(h.hourOfDay).padStart(2, "0")}:00`,
          hourOfDay: h.hourOfDay,
          value,
          color: getBandMeta(band).markerHex,
        };
      });

    const buckets: Record<number, number[]> = {};
    for (const obs of history.hourly) {
      const val = pollutant === "pm25" ? obs.pm25 : obs.pm10;
      if (val !== null) {
        if (!buckets[obs.hourOfDay]) buckets[obs.hourOfDay] = [];
        buckets[obs.hourOfDay].push(val);
      }
    }

    const diurnalPattern: DiurnalAveragePoint[] = Array.from(
      { length: 24 },
      (_, hour) => {
        const vals = buckets[hour] ?? [];
        const avg =
          vals.length > 0
            ? Number(
                (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)
              )
            : null;
        return {
          hourLabel: `${String(hour).padStart(2, "0")}:00`,
          avg,
        };
      }
    );

    const channelFreshness =
      pollutant === "pm25" ? station.pm25Freshness : station.pm10Freshness;
    const isChannelStaleOrMissing =
      channelFreshness.status === "stale" ||
      channelFreshness.status === "unavailable";

    const dateStats = computeSeriesStats(hourlyPoints.map((h) => h.value));

    const cleanestHours =
      isChannelStaleOrMissing || dateStats.validCount === 0
        ? []
        : hourlyPoints
            .filter(
              (h): h is ActivityHourlyPoint & { value: number } =>
                h.value !== null
            )
            .sort((a, b) => a.value - b.value)
            .slice(0, 3);

    // Compare monitoring stations (prefer same city; include network peers when needed)
    const cityPeers = allStations.filter((s) => s.city === station.city);
    const candidatePool =
      cityPeers.length >= 2
        ? cityPeers
        : allStations.slice(0, 12);

    const withSelected = candidatePool.some((s) => s.id === station.id)
      ? candidatePool
      : [station, ...candidatePool.slice(0, 11)];

    let excludedStaleStationsCount = 0;
    const mappedAlternatives: ActivityStationComparisonItem[] = withSelected.map(
      (peer) => {
        const peerFresh =
          pollutant === "pm25" ? peer.pm25Freshness : peer.pm10Freshness;
        const peerVal = getStationPollutantValue(peer, pollutant);
        const excluded =
          peerFresh.status === "stale" ||
          peerFresh.status === "unavailable" ||
          peerVal === null;
        if (excluded) {
          excludedStaleStationsCount += 1;
        }
        const reasoning = excluded
          ? `Excluded from current activity ranking (${peerFresh.label.toLowerCase()} ${POLLUTANTS[pollutant].shortLabel} channel).`
          : `${peerFresh.label} ${POLLUTANTS[pollutant].shortLabel} (${formatRelativeMinutes(peerFresh.ageMinutes)})${peerFresh.status === "delayed" ? " — delayed telemetry lag noted" : ""}.`;

        return {
          stationId: peer.id,
          stationName: peer.name,
          city: peer.city,
          value: peerVal,
          unit: peer.unit,
          freshnessStatus: peerFresh.status,
          freshnessLabel: peerFresh.label,
          excludedFromRecommendation: excluded,
          reasoning,
          isSelected: peer.id === station.id,
        };
      }
    );

    const eligibleStations = mappedAlternatives
      .filter((a) => !a.excludedFromRecommendation && a.value !== null)
      .sort((a, b) => {
        if (a.freshnessStatus !== b.freshnessStatus) {
          return a.freshnessStatus === "fresh" ? -1 : 1;
        }
        return (a.value ?? Number.MAX_SAFE_INTEGER) - (b.value ?? Number.MAX_SAFE_INTEGER);
      });

    const excludedList = mappedAlternatives
      .filter((a) => a.excludedFromRecommendation)
      .slice(0, 2);

    const stationAlternatives = [...eligibleStations.slice(0, 4), ...excludedList];

    const lowestStation = eligibleStations[0];
    const pollutantLabel = POLLUTANTS[pollutant].shortLabel;

    const comparisonReasoning = isChannelStaleOrMissing
      ? `${station.name} has a ${channelFreshness.label.toLowerCase()} ${pollutantLabel} channel and is excluded from current activity recommendations.${
          lowestStation
            ? ` Compare fresher stations such as ${lowestStation.stationName} (${lowestStation.city}: ${lowestStation.value} µg/m³, ${lowestStation.freshnessLabel}).`
            : " No fresh or delayed comparison stations are available for this pollutant."
        }`
      : `${
          lowestStation
            ? `Among ${eligibleStations.length} current/delayed station(s) (${excludedStaleStationsCount} stale/unavailable excluded), ${lowestStation.stationName} (${lowestStation.city}) shows the lowest observed ${pollutantLabel} (${lowestStation.value} µg/m³, ${lowestStation.freshnessLabel}).`
            : `No comparable current ${pollutantLabel} stations were available.`
        }${
          cleanestHours.length > 0
            ? ` On ${targetDate}, relatively lower ${pollutantLabel} levels occurred around ${cleanestHours
                .map((h) => `${h.hourLabel} (${h.value} µg/m³)`)
                .join(", ")}.`
            : ""
        }`;

    const uncertaintyReasons: string[] = [];
    if (dateStats.validCount < 6) {
      uncertaintyReasons.push(
        `Only ${dateStats.validCount} valid hourly reading(s) observed on ${targetDate} (insufficient daily coverage).`
      );
    }
    if (dateStats.missingCount > 0) {
      uncertaintyReasons.push(
        `${dateStats.missingCount} hourly slot(s) are missing/unavailable on ${targetDate}.`
      );
    }
    if (channelFreshness.status === "delayed") {
      uncertaintyReasons.push(
        `Selected channel is delayed (${formatRelativeMinutes(channelFreshness.ageMinutes)}) and not real-time live.`
      );
    }
    uncertaintyReasons.push(
      "Observed concentrations reflect past measurements only and relatively lower periods never guarantee that outdoor activity is safe."
    );
    const uncertaintyNotice = uncertaintyReasons.join(" ");

    const limitationsNote = isChannelStaleOrMissing
      ? `The ${pollutantLabel} channel for ${station.name} is ${channelFreshness.label.toLowerCase()} (${channelFreshness.description}). ClearAir AI excludes stale/unavailable channels and never guarantees outdoor activity safety.`
      : `ClearAir AI compares observed and historical diurnal patterns only (no atmospheric forecasting model). ${uncertaintyNotice}`;

    return {
      activity,
      station,
      pollutant: POLLUTANTS[pollutant],
      dateKey: targetDate,
      availableDates,
      hourlyPoints,
      diurnalPattern,
      cleanestHours,
      dateStats,
      isForecast: false,
      limitationsNote,
      stationAlternatives,
      excludedStaleStationsCount,
      comparisonReasoning,
      uncertaintyNotice,
    };
  }
}

export function createAnalyticsService(
  mode: DataSourceMode = getActiveDataMode(),
  client?: ApiClient
): AnalyticsService {
  return new UnifiedAnalyticsService(
    createStationService(mode, client),
    createMeasurementService(mode, client)
  );
}

export const analyticsService: AnalyticsService = new UnifiedAnalyticsService(
  stationService,
  measurementService
);
