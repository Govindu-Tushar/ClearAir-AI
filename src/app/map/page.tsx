"use client";

import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import { MapPin, Search } from "lucide-react";
import { StationDetailsPanel } from "@/components/map/StationDetailsPanel";
import { DemoDataBanner } from "@/components/shared/DemoDataBanner";
import { EmptyState } from "@/components/shared/EmptyState";
import { ErrorState } from "@/components/shared/ErrorState";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useStationDetailQuery,
  useStationsQuery,
} from "@/hooks/use-clearair-queries";
import { hasValidCoordinates } from "@/lib/openaq-adapter";
import { useClearAirStore } from "@/store/use-clearair-store";
import type { PollutantCode } from "@/types/measurement";

const DynamicAirQualityMap = dynamic(
  () =>
    import("@/components/map/AirQualityMap").then((m) => m.AirQualityMap),
  {
    ssr: false,
    loading: () => (
      <div className="h-[500px] rounded-xl border border-[var(--ca-border)] bg-[var(--ca-surface)] p-6">
        <LoadingSkeleton rows={6} />
      </div>
    ),
  }
);

type FreshnessFilter = "all" | "current" | "stale";

export default function LiveAirMapPage() {
  const dataMode = useClearAirStore((s) => s.dataMode);
  const selectedCity = useClearAirStore((s) => s.selectedCity);
  const selectedStationId = useClearAirStore((s) => s.selectedStationId);
  const setSelectedStationId = useClearAirStore((s) => s.setSelectedStationId);
  const timeFormat = useClearAirStore((s) => s.settings.timeFormat);

  const stationsQuery = useStationsQuery(selectedCity);

  const [pollutant, setPollutant] = useState<PollutantCode>("pm25");
  const [searchTerm, setSearchTerm] = useState("");
  const [freshnessFilter, setFreshnessFilter] =
    useState<FreshnessFilter>("all");

  const allCityStations = useMemo(
    () =>
      (stationsQuery.data ?? []).filter((s) =>
        hasValidCoordinates(s.coordinates)
      ),
    [stationsQuery.data]
  );

  const filteredStations = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return allCityStations.filter((station) => {
      const matchesSearch =
        !q ||
        station.name.toLowerCase().includes(q) ||
        station.city.toLowerCase().includes(q) ||
        station.code.toLowerCase().includes(q);
      const matchesFreshness =
        freshnessFilter === "all"
          ? true
          : freshnessFilter === "current"
            ? station.freshness.status === "fresh" ||
              station.freshness.status === "delayed"
            : station.freshness.status === "stale" ||
              station.freshness.status === "unavailable";
      return matchesSearch && matchesFreshness;
    });
  }, [allCityStations, searchTerm, freshnessFilter]);

  const baseActiveStation =
    filteredStations.find((s) => s.id === selectedStationId) ??
    filteredStations[0];

  const stationDetailQuery = useStationDetailQuery(baseActiveStation?.id);
  const activeStation = stationDetailQuery.data ?? baseActiveStation;

  const syncedFilteredStations = useMemo(() => {
    const detail = stationDetailQuery.data;
    if (!detail) return filteredStations;
    return filteredStations.map((st) => (st.id === detail.id ? detail : st));
  }, [filteredStations, stationDetailQuery.data]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--ca-text)]">
              Air Quality Map
            </h1>
            <Badge variant={dataMode === "api" ? "teal" : "demo"}>
              {dataMode === "api" ? "OpenAQ India" : "Demo Stations"}
            </Badge>
          </div>
          <p className="text-sm text-[var(--ca-text-muted)]">
            Interactive spatial view with OpenStreetMap tiles, pollutant filters,
            and per-channel telemetry freshness ({allCityStations.length} stations
            with valid coordinates)
          </p>
        </div>
      </div>

      <DemoDataBanner contextNote="Map markers display simulated demonstration stations. Stale or unavailable nodes are explicitly marked outdated and never labeled live." />

      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="relative min-w-[220px] flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ca-text-muted)]" />
            <Input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter map stations by name, city, or OpenAQ ID..."
              aria-label="Filter map stations"
              className="pl-9"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Tabs
              value={pollutant}
              onValueChange={(v) => setPollutant(v as PollutantCode)}
            >
              <TabsList>
                <TabsTrigger value="pm25">PM2.5 (µg/m³)</TabsTrigger>
                <TabsTrigger value="pm10">PM10 (µg/m³)</TabsTrigger>
              </TabsList>
            </Tabs>

            <Tabs
              value={freshnessFilter}
              onValueChange={(v) => setFreshnessFilter(v as FreshnessFilter)}
            >
              <TabsList>
                <TabsTrigger value="all">
                  All ({allCityStations.length})
                </TabsTrigger>
                <TabsTrigger value="current">Live / Delayed</TabsTrigger>
                <TabsTrigger value="stale">Stale / Unavailable</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </CardContent>
      </Card>

      {stationsQuery.isError ? (
        <ErrorState
          title="Unable to load spatial stations"
          message={
            stationsQuery.error instanceof Error
              ? stationsQuery.error.message
              : "Failed to load map stations."
          }
          onRetry={() => void stationsQuery.refetch()}
        />
      ) : stationsQuery.isLoading ? (
        <div className="h-[500px] rounded-xl border border-[var(--ca-border)] bg-[var(--ca-surface)] p-6">
          <LoadingSkeleton rows={6} />
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            {filteredStations.length === 0 ? (
              <EmptyState
                icon={MapPin}
                title="No matching stations"
                description="Adjust your station search query or freshness filter to view stations on the map."
                actionLabel="Reset filters"
                onAction={() => {
                  setSearchTerm("");
                  setFreshnessFilter("all");
                }}
              />
            ) : (
              <DynamicAirQualityMap
                stations={syncedFilteredStations}
                selectedStation={activeStation}
                pollutant={pollutant}
                onSelectStation={(station) => setSelectedStationId(station.id)}
                timeFormat={timeFormat}
              />
            )}
          </div>

          <StationDetailsPanel
            activeStation={activeStation}
            filteredStations={syncedFilteredStations}
            pollutant={pollutant}
            timeFormat={timeFormat}
            isRefreshingDetail={stationDetailQuery.isFetching}
            onSelectStation={setSelectedStationId}
          />
        </div>
      )}
    </div>
  );
}
