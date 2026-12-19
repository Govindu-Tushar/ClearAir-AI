"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, RadioTower } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { FreshnessBadge } from "@/components/shared/FreshnessBadge";
import { SeverityBadge } from "@/components/shared/SeverityBadge";
import { Badge } from "@/components/ui/badge";
import { evaluatePollutantSeverity } from "@/lib/air-quality";
import { formatTimestamp } from "@/lib/date-utils";
import { useClearAirStore } from "@/store/use-clearair-store";
import type { MonitoringStation } from "@/types/station";

interface StationTableProps {
  stations: MonitoringStation[];
}

export function StationTable({ stations }: StationTableProps) {
  const router = useRouter();
  const dataMode = useClearAirStore((s) => s.dataMode);
  const timeFormat = useClearAirStore((s) => s.settings.timeFormat);
  const setSelectedStationId = useClearAirStore((s) => s.setSelectedStationId);
  const [visibleLimit, setVisibleLimit] = useState(15);

  function openOnMap(station: MonitoringStation) {
    setSelectedStationId(station.id);
    router.push("/map");
  }

  const visibleStations = stations.slice(0, visibleLimit);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <RadioTower className="h-4 w-4 text-teal-400" />
            <CardTitle>Monitoring Stations ({stations.length})</CardTitle>
            <Badge variant={dataMode === "api" ? "teal" : "demo"}>
              {dataMode === "api" ? "OpenAQ v3" : "Demo Nodes"}
            </Badge>
          </div>
          <CardDescription className="mt-1">
            Station telemetry, per-channel freshness, latest observed
            timestamps, and explicit missing channel states
          </CardDescription>
        </div>
        <Link
          href="/map"
          className="inline-flex items-center gap-1 text-xs font-medium text-cyan-300 hover:underline"
        >
          Open Map <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </CardHeader>

      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead>
              <tr className="border-y border-[var(--ca-border)] bg-[var(--ca-bg-elevated)]/70 text-[11px] uppercase tracking-wider text-[var(--ca-text-muted)]">
                <th className="px-5 py-3 font-medium">Station</th>
                <th className="px-4 py-3 font-medium">Location</th>
                <th className="px-4 py-3 font-medium">PM2.5</th>
                <th className="px-4 py-3 font-medium">PM10</th>
                <th className="px-4 py-3 font-medium">Last Observed</th>
                <th className="px-5 py-3 font-medium">Station Freshness</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--ca-border)]">
              {visibleStations.map((station) => {
                const pm25Severity = evaluatePollutantSeverity({
                  parameter: "pm25",
                  value: station.latestPm25,
                  unit: station.unit,
                  freshness: station.pm25Freshness,
                });
                const pm10Severity = evaluatePollutantSeverity({
                  parameter: "pm10",
                  value: station.latestPm10,
                  unit: station.unit,
                  freshness: station.pm10Freshness,
                });

                return (
                  <tr
                    key={station.id}
                    onClick={() => openOnMap(station)}
                    className="transition-colors hover:bg-cyan-500/6 cursor-pointer"
                  >
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-[var(--ca-text)]">
                        {station.name}
                      </div>
                      <div className="text-[11px] text-[var(--ca-text-muted)]">
                        {station.code} · {station.environmentType}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-[var(--ca-text)]">
                      {station.city}
                    </td>
                    <td className="px-4 py-3.5">
                      {station.latestPm25 !== null ? (
                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`h-2 w-2 rounded-full ${pm25Severity.dotColor}`}
                            />
                            <span className="font-mono font-semibold text-[var(--ca-text)]">
                              {station.latestPm25}
                            </span>
                            <span className="text-[10px] text-[var(--ca-text-muted)]">
                              µg/m³
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            <FreshnessBadge
                              freshness={station.pm25Freshness}
                              compact
                            />
                            <SeverityBadge severity={pm25Severity} compact />
                          </div>
                        </div>
                      ) : (
                        <span className="rounded bg-slate-700/40 px-2 py-0.5 text-[11px] text-slate-400">
                          Unavailable
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      {station.latestPm10 !== null ? (
                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`h-2 w-2 rounded-full ${pm10Severity.dotColor}`}
                            />
                            <span className="font-mono font-semibold text-[var(--ca-text)]">
                              {Number(station.latestPm10.toFixed(1))}
                            </span>
                            <span className="text-[10px] text-[var(--ca-text-muted)]">
                              µg/m³
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            <FreshnessBadge
                              freshness={station.pm10Freshness}
                              compact
                            />
                            <SeverityBadge severity={pm10Severity} compact />
                          </div>
                        </div>
                      ) : (
                        <span className="rounded bg-slate-700/40 px-2 py-0.5 text-[11px] text-slate-400">
                          Unavailable
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 font-mono text-[11px] text-[var(--ca-text-muted)]">
                      {formatTimestamp(station.lastObservedAt, timeFormat)}
                    </td>
                    <td className="px-5 py-3.5">
                      <FreshnessBadge freshness={station.freshness} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {stations.length > visibleLimit && (
          <div className="flex items-center justify-between border-t border-[var(--ca-border)] px-5 py-3 text-xs text-[var(--ca-text-muted)]">
            <span>
              Showing {visibleStations.length} of {stations.length} stations
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setVisibleLimit((v) => v + 25)}
            >
              Show More Stations
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
