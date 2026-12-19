"use client";

import Link from "next/link";
import {
  AlertTriangle,
  BarChart3,
  Database,
  GitCompareArrows,
  ShieldAlert,
} from "lucide-react";
import { FreshnessBadge } from "@/components/shared/FreshnessBadge";
import { SeverityBadge } from "@/components/shared/SeverityBadge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { evaluatePollutantSeverity } from "@/lib/air-quality";
import { formatRelativeMinutes, formatTimestamp } from "@/lib/date-utils";
import type { FreshnessEvaluation, PollutantCode } from "@/types/measurement";
import type { StationWithFreshness } from "@/types/station";

interface StationDetailsPanelProps {
  activeStation: StationWithFreshness | undefined;
  filteredStations: StationWithFreshness[];
  pollutant: PollutantCode;
  timeFormat: "12h" | "24h";
  isRefreshingDetail: boolean;
  onSelectStation: (stationId: string) => void;
}

function PollutantChannelCard({
  label,
  parameter,
  value,
  unit,
  observedAt,
  freshness,
  timeFormat,
}: {
  label: string;
  parameter: string;
  value: number | null;
  unit: string;
  observedAt: string | null | undefined;
  freshness: FreshnessEvaluation;
  timeFormat: "12h" | "24h";
}) {
  const severity = evaluatePollutantSeverity({
    parameter,
    value,
    unit,
    freshness,
  });

  const isStaleOrUnavailable =
    freshness.status === "stale" || freshness.status === "unavailable";

  return (
    <div className="rounded-lg border border-[var(--ca-border)] bg-[var(--ca-surface)] p-3 space-y-2">
      <div className="flex items-center justify-between gap-1 text-[11px] text-[var(--ca-text-muted)]">
        <span className="font-semibold text-[var(--ca-text)]">{label}</span>
        <FreshnessBadge freshness={freshness} compact />
      </div>

      <div className="font-mono text-lg font-bold text-[var(--ca-text)]">
        {value !== null ? (
          <>
            {value}
            <span className="ml-1 text-[11px] font-normal text-[var(--ca-text-muted)]">
              {unit}
            </span>
          </>
        ) : (
          <span className="text-sm font-medium text-slate-400">Unavailable</span>
        )}
      </div>

      <div>
        <SeverityBadge severity={severity} compact />
      </div>

      <div className="border-t border-[var(--ca-border)] pt-1.5 text-[10px] text-[var(--ca-text-muted)] space-y-0.5">
        <div className="flex items-center justify-between gap-1">
          <span>Observed:</span>
          <span className="font-mono text-[var(--ca-text)]">
            {observedAt ? formatTimestamp(observedAt, timeFormat) : "Unavailable"}
          </span>
        </div>
        <div className="flex items-center justify-between gap-1">
          <span>Age:</span>
          <span>{formatRelativeMinutes(freshness.ageMinutes)}</span>
        </div>
      </div>

      {isStaleOrUnavailable ? (
        <p className="rounded bg-amber-500/10 px-2 py-1 text-[10px] leading-snug text-amber-200">
          {severity.explanation}
        </p>
      ) : (
        <p className="text-[10px] leading-snug text-[var(--ca-text-muted)]">
          {severity.standardNote}
        </p>
      )}
    </div>
  );
}

export function StationDetailsPanel({
  activeStation,
  filteredStations,
  pollutant,
  timeFormat,
  isRefreshingDetail,
  onSelectStation,
}: StationDetailsPanelProps) {
  const activePollutantSeverity = activeStation
    ? evaluatePollutantSeverity({
        parameter: pollutant,
        value:
          pollutant === "pm25"
            ? activeStation.latestPm25
            : activeStation.latestPm10,
        unit: activeStation.unit,
        freshness:
          pollutant === "pm25"
            ? activeStation.pm25Freshness
            : activeStation.pm10Freshness,
      })
    : null;

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <CardTitle>Station Details</CardTitle>
        <CardDescription>
          Independent data freshness and pollutant-specific severity
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1 space-y-4">
        {activeStation ? (
          <>
            <div className="rounded-xl border border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
                    {activeStation.code} ·{" "}
                    {activeStation.isSimulated
                      ? "DEMO STATION"
                      : "OPENAQ STATION"}
                  </span>
                  <h2 className="mt-0.5 text-base font-bold text-[var(--ca-text)]">
                    {activeStation.name}
                  </h2>
                  <p className="text-xs text-[var(--ca-text-muted)]">
                    {activeStation.city}, {activeStation.region} ·{" "}
                    {activeStation.coordinates.lat.toFixed(4)},{" "}
                    {activeStation.coordinates.lng.toFixed(4)}
                  </p>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <FreshnessBadge freshness={activeStation.freshness} />
                {activePollutantSeverity && (
                  <SeverityBadge severity={activePollutantSeverity} />
                )}
                {isRefreshingDetail && (
                  <span className="text-[10px] text-cyan-300">
                    Refreshing latest sensors...
                  </span>
                )}
              </div>

              {(activeStation.freshness.status === "stale" ||
                activeStation.freshness.status === "unavailable") && (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 p-2.5 text-xs text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                  <span>
                    {activeStation.freshness.description} Never classify stale
                    or unavailable readings as current air quality.
                  </span>
                </div>
              )}

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <PollutantChannelCard
                  label="PM2.5"
                  parameter="pm25"
                  value={activeStation.latestPm25}
                  unit={activeStation.unit}
                  observedAt={
                    activeStation.pm25ObservedAt ?? activeStation.lastObservedAt
                  }
                  freshness={activeStation.pm25Freshness}
                  timeFormat={timeFormat}
                />

                <PollutantChannelCard
                  label="PM10"
                  parameter="pm10"
                  value={activeStation.latestPm10}
                  unit={activeStation.unit}
                  observedAt={
                    activeStation.pm10ObservedAt ?? activeStation.lastObservedAt
                  }
                  freshness={activeStation.pm10Freshness}
                  timeFormat={timeFormat}
                />
              </div>

              {activeStation.latestMeasurementsWithFreshness &&
                activeStation.latestMeasurementsWithFreshness.length > 0 && (
                  <div className="mt-3 space-y-1.5 border-t border-[var(--ca-border)] pt-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--ca-text-muted)]">
                      All Available Sensor Readings (Original Values &amp; Units)
                    </div>
                    <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                      {activeStation.latestMeasurementsWithFreshness.map((m) => {
                        const paramName = m.originalParameter ?? m.pollutant;
                        const nativeUnit = m.originalUnit ?? m.unit;
                        const sensorSeverity = evaluatePollutantSeverity({
                          parameter: paramName,
                          value: m.value,
                          unit: nativeUnit,
                          freshness: m.freshness,
                        });
                        const isSensorOutdated =
                          m.freshness.status === "stale" ||
                          m.freshness.status === "unavailable";

                        return (
                          <div
                            key={m.id}
                            className="rounded-lg border border-[var(--ca-border)] bg-[var(--ca-surface)] p-2 space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-medium text-[var(--ca-text)]">
                                {paramName}:{" "}
                                {m.value !== null
                                  ? `${m.value} ${nativeUnit}`
                                  : "Unavailable"}
                              </span>
                              <div className="flex items-center gap-1">
                                <FreshnessBadge
                                  freshness={m.freshness}
                                  compact
                                />
                                <SeverityBadge
                                  severity={sensorSeverity}
                                  compact
                                />
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--ca-text-muted)]">
                              <span className="font-mono">
                                {formatTimestamp(m.observedAt, timeFormat)} (
                                {formatRelativeMinutes(m.freshness.ageMinutes)})
                              </span>
                              {m.openaqSensorId && (
                                <span className="font-mono">
                                  Sensor #{m.openaqSensorId}
                                </span>
                              )}
                            </div>

                            {isSensorOutdated && (
                              <p className="text-[10px] text-amber-200">
                                {sensorSeverity.explanation}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

              <div className="mt-3 space-y-1.5 border-t border-[var(--ca-border)] pt-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--ca-text-muted)]">
                    Station Last Observed:
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ca-text)]">
                    {formatTimestamp(activeStation.lastObservedAt, timeFormat)}{" "}
                    ({formatRelativeMinutes(activeStation.freshness.ageMinutes)})
                  </span>
                </div>

                {/* Source Attribution */}
                <div className="rounded-lg border border-[var(--ca-border)] bg-[var(--ca-surface)] p-2.5 text-[11px] space-y-1">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--ca-text)]">
                    <Database className="h-3.5 w-3.5 text-cyan-400" />
                    <span>Source Attribution</span>
                  </div>
                  <div className="grid grid-cols-1 gap-0.5 text-[var(--ca-text-muted)]">
                    <div>
                      Origin:{" "}
                      <span className="text-[var(--ca-text)]">
                        {activeStation.isSimulated
                          ? "ClearAir Demo Dataset (Simulated)"
                          : "OpenAQ v3 Network"}
                      </span>
                      {activeStation.openaqLocationId && (
                        <span className="ml-1 font-mono text-cyan-300">
                          (Location #{activeStation.openaqLocationId})
                        </span>
                      )}
                    </div>
                    {activeStation.attribution?.providerName && (
                      <div>
                        Provider:{" "}
                        <span className="text-[var(--ca-text)]">
                          {activeStation.attribution.providerName}
                        </span>
                      </div>
                    )}
                    {activeStation.attribution?.ownerName && (
                      <div>
                        Station Owner:{" "}
                        <span className="text-[var(--ca-text)]">
                          {activeStation.attribution.ownerName}
                        </span>
                      </div>
                    )}
                    {activeStation.attribution?.license && (
                      <div>
                        License:{" "}
                        <span className="text-[var(--ca-text)]">
                          {activeStation.attribution.license}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {activeStation.telemetryNote && (
                <div className="mt-3 flex items-start gap-2 border-t border-[var(--ca-border)] pt-2.5 text-[11px] text-[var(--ca-text-muted)]">
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
                  <span>{activeStation.telemetryNote}</span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Button asChild size="sm" variant="secondary">
                <Link href="/compare">
                  <GitCompareArrows className="h-3.5 w-3.5" />
                  Compare
                </Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link href="/analytics">
                  <BarChart3 className="h-3.5 w-3.5" />
                  Analytics
                </Link>
              </Button>
            </div>

            <div className="space-y-1.5 pt-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ca-text-muted)]">
                Stations in View ({filteredStations.length})
              </div>
              <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                {filteredStations.slice(0, 60).map((st) => {
                  const rowStation =
                    st.id === activeStation.id ? activeStation : st;
                  return (
                    <button
                      key={rowStation.id}
                      type="button"
                      onClick={() => onSelectStation(rowStation.id)}
                      className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                        rowStation.id === activeStation.id
                          ? "border-cyan-400/50 bg-cyan-500/12 text-[var(--ca-text)]"
                          : "border-transparent bg-[var(--ca-bg-elevated)]/60 text-[var(--ca-text-muted)] hover:border-[var(--ca-border)] hover:text-[var(--ca-text)]"
                      }`}
                    >
                      <span className="truncate font-medium">
                        {rowStation.name}
                      </span>
                      <FreshnessBadge
                        freshness={rowStation.freshness}
                        compact
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <p className="text-xs text-[var(--ca-text-muted)]">
            Select a station to inspect details.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
