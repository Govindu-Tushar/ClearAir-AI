"use client";

import { useEffect, useMemo } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  Bike,
  CalendarClock,
  Footprints,
  Info,
  Trophy,
  Users,
} from "lucide-react";
import { ErrorState } from "@/components/shared/ErrorState";
import { FreshnessBadge } from "@/components/shared/FreshnessBadge";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useActivityRecommendationQuery,
  useStationHistoryQuery,
  useStationsQuery,
} from "@/hooks/use-clearair-queries";
import { useClearAirStore } from "@/store/use-clearair-store";
import { cn } from "@/lib/utils";
import type { PollutantCode } from "@/types/measurement";
import type { ActivityType } from "@/types/station";

const ACTIVITIES: Array<{
  id: ActivityType;
  label: string;
  intensity: string;
  preferredHours: string;
  icon: typeof Trophy;
  note: string;
}> = [
  {
    id: "cricket_practice",
    label: "Cricket Practice",
    intensity: "High aerobic exertion (2–3 hrs)",
    preferredHours: "06:00–09:00 or 16:00–18:00",
    icon: Trophy,
    note: "Sustained sprinting and fielding increase respiratory intake; review morning vs late-afternoon particulate dispersion.",
  },
  {
    id: "walking",
    label: "Walking",
    intensity: "Light-to-moderate exertion",
    preferredHours: "12:00–16:00 or early morning",
    icon: Footprints,
    note: "Lower ventilation rate than cycling/sports, but roadside corridors still spike during 08:00–10:00 and 19:00–21:00.",
  },
  {
    id: "cycling",
    label: "Cycling",
    intensity: "Moderate-to-high exertion",
    preferredHours: "06:00–08:00 or 14:00–17:00",
    icon: Bike,
    note: "Elevated breathing rate near traffic arteries makes PM2.5 and coarse road dust (PM10) especially relevant.",
  },
  {
    id: "outdoor_campus_event",
    label: "Outdoor Campus Events",
    intensity: "Group gathering (multi-hour)",
    preferredHours: "11:00–17:00",
    icon: Users,
    note: "Midday atmospheric mixing generally lowers particulate buildup compared to evening inversion hours.",
  },
];

const plannerSchema = z.object({
  activity: z.enum([
    "cricket_practice",
    "walking",
    "cycling",
    "outdoor_campus_event",
  ]),
  stationId: z.string().min(1),
  pollutant: z.enum(["pm25", "pm10"]),
  dateKey: z.string().min(1),
});

type PlannerFormValues = z.infer<typeof plannerSchema>;

export function ActivityPlanner() {
  const globalStationId = useClearAirStore((s) => s.selectedStationId);

  const form = useForm<PlannerFormValues>({
    resolver: zodResolver(plannerSchema),
    defaultValues: {
      activity: "cricket_practice",
      stationId: globalStationId,
      pollutant: "pm25",
      dateKey: "2026-12-18",
    },
  });

  const watched = useWatch({ control: form.control });
  const activeActivity =
    ACTIVITIES.find((a) => a.id === watched.activity) ?? ACTIVITIES[0];
  const pollutant: PollutantCode = watched.pollutant ?? "pm25";
  const rawStationId = watched.stationId ?? globalStationId;
  const selectedDateKey = watched.dateKey ?? "2026-12-18";

  const stationsQuery = useStationsQuery();
  const stations = useMemo(
    () => (stationsQuery.data ?? []).slice(0, 50),
    [stationsQuery.data]
  );

  const resolvedStation =
    (stationsQuery.data ?? []).find((s) => s.id === rawStationId) ??
    (stationsQuery.data ?? []).find(
      (s) => s.latestPm25 !== null || s.latestPm10 !== null
    ) ??
    stations[0];
  const selectedStationId = resolvedStation?.id ?? "";

  useEffect(() => {
    if (selectedStationId && selectedStationId !== rawStationId) {
      form.setValue("stationId", selectedStationId);
    }
  }, [selectedStationId, rawStationId, form]);

  const historyQuery = useStationHistoryQuery(selectedStationId);
  const recommendationQuery = useActivityRecommendationQuery({
    activity: activeActivity.id,
    stationId: selectedStationId,
    pollutant,
    dateKey: selectedDateKey,
  });

  const availableDates = useMemo(
    () => historyQuery.data?.daily ?? [],
    [historyQuery.data?.daily]
  );

  useEffect(() => {
    if (
      availableDates.length > 0 &&
      !availableDates.some((d) => d.dateKey === selectedDateKey)
    ) {
      form.setValue(
        "dateKey",
        availableDates[availableDates.length - 1].dateKey
      );
    }
  }, [availableDates, selectedDateKey, form]);

  const recommendation = recommendationQuery.data;

  return (
    <div className="space-y-6">
      {/* Activity Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {ACTIVITIES.map((act) => {
          const Icon = act.icon;
          const isSelected = activeActivity.id === act.id;
          return (
            <button
              key={act.id}
              type="button"
              onClick={() => form.setValue("activity", act.id)}
              className={cn(
                "flex flex-col items-start rounded-xl border p-4 text-left transition-all cursor-pointer",
                isSelected
                  ? "border-cyan-400/60 bg-cyan-500/12"
                  : "border-[var(--ca-border)] bg-[var(--ca-surface)] hover:border-cyan-400/35"
              )}
            >
              <div className="flex items-center gap-2">
                <div
                  className={cn(
                    "flex h-8 w-8 items-center justify-center rounded-lg",
                    isSelected
                      ? "bg-cyan-400/20 text-cyan-300"
                      : "bg-[var(--ca-bg-elevated)] text-[var(--ca-text-muted)]"
                  )}
                >
                  <Icon className="h-4 w-4" />
                </div>
                <span className="text-sm font-semibold text-[var(--ca-text)]">
                  {act.label}
                </span>
              </div>
              <p className="mt-2 text-[11px] text-[var(--ca-text-muted)]">
                {act.intensity}
              </p>
            </button>
          );
        })}
      </div>

      {/* Parameter Form */}
      <Card>
        <CardHeader>
          <CardTitle>
            Planning Parameters (Observed &amp; Historical Demo Data)
          </CardTitle>
          <CardDescription>
            Select monitoring station, pollutant, and recorded date to inspect
            hourly exposure windows
          </CardDescription>
        </CardHeader>
        <CardContent>
          {stationsQuery.isError ? (
            <ErrorState
              title="Unable to load stations"
              message={
                stationsQuery.error instanceof Error
                  ? stationsQuery.error.message
                  : "Failed to fetch stations."
              }
              onRetry={() => void stationsQuery.refetch()}
            />
          ) : (
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label>Monitoring Station</Label>
                <Select
                  value={selectedStationId}
                  onValueChange={(val) => form.setValue("stationId", val)}
                  disabled={stations.length === 0}
                >
                  <SelectTrigger aria-label="Select station">
                    <SelectValue placeholder="Select station" />
                  </SelectTrigger>
                  <SelectContent>
                    {stations.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name} ({s.city})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>Pollutant</Label>
                <Select
                  value={pollutant}
                  onValueChange={(val) =>
                    form.setValue("pollutant", val as PollutantCode)
                  }
                >
                  <SelectTrigger aria-label="Select pollutant">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pm25">PM2.5 (µg/m³)</SelectItem>
                    <SelectItem value="pm10">PM10 (µg/m³)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>Recorded Date</Label>
                <Select
                  value={selectedDateKey}
                  onValueChange={(val) => form.setValue("dateKey", val)}
                  disabled={availableDates.length === 0}
                >
                  <SelectTrigger aria-label="Select date">
                    <SelectValue placeholder="Select date" />
                  </SelectTrigger>
                  <SelectContent>
                    {availableDates.map((d) => (
                      <SelectItem key={d.dateKey} value={d.dateKey}>
                        {d.label} ({d.dateKey})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {recommendation && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] p-3.5 text-xs">
              <div className="space-y-1">
                <div className="font-semibold text-[var(--ca-text)]">
                  {activeActivity.label} · {recommendation.station.name}
                </div>
                <p className="text-[var(--ca-text-muted)]">
                  {activeActivity.note}
                </p>
              </div>
              <FreshnessBadge
                freshness={
                  pollutant === "pm25"
                    ? recommendation.station.pm25Freshness
                    : recommendation.station.pm10Freshness
                }
              />
            </div>
          )}
        </CardContent>
      </Card>

      {recommendationQuery.isLoading || stationsQuery.isLoading ? (
        <LoadingSkeleton rows={5} />
      ) : recommendationQuery.isError ? (
        <ErrorState
          title="Unable to load activity exposure data"
          message={
            recommendationQuery.error instanceof Error
              ? recommendationQuery.error.message
              : "Failed to load activity recommendation."
          }
          onRetry={() => void recommendationQuery.refetch()}
        />
      ) : recommendation ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>
                Available Hourly Measurements ({recommendation.dateKey})
              </CardTitle>
              <CardDescription>
                {recommendation.dateStats.validCount} valid slots ·{" "}
                {recommendation.dateStats.missingCount} missing · Avg{" "}
                {recommendation.dateStats.avg ?? "N/A"} µg/m³
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={recommendation.hourlyPoints}
                    margin={{ top: 10, right: 10, left: -12, bottom: 0 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke="rgba(148, 163, 184, 0.12)"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="hourLabel"
                      tick={{ fill: "#94a3b8", fontSize: 10 }}
                      tickLine={false}
                      axisLine={false}
                      interval={2}
                    />
                    <YAxis
                      tick={{ fill: "#94a3b8", fontSize: 10 }}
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
                          : "Missing",
                        recommendation.pollutant.shortLabel,
                      ]}
                    />
                    <ReferenceLine
                      y={recommendation.pollutant.who24hGuideline}
                      stroke="#38bdf8"
                      strokeDasharray="4 4"
                    />
                    <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                      {recommendation.hourlyPoints.map((entry) => (
                        <Cell key={entry.hourLabel} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              {recommendation.cleanestHours.length > 0 ? (
                <div className="mt-3 rounded-lg border border-teal-400/25 bg-teal-500/8 p-3 text-xs">
                  <span className="font-semibold text-teal-300">
                    Relatively Lower Observed Hours on {recommendation.dateKey}
                    :
                  </span>{" "}
                  <span className="font-mono text-[var(--ca-text)]">
                    {recommendation.cleanestHours
                      .map((h) => `${h.hourLabel} (${h.value} µg/m³)`)
                      .join(" · ")}
                  </span>
                  <span className="mt-1 block text-[11px] text-[var(--ca-text-muted)]">
                    Lower observed concentrations do not guarantee outdoor
                    conditions are safe.
                  </span>
                </div>
              ) : (
                <div className="mt-3 rounded-lg border border-amber-400/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                  No activity window recommendation generated because the
                  selected {recommendation.pollutant.shortLabel} channel is
                  missing or stale.
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-cyan-400" />
                <CardTitle>7-Day Historical Diurnal Pattern</CardTitle>
              </div>
              <CardDescription>
                Mean {recommendation.pollutant.shortLabel} by hour of day across
                past 7 demo days · Typical low-exposure window:{" "}
                {activeActivity.preferredHours}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={recommendation.diurnalPattern}
                    margin={{ top: 10, right: 10, left: -12, bottom: 0 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke="rgba(148, 163, 184, 0.12)"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="hourLabel"
                      tick={{ fill: "#94a3b8", fontSize: 10 }}
                      tickLine={false}
                      axisLine={false}
                      interval={2}
                    />
                    <YAxis
                      tick={{ fill: "#94a3b8", fontSize: 10 }}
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
                          : "Missing",
                        "7D Hourly Mean",
                      ]}
                    />
                    <Bar
                      dataKey="avg"
                      fill="#22d3ee"
                      fillOpacity={0.8}
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 p-3 text-xs text-amber-100">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                <div>
                  <span className="font-semibold text-amber-200">
                    Data &amp; Forecasting Limitations:
                  </span>{" "}
                  {recommendation.limitationsNote}
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      ) : null}

      {recommendation?.stationAlternatives &&
        recommendation.stationAlternatives.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>
                Monitoring Station Exposure Comparison (
                {recommendation.pollutant.shortLabel})
              </CardTitle>
              <CardDescription>
                {recommendation.comparisonReasoning}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {recommendation.stationAlternatives.map((item) => (
                <div
                  key={item.stationId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-medium text-[var(--ca-text)]">
                      {item.stationName}{" "}
                      <span className="font-normal text-[var(--ca-text-muted)]">
                        · {item.city}
                      </span>
                      {item.isSelected && (
                        <span className="ml-2 rounded-full border border-cyan-400/30 bg-cyan-500/15 px-2 py-0.5 text-[10px] text-cyan-200">
                          Selected
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[var(--ca-text-muted)]">
                      {item.reasoning}
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono text-xs text-[var(--ca-text)]">
                      {item.value !== null
                        ? `${item.value} ${item.unit}`
                        : "Unavailable"}
                    </span>
                    <FreshnessBadge freshness={item.freshnessStatus} compact />
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

      <div className="flex items-start gap-2.5 rounded-xl border border-[var(--ca-border)] bg-[var(--ca-surface)] px-4 py-3 text-xs text-[var(--ca-text-muted)]">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-cyan-400" />
        <span>
          When a station shows <strong>Stale</strong> or{" "}
          <strong>Unavailable</strong> status (or null hours), verify nearby
          fresh stations on the Air Quality Map before finalizing outdoor
          schedules.
        </span>
      </div>
    </div>
  );
}
