"use client";

import { useEffect } from "react";
import { MapContainer, TileLayer, useMap } from "react-leaflet";
import { Minus, Plus, LocateFixed } from "lucide-react";
import { StationMarker } from "@/components/map/StationMarker";
import { hasValidCoordinates } from "@/lib/openaq-adapter";
import type { MonitoringStation, PollutantType } from "@/types/air-quality";
import "leaflet/dist/leaflet.css";

interface AirQualityMapProps {
  stations: MonitoringStation[];
  selectedStation: MonitoringStation | undefined;
  pollutant: PollutantType;
  onSelectStation: (station: MonitoringStation) => void;
  timeFormat: "12h" | "24h";
}

const DEFAULT_CENTER: [number, number] = [21.5, 78.9];
const DEFAULT_ZOOM = 5;

function MapController({
  selectedStation,
}: {
  selectedStation: MonitoringStation | undefined;
}) {
  const map = useMap();

  useEffect(() => {
    if (selectedStation && hasValidCoordinates(selectedStation.coordinates)) {
      map.flyTo(
        [selectedStation.coordinates.lat, selectedStation.coordinates.lng],
        Math.max(map.getZoom(), 9),
        { duration: 0.6 }
      );
    }
  }, [map, selectedStation]);

  return (
    <div className="absolute right-3 top-3 z-[400] flex flex-col gap-1.5">
      <button
        type="button"
        onClick={() => map.zoomIn()}
        aria-label="Zoom in"
        className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--ca-border-strong)] bg-[var(--ca-bg-elevated)]/95 text-[var(--ca-text)] shadow-lg hover:border-cyan-400 hover:text-cyan-300 cursor-pointer"
      >
        <Plus className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => map.zoomOut()}
        aria-label="Zoom out"
        className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--ca-border-strong)] bg-[var(--ca-bg-elevated)]/95 text-[var(--ca-text)] shadow-lg hover:border-cyan-400 hover:text-cyan-300 cursor-pointer"
      >
        <Minus className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => map.setView(DEFAULT_CENTER, DEFAULT_ZOOM)}
        aria-label="Reset map view"
        title="Reset network view"
        className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--ca-border-strong)] bg-[var(--ca-bg-elevated)]/95 text-[var(--ca-text)] shadow-lg hover:border-cyan-400 hover:text-cyan-300 cursor-pointer"
      >
        <LocateFixed className="h-4 w-4" />
      </button>
    </div>
  );
}

export function AirQualityMap({
  stations,
  selectedStation,
  pollutant,
  onSelectStation,
  timeFormat,
}: AirQualityMapProps) {
  const validStations = stations.filter((s) =>
    hasValidCoordinates(s.coordinates)
  );

  return (
    <div className="relative h-[500px] w-full overflow-hidden rounded-xl border border-[var(--ca-border)]">
      <MapContainer
        center={DEFAULT_CENTER}
        zoom={DEFAULT_ZOOM}
        zoomControl={false}
        preferCanvas
        className="h-full w-full"
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        {validStations.map((station) => (
          <StationMarker
            key={station.id}
            station={station}
            pollutant={pollutant}
            isSelected={selectedStation?.id === station.id}
            onSelect={onSelectStation}
            timeFormat={timeFormat}
          />
        ))}

        <MapController selectedStation={selectedStation} />
      </MapContainer>

      <div className="pointer-events-auto absolute bottom-3 left-3 z-[400] max-w-xs rounded-xl border border-[var(--ca-border-strong)] bg-[var(--ca-bg-elevated)]/95 p-3 text-[11px] shadow-xl backdrop-blur-sm">
        <div className="font-semibold text-[var(--ca-text)]">
          Station Legend ({pollutant === "pm25" ? "PM2.5" : "PM10"})
        </div>
        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[var(--ca-text-muted)]">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-teal-400" />
            Low Burden
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-cyan-400" />
            Moderate
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
            Elevated
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-400" />
            High
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-slate-400" />
            Missing Data
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border border-dashed border-amber-300 bg-transparent" />
            Stale / Delayed
          </span>
        </div>
      </div>
    </div>
  );
}
