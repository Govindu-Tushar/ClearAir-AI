"use client";

import { CircleMarker, Popup, Tooltip } from "react-leaflet";
import { FreshnessBadge } from "@/components/shared/FreshnessBadge";
import { SeverityBadge } from "@/components/shared/SeverityBadge";
import {
  evaluatePollutantSeverity,
  formatRelativeMinutes,
  formatTimestamp,
  getStationPollutantValue,
} from "@/lib/air-quality";
import type { MonitoringStation, PollutantType } from "@/types/air-quality";

interface StationMarkerProps {
  station: MonitoringStation;
  pollutant: PollutantType;
  isSelected: boolean;
  onSelect: (station: MonitoringStation) => void;
  timeFormat: "12h" | "24h";
}

export function StationMarker({
  station,
  pollutant,
  isSelected,
  onSelect,
  timeFormat,
}: StationMarkerProps) {
  const value = getStationPollutantValue(station, pollutant);
  const channelFreshness =
    pollutant === "pm25" ? station.pm25Freshness : station.pm10Freshness;
  const severity = evaluatePollutantSeverity({
    parameter: pollutant,
    value,
    unit: station.unit,
    freshness: channelFreshness,
  });

  const isNotCurrent = !channelFreshness.isCurrent;
  const pollutantLabel = pollutant === "pm25" ? "PM2.5" : "PM10";

  return (
    <CircleMarker
      center={[station.coordinates.lat, station.coordinates.lng]}
      radius={isSelected ? 14 : 10}
      pathOptions={{
        color: isSelected ? "#ffffff" : severity.markerHex,
        weight: isSelected ? 3 : 2,
        opacity: isNotCurrent ? 0.65 : 1,
        fillColor: severity.markerHex,
        fillOpacity: isNotCurrent ? 0.25 : 0.6,
        dashArray: isNotCurrent ? "4 3" : undefined,
      }}
      eventHandlers={{
        click: () => onSelect(station),
      }}
    >
      <Tooltip direction="top" offset={[0, -8]}>
        <div className="text-xs font-medium">
          {station.name}:{" "}
          {value !== null
            ? `${value} µg/m³`
            : `${pollutantLabel} Unavailable`}{" "}
          ({channelFreshness.label})
        </div>
      </Tooltip>

      <Popup className="clearair-leaflet-popup" minWidth={250}>
        <div className="space-y-2 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
                {station.isSimulated ? "Demo Station" : "OpenAQ Station"} ·{" "}
                {station.code}
              </div>
              <div className="text-sm font-semibold text-slate-100">
                {station.name}
              </div>
              <div className="text-[11px] text-slate-400">
                {station.city} · {station.environmentType}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-700/60 bg-slate-900/70 p-2">
            <div className="space-y-1">
              <div className="text-[10px] text-slate-400">PM2.5</div>
              <div className="font-mono text-sm font-bold text-slate-100">
                {station.latestPm25 !== null
                  ? `${station.latestPm25} µg/m³`
                  : "Unavailable"}
              </div>
              <FreshnessBadge freshness={station.pm25Freshness} compact />
            </div>
            <div className="space-y-1">
              <div className="text-[10px] text-slate-400">PM10</div>
              <div className="font-mono text-sm font-bold text-slate-100">
                {station.latestPm10 !== null
                  ? `${Number(station.latestPm10.toFixed(1))} µg/m³`
                  : "Unavailable"}
              </div>
              <FreshnessBadge freshness={station.pm10Freshness} compact />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <SeverityBadge severity={severity} compact />
            <span className="font-mono text-[10px] text-slate-400">
              {formatTimestamp(station.lastObservedAt, timeFormat)}
            </span>
          </div>

          {isNotCurrent && (
            <p className="rounded bg-amber-500/15 px-2 py-1 text-[10px] text-amber-200">
              {pollutantLabel} is {channelFreshness.label.toLowerCase()} (
              {formatRelativeMinutes(channelFreshness.ageMinutes)}). Never
              treat old readings as live.
            </p>
          )}
        </div>
      </Popup>
    </CircleMarker>
  );
}
