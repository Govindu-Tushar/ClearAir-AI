"use client";

import { useQuery } from "@tanstack/react-query";
import { getActiveDataMode } from "@/lib/api-client";
import { aiService } from "@/services/ai.service";
import { alertService } from "@/services/alert.service";
import {
  analyticsService,
  deriveHistoricalAnalyticsFromHistory,
} from "@/services/analytics.service";
import { measurementService } from "@/services/measurement.service";
import { stationService } from "@/services/station.service";
import { useClearAirStore } from "@/store/use-clearair-store";
import type { PollutantCode } from "@/types/measurement";
import type { ActivityType } from "@/types/station";

export const clearAirQueryKeys = {
  cities: (mode: string) => ["clearair", mode, "cities"] as const,
  stations: (mode: string, city?: string, thresholdsKey?: string) =>
    [
      "clearair",
      mode,
      "stations",
      city ?? "All Cities",
      thresholdsKey ?? "default",
    ] as const,
  stationDetail: (mode: string, stationId: string, thresholdsKey?: string) =>
    [
      "clearair",
      mode,
      "station-detail",
      stationId,
      thresholdsKey ?? "default",
    ] as const,
  aggregateSeries: (mode: string, city: string, rangeHours: 6 | 24 | 168) =>
    ["clearair", mode, "aggregate", city, rangeHours] as const,
  insights: (mode: string, city: string, thresholdsKey?: string) =>
    [
      "clearair",
      mode,
      "insights",
      city,
      thresholdsKey ?? "default",
    ] as const,
  comparison: (
    mode: string,
    stationIds: string[],
    pollutant: PollutantCode,
    thresholdsKey?: string
  ) =>
    [
      "clearair",
      mode,
      "compare",
      [...stationIds].sort().join(","),
      pollutant,
      thresholdsKey ?? "default",
    ] as const,
  historicalAnalytics: (
    mode: string,
    stationId: string,
    pollutant: PollutantCode,
    viewMode: "hourly_48" | "hourly_168" | "daily"
  ) =>
    ["clearair", mode, "analytics", stationId, pollutant, viewMode] as const,
  stationHistory: (
    mode: string,
    stationId: string,
    pollutant?: PollutantCode
  ) =>
    pollutant
      ? (["clearair", mode, "history", stationId, pollutant] as const)
      : (["clearair", mode, "history", stationId] as const),
  activityRecommendation: (
    mode: string,
    params: {
      activity: ActivityType;
      stationId: string;
      pollutant: PollutantCode;
      dateKey: string;
      thresholdsKey?: string;
    }
  ) =>
    [
      "clearair",
      mode,
      "planner",
      params.activity,
      params.stationId,
      params.pollutant,
      params.dateKey,
      params.thresholdsKey ?? "default",
    ] as const,
  alerts: (mode: string) => ["clearair", mode, "alerts"] as const,
  aiInitialMessages: (mode: string) =>
    ["clearair", mode, "ai", "initial"] as const,
};

function useDataModeKey(): string {
  const storeMode = useClearAirStore((s) => s.dataMode);
  return storeMode ?? getActiveDataMode();
}

export function useCitiesQuery() {
  const mode = useDataModeKey();
  return useQuery({
    queryKey: clearAirQueryKeys.cities(mode),
    queryFn: ({ signal }) => stationService.getCities({ signal }),
    staleTime: 5 * 60 * 1000,
  });
}

export function useStationsQuery(city?: string) {
  const mode = useDataModeKey();
  const thresholds = useClearAirStore(
    (s) => s.settings.freshnessThresholds
  );
  const thresholdsKey = `${thresholds.freshMaxMinutes}-${thresholds.delayedMaxMinutes}-${thresholds.staleMaxMinutes}`;

  return useQuery({
    queryKey: clearAirQueryKeys.stations(mode, city, thresholdsKey),
    queryFn: ({ signal }) =>
      stationService.getStations({ city, thresholds, signal }),
    staleTime: 5 * 60 * 1000,
  });
}

export function useStationDetailQuery(stationId?: string) {
  const mode = useDataModeKey();
  const thresholds = useClearAirStore(
    (s) => s.settings.freshnessThresholds
  );
  const thresholdsKey = `${thresholds.freshMaxMinutes}-${thresholds.delayedMaxMinutes}-${thresholds.staleMaxMinutes}`;

  return useQuery({
    queryKey: clearAirQueryKeys.stationDetail(
      mode,
      stationId ?? "",
      thresholdsKey
    ),
    queryFn: async ({ signal }) =>
      (await stationService.getStationById(stationId!, {
        thresholds,
        signal,
      })) ?? null,
    enabled: Boolean(stationId),
    staleTime: 2 * 60 * 1000,
  });
}

export function useAggregateTimeSeriesQuery(
  city: string,
  rangeHours: 6 | 24 | 168
) {
  const mode = useDataModeKey();
  return useQuery({
    queryKey: clearAirQueryKeys.aggregateSeries(mode, city, rangeHours),
    queryFn: ({ signal }) =>
      measurementService.getAggregateTimeSeries(city, rangeHours, { signal }),
    staleTime: 60 * 1000,
  });
}

export function useEnvironmentalInsightsQuery(city: string) {
  const mode = useDataModeKey();
  const thresholds = useClearAirStore(
    (s) => s.settings.freshnessThresholds
  );
  const thresholdsKey = `${thresholds.freshMaxMinutes}-${thresholds.delayedMaxMinutes}-${thresholds.staleMaxMinutes}`;

  return useQuery({
    queryKey: clearAirQueryKeys.insights(mode, city, thresholdsKey),
    queryFn: ({ signal }) =>
      analyticsService.getEnvironmentalInsights(city, { thresholds, signal }),
    staleTime: 60 * 1000,
  });
}

export function useStationComparisonQuery(
  stationIds: string[],
  pollutant: PollutantCode
) {
  const mode = useDataModeKey();
  const thresholds = useClearAirStore(
    (s) => s.settings.freshnessThresholds
  );
  const thresholdsKey = `${thresholds.freshMaxMinutes}-${thresholds.delayedMaxMinutes}-${thresholds.staleMaxMinutes}`;

  return useQuery({
    queryKey: clearAirQueryKeys.comparison(
      mode,
      stationIds,
      pollutant,
      thresholdsKey
    ),
    queryFn: ({ signal }) =>
      analyticsService.compareStations(stationIds, pollutant, {
        thresholds,
        signal,
      }),
    enabled: stationIds.length >= 2,
    staleTime: 60 * 1000,
  });
}

export function useHistoricalAnalyticsQuery(
  stationId: string,
  pollutant: PollutantCode,
  viewMode: "hourly_48" | "hourly_168" | "daily"
) {
  const mode = useDataModeKey();
  return useQuery({
    queryKey: clearAirQueryKeys.stationHistory(mode, stationId, pollutant),
    queryFn: ({ signal }) =>
      measurementService.getStationHistory(stationId, {
        signal,
        pollutants: [pollutant],
      }),
    select: (history) =>
      deriveHistoricalAnalyticsFromHistory(history, pollutant, viewMode),
    enabled: Boolean(stationId),
    staleTime: 5 * 60 * 1000,
  });
}

export function useStationHistoryQuery(stationId: string) {
  const mode = useDataModeKey();
  return useQuery({
    queryKey: clearAirQueryKeys.stationHistory(mode, stationId),
    queryFn: ({ signal }) =>
      measurementService.getStationHistory(stationId, { signal }),
    enabled: Boolean(stationId),
    staleTime: 5 * 60 * 1000,
  });
}

export function useActivityRecommendationQuery(params: {
  activity: ActivityType;
  stationId: string;
  pollutant: PollutantCode;
  dateKey: string;
}) {
  const mode = useDataModeKey();
  const thresholds = useClearAirStore(
    (s) => s.settings.freshnessThresholds
  );
  const thresholdsKey = `${thresholds.freshMaxMinutes}-${thresholds.delayedMaxMinutes}-${thresholds.staleMaxMinutes}`;

  return useQuery({
    queryKey: clearAirQueryKeys.activityRecommendation(mode, {
      ...params,
      thresholdsKey,
    }),
    queryFn: ({ signal }) =>
      analyticsService.getActivityRecommendation({
        ...params,
        thresholds,
        signal,
      }),
    enabled: Boolean(params.stationId && params.dateKey),
    staleTime: 5 * 60 * 1000,
  });
}

export function useAlertsQuery() {
  const mode = useDataModeKey();
  return useQuery({
    queryKey: clearAirQueryKeys.alerts(mode),
    queryFn: ({ signal }) => alertService.getAlerts({ signal }),
    staleTime: 30 * 1000,
  });
}

export function useInitialAIMessagesQuery() {
  const mode = useDataModeKey();
  return useQuery({
    queryKey: clearAirQueryKeys.aiInitialMessages(mode),
    queryFn: ({ signal }) => aiService.getInitialMessages({ signal }),
    staleTime: Infinity,
  });
}
