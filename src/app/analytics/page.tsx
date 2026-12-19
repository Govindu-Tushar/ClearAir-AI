"use client";

import { useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  TrendingUp,
} from "lucide-react";
import { DemoDataBanner } from "@/components/shared/DemoDataBanner";
import { ErrorState } from "@/components/shared/ErrorState";
import { FreshnessBadge } from "@/components/shared/FreshnessBadge";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { MetricCard } from "@/components/shared/MetricCard";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useHistoricalAnalyticsQuery,
  useStationsQuery,
} from "@/hooks/use-clearair-queries";
import { ApiClientError } from "@/lib/api-client";
import { measurementService } from "@/services/measurement.service";
import { useClearAirStore } from "@/store/use-clearair-store";
import { formatTimestamp } from "@/lib/date-utils";
import type { PollutantCode } from "@/types/measurement";

type ViewMode = "hourly_48" | "hourly_168" | "daily";

function formatAnalyticsErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError && error.status === 429) {
    if (error.retryAfterSeconds !== undefined) {
      return `OpenAQ API rate limit reached (HTTP 429). Please wait about ${error.retryAfterSeconds} seconds before retrying.`;
    }
    return "OpenAQ API rate limit reached (HTTP 429). Too many upstream requests occurred — please wait a minute before retrying.";
  }
  return error instanceof Error ? error.message : fallback;
}

export default function HistoricalAnalyticsPage() {
  const globalStationId = useClearAirStore((s) => s.selectedStationId);
  const timeFormat = useClearAirStore((s) => s.settings.timeFormat);

  const [manualStationId, setManualStationId] = useState<string>(globalStationId);
  const [pollutant, setPollutant] = useState<PollutantCode>("pm25");
  const [viewMode, setViewMode] = useState<ViewMode>("hourly_48");

  const stationsQuery = useStationsQuery();
  const stations = useMemo(
    () => stationsQuery.data ?? [],
    [stationsQuery.data]
  );
  const station =
    stations.find((s) => s.id === manualStationId) ??
    stations.find((s) => s.latestPm25 !== null || s.latestPm10 !== null) ??
    stations[0];
  const activeStationId = station?.id ?? "";
  const selectorStations = useMemo(() => stations.slice(0, 50), [stations]);

  const analyticsQuery = useHistoricalAnalyticsQuery(
    activeStationId,
    pollutant,
    viewMode
  );
  const pollutantMeta = measurementService.getPollutant(pollutant);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--ca-text)]">
            Historical Analytics
          </h1>
          <p className="text-sm text-[var(--ca-text-muted)]">
            Hourly and daily particulate distributions, min/max/average bounds,
            and missing measurement diagnostics
          </p>
        </div>
      </div>

      <DemoDataBanner />

      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="w-64">
              <Select
                value={activeStationId}
                onValueChange={setManualStationId}
                disabled={selectorStations.length === 0}
              >
                <SelectTrigger aria-label="Select monitoring station">
                  <SelectValue placeholder="Select station" />
                </SelectTrigger>
                <SelectContent>
                  {selectorStations.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name} ({s.city})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {station && <FreshnessBadge freshness={station.freshness} />}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Tabs
              value={pollutant}
              onValueChange={(v) => setPollutant(v as PollutantCode)}
            >
              <TabsList>
                <TabsTrigger value="pm25">PM2.5</TabsTrigger>
                <TabsTrigger value="pm10">PM10</TabsTrigger>
              </TabsList>
            </Tabs>

            <Tabs
              value={viewMode}
              onValueChange={(v) => setViewMode(v as ViewMode)}
            >
              <TabsList>
                <TabsTrigger value="hourly_48">Hourly (48H)</TabsTrigger>
                <TabsTrigger value="hourly_168">Hourly (7D)</TabsTrigger>
                <TabsTrigger value="daily">Daily (7D)</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </CardContent>
      </Card>

      {stationsQuery.isError ? (
        <ErrorState
          title="Unable to load stations"
          message={formatAnalyticsErrorMessage(
            stationsQuery.error,
            "Failed to fetch stations."
          )}
          onRetry={() => void stationsQuery.refetch()}
        />
      ) : analyticsQuery.isLoading || stationsQuery.isLoading ? (
        <LoadingSkeleton rows={5} />
      ) : analyticsQuery.isError ? (
        <ErrorState
          title="Unable to load historical analytics"
          message={formatAnalyticsErrorMessage(
            analyticsQuery.error,
            "Failed to compute historical analytics."
          )}
          onRetry={() => void analyticsQuery.refetch()}
        />
      ) : analyticsQuery.data && station ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="Minimum"
              value={
                analyticsQuery.data.stats.min !== null
                  ? String(analyticsQuery.data.stats.min)
                  : "N/A"
              }
              unit="µg/m³"
              explanation={`Lowest recorded ${pollutantMeta.shortLabel} in selected window`}
              icon={ArrowDownRight}
              accent="teal"
              trendLabel={station.name}
            />
            <MetricCard
              title="Maximum"
              value={
                analyticsQuery.data.stats.max !== null
                  ? String(analyticsQuery.data.stats.max)
                  : "N/A"
              }
              unit="µg/m³"
              explanation={`Peak recorded ${pollutantMeta.shortLabel} in selected window`}
              icon={ArrowUpRight}
              accent="amber"
              trendLabel={`WHO ref: ${pollutantMeta.who24hGuideline} µg/m³`}
            />
            <MetricCard
              title="Mean Average"
              value={
                analyticsQuery.data.stats.avg !== null
                  ? String(analyticsQuery.data.stats.avg)
                  : "N/A"
              }
              unit="µg/m³"
              explanation={`Arithmetic mean across ${analyticsQuery.data.stats.validCount} valid hourly slots`}
              icon={BarChart3}
              accent="cyan"
              trendPercent={analyticsQuery.data.trend.deltaPercent}
              trendLabel="24h vs prior 24h"
            />
            <MetricCard
              title="Data Completeness"
              value={`${analyticsQuery.data.stats.completenessPercent}%`}
              explanation={`${analyticsQuery.data.stats.validCount} valid readings · ${analyticsQuery.data.stats.missingCount} missing slots`}
              icon={
                analyticsQuery.data.stats.missingCount > 0
                  ? AlertTriangle
                  : CheckCircle2
              }
              accent={
                analyticsQuery.data.stats.missingCount > 0 ? "amber" : "teal"
              }
              trendLabel="Missing readings uninterpolated"
            />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>
                {station.name} — {pollutantMeta.label} (
                {viewMode === "daily" ? "Daily Summary" : "Hourly Series"})
              </CardTitle>
              <CardDescription>
                Last observed:{" "}
                {formatTimestamp(station.lastObservedAt, timeFormat)} · Unit:
                µg/m³
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-[340px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  {viewMode === "daily" ? (
                    <BarChart
                      data={analyticsQuery.data.dailyChartData}
                      margin={{ top: 12, right: 16, left: -8, bottom: 0 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="rgba(148, 163, 184, 0.12)"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="label"
                        tick={{ fill: "#94a3b8", fontSize: 11 }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        tick={{ fill: "#94a3b8", fontSize: 11 }}
                        tickLine={false}
                        axisLine={false}
                        unit=" µg"
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#0b162a",
                          border: "1px solid rgba(56, 189, 248, 0.28)",
                          borderRadius: "10px",
                          fontSize: "12px",
                          color: "#f1f5f9",
                        }}
                      />
                      <ReferenceLine
                        y={pollutantMeta.who24hGuideline}
                        stroke="#38bdf8"
                        strokeDasharray="4 4"
                        label={{
                          value: `WHO 24h (${pollutantMeta.who24hGuideline})`,
                          position: "insideTopRight",
                          fill: "#7dd3fc",
                          fontSize: 10,
                        }}
                      />
                      <Bar
                        dataKey="min"
                        name="Daily Min (µg/m³)"
                        fill="#2dd4bf"
                        radius={[4, 4, 0, 0]}
                      />
                      <Bar
                        dataKey="avg"
                        name="Daily Avg (µg/m³)"
                        fill="#22d3ee"
                        radius={[4, 4, 0, 0]}
                      />
                      <Bar
                        dataKey="max"
                        name="Daily Max (µg/m³)"
                        fill="#fbbf24"
                        radius={[4, 4, 0, 0]}
                      />
                    </BarChart>
                  ) : (
                    <AreaChart
                      data={analyticsQuery.data.hourlyChartData}
                      margin={{ top: 12, right: 16, left: -8, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient
                          id="analyticsGrad"
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <stop
                            offset="5%"
                            stopColor="#22d3ee"
                            stopOpacity={0.35}
                          />
                          <stop
                            offset="95%"
                            stopColor="#22d3ee"
                            stopOpacity={0}
                          />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="rgba(148, 163, 184, 0.12)"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="label"
                        tick={{ fill: "#94a3b8", fontSize: 11 }}
                        tickLine={false}
                        axisLine={false}
                        minTickGap={28}
                      />
                      <YAxis
                        tick={{ fill: "#94a3b8", fontSize: 11 }}
                        tickLine={false}
                        axisLine={false}
                        unit=" µg"
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#0b162a",
                          border: "1px solid rgba(56, 189, 248, 0.28)",
                          borderRadius: "10px",
                          fontSize: "12px",
                          color: "#f1f5f9",
                        }}
                        formatter={(val) => [
                          val !== null && val !== undefined
                            ? `${val} µg/m³`
                            : "Missing measurement",
                          pollutantMeta.shortLabel,
                        ]}
                      />
                      <ReferenceLine
                        y={pollutantMeta.who24hGuideline}
                        stroke="#38bdf8"
                        strokeDasharray="4 4"
                        label={{
                          value: `WHO 24h (${pollutantMeta.who24hGuideline})`,
                          position: "insideTopRight",
                          fill: "#7dd3fc",
                          fontSize: 10,
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="value"
                        stroke="#22d3ee"
                        strokeWidth={2}
                        fill="url(#analyticsGrad)"
                        connectNulls={false}
                      />
                    </AreaChart>
                  )}
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-cyan-400" />
                  <CardTitle>Trend Analysis</CardTitle>
                </div>
                <CardDescription>
                  Diurnal behavior and 24-hour rolling comparison
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="flex items-center justify-between rounded-lg border border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] p-3">
                  <span className="text-[var(--ca-text-muted)]">
                    Last 24h Mean vs Prior 24h
                  </span>
                  <span className="font-mono font-semibold text-[var(--ca-text)]">
                    {analyticsQuery.data.trend.lastAvg ?? "N/A"} vs{" "}
                    {analyticsQuery.data.trend.prevAvg ?? "N/A"} µg/m³
                    {typeof analyticsQuery.data.trend.deltaPercent ===
                      "number" && (
                      <span
                        className={`ml-2 ${
                          analyticsQuery.data.trend.deltaPercent > 0
                            ? "text-amber-300"
                            : "text-teal-300"
                        }`}
                      >
                        ({analyticsQuery.data.trend.deltaPercent > 0 ? "+" : ""}
                        {analyticsQuery.data.trend.deltaPercent}%)
                      </span>
                    )}
                  </span>
                </div>

                <div className="flex items-center justify-between rounded-lg border border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] p-3">
                  <span className="text-[var(--ca-text-muted)]">
                    Typical Diurnal Peak Hour (7D Avg)
                  </span>
                  <span className="font-mono font-semibold text-cyan-300">
                    {analyticsQuery.data.trend.peakHourLabel} (
                    {analyticsQuery.data.trend.peakAvg ?? "N/A"} µg/m³)
                  </span>
                </div>

                <p className="leading-relaxed text-[var(--ca-text-muted)]">
                  {pollutantMeta.description} Monitoring windows near
                  08:00–10:00 and 19:00–22:00 exhibit higher demo concentrations
                  due to commute activity and lower atmospheric mixing.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-400" />
                  <CardTitle>Missing Measurement Indicators</CardTitle>
                </div>
                <CardDescription>
                  Gaps in historical telemetry are surfaced explicitly and never
                  smooth-filled
                </CardDescription>
              </CardHeader>
              <CardContent>
                {analyticsQuery.data.missingSlots.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-xl border border-teal-400/25 bg-teal-500/8 p-4 text-xs text-teal-200">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-300" />
                    <span>
                      100% completeness for {pollutantMeta.shortLabel} in this
                      window — no dropped hourly slots.
                    </span>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-amber-200">
                      {analyticsQuery.data.missingSlots.length} missing hourly{" "}
                      {pollutantMeta.shortLabel} slot
                      {analyticsQuery.data.missingSlots.length === 1 ? "" : "s"}{" "}
                      detected in the selected series:
                    </p>
                    <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                      {analyticsQuery.data.missingSlots.map((slot) => (
                        <span
                          key={slot.label}
                          className="rounded-md border border-amber-400/30 bg-amber-500/12 px-2 py-1 font-mono text-[11px] text-amber-200"
                        >
                          {slot.label} · NULL
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
