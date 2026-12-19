"use client";

import { useMemo } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  Bot,
  CalendarClock,
  GitCompareArrows,
  Lightbulb,
  Map,
  RadioTower,
  Wind,
  AlertCircle,
  Sparkles,
} from "lucide-react";
import { DemoDataBanner } from "@/components/shared/DemoDataBanner";
import { ErrorState } from "@/components/shared/ErrorState";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { MetricCard } from "@/components/shared/MetricCard";
import { TrendChart } from "@/components/dashboard/TrendChart";
import { StationTable } from "@/components/dashboard/StationTable";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  useAggregateTimeSeriesQuery,
  useAlertsQuery,
  useEnvironmentalInsightsQuery,
  useStationsQuery,
} from "@/hooks/use-clearair-queries";
import {
  mergeAlertAcknowledgements,
  useClearAirStore,
} from "@/store/use-clearair-store";
import { computeSeriesStats } from "@/lib/air-quality";
import { formatTimestamp } from "@/lib/date-utils";
import { cn } from "@/lib/utils";

export default function OverviewPage() {
  const dataMode = useClearAirStore((s) => s.dataMode);
  const timeFormat = useClearAirStore((s) => s.settings.timeFormat);
  const selectedCity = useClearAirStore((s) => s.selectedCity);
  const acknowledgedAlertIds = useClearAirStore((s) => s.acknowledgedAlertIds);

  const stationsQuery = useStationsQuery(selectedCity);
  const insightsQuery = useEnvironmentalInsightsQuery(selectedCity);
  const aggregate24hQuery = useAggregateTimeSeriesQuery(selectedCity, 24);
  const alertsQuery = useAlertsQuery();

  const stations = useMemo(
    () => stationsQuery.data ?? [],
    [stationsQuery.data]
  );
  const insights = insightsQuery.data ?? [];
  const aggregate24h = aggregate24hQuery.data ?? [];

  const freshStations = stations.filter((s) => s.freshness.status === "fresh");
  const delayedStations = stations.filter(
    (s) => s.freshness.status === "delayed"
  );
  const staleStations = stations.filter((s) => s.freshness.status === "stale");
  const unavailableStations = stations.filter(
    (s) => s.freshness.status === "unavailable"
  );
  const stationsWithIngestedTelemetry = stations.filter(
    (s) =>
      s.latestPm25 !== null ||
      s.latestPm10 !== null ||
      Boolean(s.latestMeasurements?.some((m) => m.value !== null && !m.isMissing))
  );
  const stationsWithCurrentTelemetry = stations.filter(
    (s) =>
      (s.latestPm25 !== null &&
        (s.pm25Freshness.status === "fresh" ||
          s.pm25Freshness.status === "delayed")) ||
      (s.latestPm10 !== null &&
        (s.pm10Freshness.status === "fresh" ||
          s.pm10Freshness.status === "delayed"))
  );

  const recentPm25Stations = useMemo(
    () =>
      stations.filter(
        (s) =>
          s.latestPm25 !== null &&
          (s.pm25Freshness.status === "fresh" ||
            s.pm25Freshness.status === "delayed")
      ),
    [stations]
  );
  const recentPm10Stations = useMemo(
    () =>
      stations.filter(
        (s) =>
          s.latestPm10 !== null &&
          (s.pm10Freshness.status === "fresh" ||
            s.pm10Freshness.status === "delayed")
      ),
    [stations]
  );
  const pm25Stats = computeSeriesStats(
    recentPm25Stations.map((s) => s.latestPm25)
  );
  const pm10Stats = computeSeriesStats(
    recentPm10Stations.map((s) => s.latestPm10)
  );
  const latestPm25Timestamp = recentPm25Stations
    .map((s) => s.pm25ObservedAt ?? s.lastObservedAt)
    .filter(Boolean)
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const latestPm10Timestamp = recentPm10Stations
    .map((s) => s.pm10ObservedAt ?? s.lastObservedAt)
    .filter(Boolean)
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];

  const avgPm25Delta = useMemo(() => {
    const deltas = recentPm25Stations
      .map((s) => s.pm25DeltaPercent)
      .filter((d): d is number => d !== null);
    if (deltas.length === 0) return null;
    return deltas.reduce((a, b) => a + b, 0) / deltas.length;
  }, [recentPm25Stations]);

  const avgPm10Delta = useMemo(() => {
    const deltas = recentPm10Stations
      .map((s) => s.pm10DeltaPercent)
      .filter((d): d is number => d !== null);
    if (deltas.length === 0) return null;
    return deltas.reduce((a, b) => a + b, 0) / deltas.length;
  }, [recentPm10Stations]);

  const activeAlerts = mergeAlertAcknowledgements(
    alertsQuery.data ?? [],
    acknowledgedAlertIds
  ).filter((a) => !a.acknowledged);
  const criticalAlerts = activeAlerts.filter(
    (a) => a.severity === "critical"
  ).length;

  const pm25Spark = aggregate24h
    .slice(-10)
    .map((p) => p.pm25 ?? 0)
    .filter((v) => v > 0);
  const pm10Spark = aggregate24h
    .slice(-10)
    .map((p) => p.pm10 ?? 0)
    .filter((v) => v > 0);

  const quickActions = [
    {
      href: "/compare",
      title: "Compare Stations",
      description: "Side-by-side PM2.5 & PM10 parity checks",
      icon: GitCompareArrows,
      accent: "text-cyan-300 bg-cyan-500/15",
    },
    {
      href: "/map",
      title: "Open Air-Quality Map",
      description: "Spatial markers, freshness & station pins",
      icon: Map,
      accent: "text-teal-300 bg-teal-500/15",
    },
    {
      href: "/assistant",
      title: "Ask ClearAir AI",
      description: "Simulated Q&A on readings & trends",
      icon: Bot,
      accent: "text-cyan-300 bg-cyan-500/15",
    },
    {
      href: "/planner",
      title: "Open Activity Planner",
      description: "Review hourly patterns before outdoor plans",
      icon: CalendarClock,
      accent: "text-teal-300 bg-teal-500/15",
    },
  ];

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22 }}
      className="space-y-6"
    >
      <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--ca-text)]">
            Environmental Overview
          </h1>
          <p className="text-sm text-[var(--ca-text-muted)]">
            Understand Your Air. Make Smarter Decisions. ·{" "}
            <span className="text-cyan-300">
              {selectedCity === "All Cities"
                ? dataMode === "api"
                  ? "OpenAQ India Network"
                  : "National Demo Network"
                : `${selectedCity} Corridor`}
            </span>
          </p>
        </div>
      </div>

      <DemoDataBanner />

      {stationsQuery.isError ? (
        <ErrorState
          title="Unable to load monitoring stations"
          message={
            stationsQuery.error instanceof Error
              ? stationsQuery.error.message
              : "Failed to fetch monitoring stations."
          }
          onRetry={() => void stationsQuery.refetch()}
        />
      ) : stationsQuery.isLoading ? (
        <LoadingSkeleton rows={2} />
      ) : (
        <section
          aria-label="Key air quality metrics"
          className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          <MetricCard
            title="Monitoring Stations"
            value={String(stations.length)}
            unit="catalog"
            explanation={`${stationsWithIngestedTelemetry.length} with telemetry · ${stationsWithCurrentTelemetry.length} current (${freshStations.length} fresh, ${delayedStations.length} delayed) · ${staleStations.length} stale · ${unavailableStations.length} unavailable`}
            icon={RadioTower}
            accent="teal"
            trendLabel={
              stationsWithIngestedTelemetry.length < stations.length
                ? "Catalog vs active telemetry"
                : "Spatial telemetry coverage"
            }
            sparkValues={[
              freshStations.length,
              stationsWithCurrentTelemetry.length,
              stationsWithIngestedTelemetry.length,
              stations.length,
            ]}
          />

          <MetricCard
            title="Latest PM2.5"
            value={pm25Stats.avg !== null ? String(pm25Stats.avg) : "N/A"}
            unit="µg/m³"
            explanation={`Mean of ${pm25Stats.validCount} live/delayed stations (peak ${pm25Stats.max ?? "N/A"} µg/m³)`}
            icon={Wind}
            accent="cyan"
            trendPercent={avgPm25Delta}
            trendLabel={
              latestPm25Timestamp
                ? `Obs ${formatTimestamp(latestPm25Timestamp, timeFormat)}`
                : "No live PM2.5"
            }
            sparkValues={pm25Spark}
          />

          <MetricCard
            title="Latest PM10"
            value={pm10Stats.avg !== null ? String(pm10Stats.avg) : "N/A"}
            unit="µg/m³"
            explanation={`Mean of ${pm10Stats.validCount} live/delayed PM10 channels`}
            icon={Activity}
            accent="teal"
            trendPercent={avgPm10Delta}
            trendLabel={
              latestPm10Timestamp
                ? `Obs ${formatTimestamp(latestPm10Timestamp, timeFormat)}`
                : "Stale/missing PM10 excluded"
            }
            sparkValues={pm10Spark}
          />

          <MetricCard
            title="Active Alerts"
            value={alertsQuery.isLoading ? "..." : String(activeAlerts.length)}
            unit="open"
            explanation={`${criticalAlerts} critical · threshold & telemetry delay notices`}
            icon={AlertTriangle}
            accent={criticalAlerts > 0 ? "amber" : "cyan"}
            trendLabel="Alert stream"
          />
        </section>
      )}

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="xl:col-span-2">
          <TrendChart />
        </div>

        <Card className="flex flex-col">
          <CardHeader>
            <div className="flex items-center gap-2">
              <Lightbulb className="h-4 w-4 text-cyan-400" />
              <CardTitle>Environmental Insights</CardTitle>
            </div>
            <CardDescription>
              Automated observations, missing data warnings, and intra-network
              highlights
            </CardDescription>
          </CardHeader>
          <CardContent className="flex-1 space-y-3">
            {insightsQuery.isLoading ? (
              <LoadingSkeleton rows={3} />
            ) : insightsQuery.isError ? (
              <ErrorState
                title="Insights unavailable"
                message={
                  insightsQuery.error instanceof Error
                    ? insightsQuery.error.message
                    : "Failed to load insights."
                }
                onRetry={() => void insightsQuery.refetch()}
              />
            ) : (
              insights.map((insight) => (
                <div
                  key={insight.id}
                  className={cn(
                    "rounded-xl border p-3 text-xs",
                    insight.severity === "warning"
                      ? "border-amber-400/25 bg-amber-500/8"
                      : insight.severity === "highlight"
                        ? "border-teal-400/25 bg-teal-500/8"
                        : "border-cyan-400/25 bg-cyan-500/8"
                  )}
                >
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--ca-text)]">
                    {insight.severity === "warning" ? (
                      <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
                    )}
                    <span>{insight.title}</span>
                  </div>
                  <p className="mt-1 leading-relaxed text-[var(--ca-text-muted)]">
                    {insight.description}
                  </p>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {stationsQuery.isLoading ? (
        <LoadingSkeleton rows={4} />
      ) : stationsQuery.isError ? null : (
        <StationTable stations={stations} />
      )}

      <section aria-label="Quick actions">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--ca-text-muted)]">
            Quick Actions
          </h2>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {quickActions.map((action) => {
            const Icon = action.icon;
            return (
              <Link
                key={action.href}
                href={action.href}
                className="ca-card group flex items-start gap-3 rounded-xl p-4 transition-all hover:border-cyan-400/40 hover:bg-cyan-500/5"
              >
                <div
                  className={cn(
                    "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
                    action.accent
                  )}
                >
                  <Icon className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-[var(--ca-text)] group-hover:text-cyan-200">
                    {action.title}
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--ca-text-muted)]">
                    {action.description}
                  </p>
                </div>
              </Link>
            );
          })}
        </div>
      </section>
    </motion.div>
  );
}
