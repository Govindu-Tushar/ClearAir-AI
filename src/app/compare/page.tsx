"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  GitCompareArrows,
  Scale,
  Search,
  ShieldCheck,
} from "lucide-react";
import { DemoDataBanner } from "@/components/shared/DemoDataBanner";
import { FreshnessBadge } from "@/components/shared/FreshnessBadge";
import { EmptyState } from "@/components/shared/EmptyState";
import { ErrorState } from "@/components/shared/ErrorState";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { ComparisonChart } from "@/components/compare/ComparisonChart";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useStationComparisonQuery,
  useStationsQuery,
} from "@/hooks/use-clearair-queries";
import {
  evaluatePollutantSeverity,
  getStationPollutantValue,
} from "@/lib/air-quality";
import { formatRelativeMinutes, formatTimestamp } from "@/lib/date-utils";
import { useClearAirStore } from "@/store/use-clearair-store";
import { cn } from "@/lib/utils";
import type { PollutantCode } from "@/types/measurement";

export default function StationComparisonPage() {
  const timeFormat = useClearAirStore((s) => s.settings.timeFormat);

  const [manualIds, setManualIds] = useState<string[] | null>(null);
  const [pollutant, setPollutant] = useState<PollutantCode>("pm25");
  const [stationSearch, setStationSearch] = useState("");

  const stationsQuery = useStationsQuery();
  const allStations = useMemo(
    () => stationsQuery.data ?? [],
    [stationsQuery.data]
  );

  const selectedIds = useMemo(() => {
    const validManual = (manualIds ?? []).filter((id) =>
      allStations.some((s) => s.id === id)
    );
    if (validManual.length > 0) return validManual;
    if (manualIds !== null && manualIds.length === 0) return [];
    const defaults = allStations
      .filter((s) => s.latestPm25 !== null || s.latestPm10 !== null)
      .slice(0, 3)
      .map((s) => s.id);
    if (defaults.length >= 2) return defaults;
    return allStations.slice(0, 3).map((s) => s.id);
  }, [manualIds, allStations]);

  const pickerStations = useMemo(() => {
    const q = stationSearch.trim().toLowerCase();
    const filtered = !q
      ? allStations
      : allStations.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.city.toLowerCase().includes(q) ||
            s.code.toLowerCase().includes(q)
        );
    // Keep selected stations visible at top, then up to 12 stations
    const selectedSet = new Set(selectedIds);
    const pinned = allStations.filter((s) => selectedSet.has(s.id));
    const rest = filtered.filter((s) => !selectedSet.has(s.id));
    return [...pinned, ...rest].slice(0, 12);
  }, [allStations, stationSearch, selectedIds]);

  const comparisonQuery = useStationComparisonQuery(selectedIds, pollutant);
  const comparison = comparisonQuery.data;

  function toggleStation(id: string) {
    const base = selectedIds;
    if (base.includes(id)) {
      setManualIds(base.filter((item) => item !== id));
    } else if (base.length >= 4) {
      setManualIds([...base.slice(1), id]);
    } else {
      setManualIds([...base, id]);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--ca-text)]">
            Station Comparison
          </h1>
          <p className="text-sm text-[var(--ca-text-muted)]">
            Compare two or more monitoring stations on identical pollutants,
            units (µg/m³), and observation freshness
          </p>
        </div>

        <Tabs
          value={pollutant}
          onValueChange={(v) => setPollutant(v as PollutantCode)}
        >
          <TabsList>
            <TabsTrigger value="pm25">Compare PM2.5 (µg/m³)</TabsTrigger>
            <TabsTrigger value="pm10">Compare PM10 (µg/m³)</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <DemoDataBanner />

      <div className="flex items-start gap-3 rounded-xl border border-teal-400/25 bg-teal-500/8 px-4 py-3 text-xs text-teal-100">
        <Scale className="mt-0.5 h-4 w-4 shrink-0 text-teal-300" />
        <div>
          <span className="font-semibold text-teal-300">
            Measurement Parity Enforcement:
          </span>{" "}
          ClearAir AI compares only matching pollutants (
          {pollutant === "pm25" ? "PM2.5" : "PM10"}) in identical units (
          <span className="font-mono">µg/m³</span>). Incompatible pollutants and
          mixed units are never combined on the same chart axis.
        </div>
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Select Stations to Compare (2–4 nodes)</CardTitle>
            <CardDescription>
              Currently selected: {selectedIds.length} of {allStations.length}{" "}
              available stations
            </CardDescription>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ca-text-muted)]" />
            <Input
              value={stationSearch}
              onChange={(e) => setStationSearch(e.target.value)}
              placeholder="Search stations..."
              aria-label="Search stations to compare"
              className="pl-8 h-8 text-xs"
            />
          </div>
        </CardHeader>
        <CardContent>
          {stationsQuery.isLoading ? (
            <LoadingSkeleton rows={2} />
          ) : stationsQuery.isError ? (
            <ErrorState
              title="Unable to load stations for comparison"
              message={
                stationsQuery.error instanceof Error
                  ? stationsQuery.error.message
                  : "Failed to fetch stations."
              }
              onRetry={() => void stationsQuery.refetch()}
            />
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {pickerStations.map((station) => {
                const isSelected = selectedIds.includes(station.id);
                const val = getStationPollutantValue(station, pollutant);
                const channelFreshness =
                  pollutant === "pm25"
                    ? station.pm25Freshness
                    : station.pm10Freshness;

                return (
                  <button
                    key={station.id}
                    type="button"
                    onClick={() => toggleStation(station.id)}
                    className={cn(
                      "flex flex-col justify-between rounded-xl border p-3 text-left transition-all cursor-pointer",
                      isSelected
                        ? "border-cyan-400/60 bg-cyan-500/12"
                        : "border-[var(--ca-border)] bg-[var(--ca-bg-elevated)]/60 hover:border-cyan-400/30"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-[var(--ca-text)]">
                          {station.name}
                        </div>
                        <div className="text-[11px] text-[var(--ca-text-muted)]">
                          {station.city} · {station.code}
                        </div>
                      </div>
                      <span
                        className={cn(
                          "flex h-5 w-5 shrink-0 items-center justify-center rounded-md border",
                          isSelected
                            ? "border-cyan-400 bg-cyan-400 text-slate-950"
                            : "border-[var(--ca-border-strong)]"
                        )}
                      >
                        {isSelected && <Check className="h-3.5 w-3.5" />}
                      </span>
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-[var(--ca-text)]">
                        {val !== null
                          ? `${Number(val.toFixed(1))} µg/m³`
                          : "Unavailable"}
                      </span>
                      <FreshnessBadge freshness={channelFreshness} compact />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {selectedIds.length < 2 ? (
        <EmptyState
          icon={GitCompareArrows}
          title="Select at least 2 monitoring stations"
          description="Choose two or more stations above to compare pollutant concentrations, observation timestamps, and data freshness."
        />
      ) : comparisonQuery.isLoading ? (
        <LoadingSkeleton rows={4} />
      ) : comparisonQuery.isError ? (
        <ErrorState
          title="Comparison query failed"
          message={
            comparisonQuery.error instanceof Error
              ? comparisonQuery.error.message
              : "Failed to compute station comparison."
          }
          onRetry={() => void comparisonQuery.refetch()}
        />
      ) : comparison ? (
        <>
          {comparison.missingCount > 0 && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <span>
                                <strong>Unavailable Readings Detected:</strong>{" "}
                {comparison.missingCount} of the selected stations have an
                unavailable {comparison.pollutant.shortLabel} reading. Missing
                values are highlighted explicitly rather than fabricated.
              </span>
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {comparison.entries.map(({ station, value }) => {
              const channelFreshness =
                pollutant === "pm25"
                  ? station.pm25Freshness
                  : station.pm10Freshness;
              const severity = evaluatePollutantSeverity({
                parameter: pollutant,
                value,
                unit: comparison.unit,
                freshness: channelFreshness,
              });
              const observedTs =
                (pollutant === "pm25"
                  ? station.pm25ObservedAt
                  : station.pm10ObservedAt) ?? station.lastObservedAt;

              return (
                <Card key={station.id}>
                  <CardContent className="space-y-3 p-5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
                          {station.code}
                        </span>
                        <h3 className="text-sm font-bold text-[var(--ca-text)]">
                          {station.name}
                        </h3>
                        <p className="text-xs text-[var(--ca-text-muted)]">
                          {station.city} · {station.environmentType}
                        </p>
                      </div>
                    </div>

                    <div className="rounded-xl border border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] p-3">
                      <div className="text-[11px] text-[var(--ca-text-muted)]">
                        Latest {comparison.pollutant.shortLabel}
                      </div>
                      {value !== null ? (
                        <div className="mt-1 flex items-baseline gap-1.5">
                          <span className="font-mono text-2xl font-bold text-[var(--ca-text)]">
                            {Number(value.toFixed(1))}
                          </span>
                          <span className="text-xs text-[var(--ca-text-muted)]">
                            {comparison.unit}
                          </span>
                        </div>
                      ) : (
                        <div className="mt-1 inline-flex items-center gap-1.5 rounded bg-amber-500/15 px-2 py-1 text-xs font-medium text-amber-300">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Unavailable
                        </div>
                      )}
                      <div
                        className={`mt-1 text-xs font-medium ${severity.textClass}`}
                      >
                        {severity.label}
                      </div>
                    </div>

                    <div className="space-y-2 border-t border-[var(--ca-border)] pt-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-[var(--ca-text-muted)]">
                          Channel Freshness
                        </span>
                        <FreshnessBadge freshness={channelFreshness} compact />
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[var(--ca-text-muted)]">
                          Observed
                        </span>
                        <span className="font-mono text-[11px] text-[var(--ca-text)]">
                          {formatTimestamp(observedTs, timeFormat)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[var(--ca-text-muted)]">Age</span>
                        <span className="text-[11px] text-[var(--ca-text)]">
                          {formatRelativeMinutes(channelFreshness.ageMinutes)}
                        </span>
                      </div>
                    </div>

                    {channelFreshness.status === "fresh" ? (
                      <div className="flex items-center gap-1.5 text-[11px] text-teal-300">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>Within active freshness window</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 text-[11px] text-amber-300">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        <span>
                          Caution: {channelFreshness.label.toLowerCase()}{" "}
                          reading
                        </span>
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <ComparisonChart comparison={comparison} />
        </>
      ) : null}
    </div>
  );
}
