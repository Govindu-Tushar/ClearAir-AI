"use client";

import { useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Activity, Clock, Database } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { ErrorState } from "@/components/shared/ErrorState";
import { useAggregateTimeSeriesQuery } from "@/hooks/use-clearair-queries";
import { formatTimestamp } from "@/lib/date-utils";
import { analyzeTrendChartState } from "@/lib/trend-chart-state";
import { useClearAirStore } from "@/store/use-clearair-store";

type PollutantFilter = "both" | "pm25" | "pm10";
type RangeFilter = 6 | 24 | 168;

export function TrendChart() {
  const dataMode = useClearAirStore((s) => s.dataMode);
  const selectedCity = useClearAirStore((s) => s.selectedCity);
  const setSelectedCity = useClearAirStore((s) => s.setSelectedCity);
  const timeFormat = useClearAirStore((s) => s.settings.timeFormat);
  const [pollutantFilter, setPollutantFilter] =
    useState<PollutantFilter>("both");
  const [rangeHours, setRangeHours] = useState<RangeFilter>(24);

  const seriesQuery = useAggregateTimeSeriesQuery(selectedCity, rangeHours);
  const series = seriesQuery.data ?? [];

  const showPm25 = pollutantFilter === "both" || pollutantFilter === "pm25";
  const showPm10 = pollutantFilter === "both" || pollutantFilter === "pm10";

  const analysis = analyzeTrendChartState({
    series,
    showPm25,
    showPm10,
    referenceNowMs: seriesQuery.dataUpdatedAt || 0,
  });

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-cyan-400" />
            <CardTitle>Pollution Overview</CardTitle>
          </div>
          <CardDescription className="mt-1">
            Mean particulate concentration (µg/m³) across{" "}
            {selectedCity === "All Cities"
              ? dataMode === "api"
                ? "up to 4 sampled OpenAQ India stations (not nationwide)"
                : "all demo stations"
              : `${selectedCity} stations`}{" "}
            · gaps preserved when telemetry is missing
          </CardDescription>
          {analysis.isHistoricalAnchor &&
            analysis.windowStartIso &&
            analysis.windowEndIso && (
              <div className="mt-2 inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-amber-400/25 bg-amber-500/8 px-2.5 py-1 text-[11px] text-amber-200">
                <Clock className="h-3 w-3 shrink-0" />
                <span className="font-semibold">Historical Window:</span>
                <span className="font-mono">
                  {formatTimestamp(analysis.windowStartIso, timeFormat)} →{" "}
                  {formatTimestamp(analysis.windowEndIso, timeFormat)}
                </span>
                <span className="text-amber-200/75">
                  (anchored to latest stored observation)
                </span>
              </div>
            )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            value={pollutantFilter}
            onValueChange={(v) => setPollutantFilter(v as PollutantFilter)}
          >
            <TabsList>
              <TabsTrigger value="both">PM2.5 + PM10</TabsTrigger>
              <TabsTrigger value="pm25">PM2.5</TabsTrigger>
              <TabsTrigger value="pm10">PM10</TabsTrigger>
            </TabsList>
          </Tabs>

          <Tabs
            value={String(rangeHours)}
            onValueChange={(v) => setRangeHours(Number(v) as RangeFilter)}
          >
            <TabsList>
              <TabsTrigger value="6">6H</TabsTrigger>
              <TabsTrigger value="24">24H</TabsTrigger>
              <TabsTrigger value="168">7D</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </CardHeader>

      <CardContent>
        {seriesQuery.isLoading ? (
          <LoadingSkeleton rows={4} />
        ) : seriesQuery.isError ? (
          <ErrorState
            title="Unable to load pollution trend series"
            message={
              seriesQuery.error instanceof Error
                ? seriesQuery.error.message
                : "Failed to fetch aggregate measurements."
            }
            onRetry={() => void seriesQuery.refetch()}
          />
        ) : !analysis.hasValidVisibleData ? (
          <div className="flex h-[290px] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-[var(--ca-border)] bg-[var(--ca-surface)]/40 px-6 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-cyan-400/25 bg-cyan-500/10 text-cyan-300">
              <Database className="h-5 w-5" />
            </div>
            <div className="max-w-md space-y-1">
              <p className="text-sm font-semibold text-[var(--ca-text)]">
                {!analysis.hasAnySlots
                  ? `No ingested telemetry available for ${selectedCity}`
                  : pollutantFilter === "pm10" && analysis.hasPm25Data
                    ? "No historical PM10 observations in this window"
                    : "No valid observations in the selected time range"}
              </p>
              <p className="text-xs leading-relaxed text-[var(--ca-text-muted)]">
                {!analysis.hasAnySlots
                  ? "These stations may be catalog-only outside the current bounded ingestion subset. Missing measurements are never fabricated or interpolated."
                  : pollutantFilter === "pm10" && analysis.hasPm25Data
                    ? "The sampled stations in this scope have PM2.5 history, but no valid PM10 readings for this window."
                    : "Try expanding the time range or switching to a broader monitoring scope. Historical gaps remain preserved as null."}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {selectedCity !== "All Cities" && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setSelectedCity("All Cities")}
                >
                  View All Cities
                </Button>
              )}
              {pollutantFilter === "pm10" && analysis.hasPm25Data && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setPollutantFilter("pm25")}
                >
                  View PM2.5
                </Button>
              )}
              {rangeHours < 168 && analysis.hasAnySlots && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setRangeHours(168)}
                >
                  Switch to 7D
                </Button>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="h-[290px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={series}
                  margin={{ top: 10, right: 12, left: -12, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="pm25Grad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#22d3ee" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#22d3ee" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="pm10Grad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#2dd4bf" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#2dd4bf" stopOpacity={0} />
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
                    minTickGap={24}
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
                    formatter={(value, name) => [
                      value !== null && value !== undefined
                        ? `${value} µg/m³`
                        : "Missing",
                      name === "pm25" ? "PM2.5" : "PM10",
                    ]}
                  />

                  {showPm25 && (
                    <ReferenceLine
                      y={15}
                      stroke="#38bdf8"
                      strokeDasharray="4 4"
                      strokeOpacity={0.45}
                      label={{
                        value: "WHO PM2.5 (15)",
                        position: "insideTopRight",
                        fill: "#7dd3fc",
                        fontSize: 10,
                      }}
                    />
                  )}

                  {showPm10 && (
                    <Area
                      type="monotone"
                      dataKey="pm10"
                      name="pm10"
                      stroke="#2dd4bf"
                      strokeWidth={2}
                      fill="url(#pm10Grad)"
                      connectNulls={false}
                    />
                  )}
                  {showPm25 && (
                    <Area
                      type="monotone"
                      dataKey="pm25"
                      name="pm25"
                      stroke="#22d3ee"
                      strokeWidth={2.2}
                      fill="url(#pm25Grad)"
                      connectNulls={false}
                    />
                  )}
                </AreaChart>
              </ResponsiveContainer>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ca-border)] pt-3 text-[11px] text-[var(--ca-text-muted)]">
              <div className="flex items-center gap-4">
                {showPm25 && (
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-cyan-400" />
                    PM2.5 (µg/m³)
                  </span>
                )}
                {showPm10 && (
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-teal-400" />
                    PM10 (µg/m³)
                  </span>
                )}
              </div>
              <span>Unit: µg/m³</span>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
