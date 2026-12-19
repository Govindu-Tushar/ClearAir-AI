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
import { Activity } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { ErrorState } from "@/components/shared/ErrorState";
import { useAggregateTimeSeriesQuery } from "@/hooks/use-clearair-queries";
import { useClearAirStore } from "@/store/use-clearair-store";

type PollutantFilter = "both" | "pm25" | "pm10";
type RangeFilter = 6 | 24 | 168;

export function TrendChart() {
  const dataMode = useClearAirStore((s) => s.dataMode);
  const selectedCity = useClearAirStore((s) => s.selectedCity);
  const [pollutantFilter, setPollutantFilter] =
    useState<PollutantFilter>("both");
  const [rangeHours, setRangeHours] = useState<RangeFilter>(24);

  const seriesQuery = useAggregateTimeSeriesQuery(selectedCity, rangeHours);
  const series = seriesQuery.data ?? [];

  const showPm25 = pollutantFilter === "both" || pollutantFilter === "pm25";
  const showPm10 = pollutantFilter === "both" || pollutantFilter === "pm10";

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
                ? "active OpenAQ India stations"
                : "all demo stations"
              : `${selectedCity} stations`}{" "}
            · gaps preserved when telemetry is missing
          </CardDescription>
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
