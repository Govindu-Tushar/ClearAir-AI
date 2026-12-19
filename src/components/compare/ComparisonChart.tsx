"use client";

import { useMemo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { StationComparison } from "@/types/station";

const STATION_COLORS = ["#22d3ee", "#2dd4bf", "#fbbf24", "#a78bfa"];

interface ComparisonChartProps {
  comparison: StationComparison;
}

export function ComparisonChart({ comparison }: ComparisonChartProps) {
  const unitLabel = comparison.unit;
  const pollutantLabel = comparison.pollutant.shortLabel;

  const latestBarData = useMemo(() => {
    return comparison.entries.map((entry, idx) => ({
      name: entry.station.name.split(" ").slice(0, 2).join(" "),
      fullName: entry.station.name,
      value: entry.value,
      color: STATION_COLORS[idx % STATION_COLORS.length],
    }));
  }, [comparison.entries]);

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {/* Latest snapshot bar chart */}
      <Card>
        <CardHeader>
          <CardTitle>Latest Observed {pollutantLabel} Comparison</CardTitle>
          <CardDescription>
            Identical pollutant &amp; unit ({unitLabel}) · stations with missing
            readings show explicit Unavailable status
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="h-[280px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={latestBarData}
                margin={{ top: 10, right: 12, left: -10, bottom: 0 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="rgba(148, 163, 184, 0.12)"
                  vertical={false}
                />
                <XAxis
                  dataKey="name"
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
                  formatter={(value) => [
                    value !== null && value !== undefined
                      ? `${value} ${unitLabel}`
                      : "Unavailable",
                    pollutantLabel,
                  ]}
                />
                <Bar dataKey="value" radius={[6, 6, 0, 0]} maxBarSize={56}>
                  {latestBarData.map((entry, idx) => (
                    <Cell
                      key={entry.fullName}
                      fill={
                        entry.value === null
                          ? "rgba(148, 163, 184, 0.25)"
                          : STATION_COLORS[idx % STATION_COLORS.length]
                      }
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>

      {/* 24-hour multi-station line comparison */}
      <Card>
        <CardHeader>
          <CardTitle>24-Hour {pollutantLabel} Trajectory Overlay</CardTitle>
          <CardDescription>
            Hourly demo telemetry ({unitLabel}) · gaps indicate missing sensor
            packets
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="h-[280px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={comparison.overlaySeries}
                margin={{ top: 10, right: 12, left: -10, bottom: 0 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="rgba(148, 163, 184, 0.12)"
                  vertical={false}
                />
                <XAxis
                  dataKey="time"
                  tick={{ fill: "#94a3b8", fontSize: 11 }}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={22}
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
                  formatter={(value, name) => {
                    const stationName =
                      comparison.entries.find((e) => e.station.id === name)
                        ?.station.name ?? String(name);
                    return [
                      value !== null && value !== undefined
                        ? `${value} ${unitLabel}`
                        : "Unavailable",
                      stationName,
                    ];
                  }}
                />
                <Legend
                  wrapperStyle={{ fontSize: "11px" }}
                  formatter={(value) =>
                    comparison.entries.find((e) => e.station.id === value)
                      ?.station.name ?? value
                  }
                />
                {comparison.entries.map((entry, idx) => (
                  <Line
                    key={entry.station.id}
                    type="monotone"
                    dataKey={entry.station.id}
                    name={entry.station.id}
                    stroke={STATION_COLORS[idx % STATION_COLORS.length]}
                    strokeWidth={2}
                    dot={false}
                    connectNulls={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
