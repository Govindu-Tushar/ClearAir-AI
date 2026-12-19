"use client";

import { useState, useMemo, useRef, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Bell,
  MapPin,
  Menu,
  Search,
  User,
  Wind,
  Radio,
  AlertTriangle,
  CheckCircle2,
  Settings,
  FlaskConical,
  RefreshCw,
  Globe2,
} from "lucide-react";
import {
  useAlertsQuery,
  useCitiesQuery,
  useStationsQuery,
} from "@/hooks/use-clearair-queries";
import { openaqClientLayer } from "@/services/openaq-client.service";
import {
  mergeAlertAcknowledgements,
  useClearAirStore,
} from "@/store/use-clearair-store";
import { FreshnessBadge } from "@/components/shared/FreshnessBadge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { formatRelativeMinutes } from "@/lib/date-utils";

export function Header() {
  const router = useRouter();
  const dataMode = useClearAirStore((s) => s.dataMode);
  const selectedCity = useClearAirStore((s) => s.selectedCity);
  const setSelectedCity = useClearAirStore((s) => s.setSelectedCity);
  const setSelectedStationId = useClearAirStore((s) => s.setSelectedStationId);
  const setMobileNavOpen = useClearAirStore((s) => s.setMobileNavOpen);
  const acknowledgedAlertIds = useClearAirStore((s) => s.acknowledgedAlertIds);
  const acknowledgeAlert = useClearAirStore((s) => s.acknowledgeAlert);

  const citiesQuery = useCitiesQuery();
  const allStationsQuery = useStationsQuery();
  const scopedStationsQuery = useStationsQuery(selectedCity);
  const alertsQuery = useAlertsQuery();

  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const searchRef = useRef<HTMLDivElement>(null);
  const alertsRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
      if (alertsRef.current && !alertsRef.current.contains(e.target as Node)) {
        setAlertsOpen(false);
      }
      if (
        profileRef.current &&
        !profileRef.current.contains(e.target as Node)
      ) {
        setProfileOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  const cities = citiesQuery.data ?? ["All Cities"];
  const allStations = useMemo(
    () => allStationsQuery.data ?? [],
    [allStationsQuery.data]
  );
  const scopedStations = scopedStationsQuery.data ?? [];

  const freshCount = scopedStations.filter(
    (s) => s.freshness.status === "fresh"
  ).length;
  const delayedOrStaleCount = scopedStations.filter(
    (s) => s.freshness.status !== "fresh"
  ).length;

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return allStations.slice(0, 5);
    return allStations.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.city.toLowerCase().includes(q) ||
        s.code.toLowerCase().includes(q) ||
        s.environmentType.toLowerCase().includes(q)
    );
  }, [allStations, searchQuery]);

  const mergedAlerts = useMemo(
    () =>
      mergeAlertAcknowledgements(
        alertsQuery.data ?? [],
        acknowledgedAlertIds
      ),
    [alertsQuery.data, acknowledgedAlertIds]
  );
  const activeAlerts = mergedAlerts.filter((a) => !a.acknowledged);

  function handleSelectStation(stationId: string, city: string) {
    setSelectedStationId(stationId);
    setSelectedCity(city);
    setSearchOpen(false);
    setSearchQuery("");
    router.push("/map");
  }

  function handleRefreshAll() {
    openaqClientLayer.clearCache();
    void scopedStationsQuery.refetch();
    void alertsQuery.refetch();
  }

  return (
    <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center justify-between gap-3 border-b border-[var(--ca-border)] bg-[var(--ca-bg-elevated)]/95 px-4 backdrop-blur-sm sm:px-6">
      {/* Left: Mobile menu + Brand + City Selector */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          aria-label="Open navigation menu"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--ca-border)] text-[var(--ca-text-muted)] hover:text-cyan-300 lg:hidden cursor-pointer"
        >
          <Menu className="h-5 w-5" />
        </button>

        <Link href="/" className="flex items-center gap-2 lg:hidden">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-cyan-400 to-teal-500 text-slate-950">
            <Wind className="h-4 w-4" />
          </div>
          <span className="text-sm font-bold tracking-wider text-[var(--ca-text)]">
            CLEARAIR AI
          </span>
        </Link>

        {/* Location Selector */}
        <div className="hidden items-center gap-2 sm:flex">
          <MapPin className="h-4 w-4 text-cyan-400" />
          <Select value={selectedCity} onValueChange={setSelectedCity}>
            <SelectTrigger
              aria-label="Select monitoring city"
              className="w-[155px] h-8 text-xs"
            >
              <SelectValue placeholder="Select location" />
            </SelectTrigger>
            <SelectContent>
              {cities.map((city) => (
                <SelectItem key={city} value={city}>
                  {city}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {dataMode === "demo" ? (
          <span className="hidden items-center gap-1 rounded-full border border-cyan-400/30 bg-cyan-950/60 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-cyan-200 md:inline-flex">
            <FlaskConical className="h-3 w-3 text-cyan-300" />
            DEMO MODE
          </span>
        ) : (
          <span className="hidden items-center gap-1 rounded-full border border-teal-400/30 bg-teal-950/60 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-teal-200 md:inline-flex">
            <Globe2 className="h-3 w-3 text-teal-300" />
            LIVE OPENAQ
          </span>
        )}
      </div>

      {/* Center: Station Search */}
      <div ref={searchRef} className="relative hidden flex-1 max-w-md md:block">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ca-text-muted)]" />
          <input
            type="search"
            value={searchQuery}
            onFocus={() => setSearchOpen(true)}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSearchOpen(true);
            }}
            placeholder="Search stations by name, city, or ID..."
            aria-label="Search monitoring stations"
            className="h-8 w-full rounded-lg border border-[var(--ca-border)] bg-[var(--ca-surface)] pl-8 pr-3 text-xs text-[var(--ca-text)] placeholder:text-[var(--ca-text-muted)] focus:outline-none focus:ring-2 focus:ring-cyan-400/50"
          />
        </div>

        {searchOpen && (
          <div className="absolute left-0 right-0 top-10 z-50 rounded-xl border border-[var(--ca-border-strong)] bg-[var(--ca-bg-elevated)] p-1.5 shadow-2xl">
            <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--ca-text-muted)]">
              {dataMode === "demo" ? "Demo" : "OpenAQ"} Stations (
              {searchResults.length})
            </div>
            {allStationsQuery.isLoading ? (
              <p className="px-3 py-4 text-center text-xs text-[var(--ca-text-muted)]">
                Loading stations...
              </p>
            ) : allStationsQuery.isError ? (
              <p className="px-3 py-4 text-center text-xs text-rose-300">
                Failed to load stations.
              </p>
            ) : searchResults.length === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-[var(--ca-text-muted)]">
                No matching stations found.
              </p>
            ) : (
                <ul className="max-h-64 overflow-y-auto">
                {searchResults.slice(0, 20).map((station) => (
                  <li key={station.id}>
                    <button
                      type="button"
                      onClick={() =>
                        handleSelectStation(station.id, station.city)
                      }
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-cyan-500/10 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-[var(--ca-text)]">
                          {station.name}
                        </div>
                        <div className="text-[11px] text-[var(--ca-text-muted)]">
                          {station.city} · {station.code} · PM2.5:{" "}
                          {station.latestPm25 !== null
                            ? `${station.latestPm25} µg/m³`
                            : "Missing"}
                        </div>
                      </div>
                      <FreshnessBadge freshness={station.freshness} compact />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Right: Freshness indicator + Refetch + Notifications + User Profile */}
      <div className="flex items-center gap-2 sm:gap-2.5">
        <div
          title="Observation freshness breakdown for active location filter"
          className="hidden items-center gap-2 rounded-lg border border-[var(--ca-border)] bg-[var(--ca-surface)] px-2.5 py-1 text-[11px] xl:flex"
        >
          <Radio className="h-3.5 w-3.5 text-teal-400" />
          <span className="text-[var(--ca-text-muted)]">
            {dataMode === "demo" ? "Demo Feed:" : "OpenAQ Feed:"}
          </span>
          {scopedStationsQuery.isLoading ? (
            <span className="text-[var(--ca-text-muted)]">Loading...</span>
          ) : scopedStationsQuery.isError ? (
            <span className="text-rose-300">Unavailable</span>
          ) : (
            <>
              <span className="font-medium text-teal-300">
                {freshCount} fresh
              </span>
              {delayedOrStaleCount > 0 && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="font-medium text-amber-300">
                    {delayedOrStaleCount} delayed/stale
                  </span>
                </>
              )}
            </>
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Refresh telemetry data"
          title="Refresh telemetry queries"
          onClick={handleRefreshAll}
          className="border border-[var(--ca-border)] bg-[var(--ca-surface)]"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${
              scopedStationsQuery.isFetching || alertsQuery.isFetching
                ? "animate-spin text-cyan-300"
                : ""
            }`}
          />
        </Button>

        {/* Notifications popover */}
        <div ref={alertsRef} className="relative">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Toggle notifications"
            onClick={() => setAlertsOpen((v) => !v)}
            className="relative border border-[var(--ca-border)] bg-[var(--ca-surface)]"
          >
            <Bell className="h-4 w-4" />
            {activeAlerts.length > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 font-mono text-[10px] font-bold text-slate-950">
                {activeAlerts.length}
              </span>
            )}
          </Button>

          {alertsOpen && (
            <div className="absolute right-0 top-11 z-50 w-80 rounded-xl border border-[var(--ca-border-strong)] bg-[var(--ca-bg-elevated)] p-3 shadow-2xl">
              <div className="flex items-center justify-between border-b border-[var(--ca-border)] pb-2">
                <span className="text-xs font-semibold text-[var(--ca-text)]">
                  Alerts ({activeAlerts.length} active)
                </span>
                <Link
                  href="/alerts"
                  onClick={() => setAlertsOpen(false)}
                  className="text-[11px] font-medium text-cyan-300 hover:underline"
                >
                  View all
                </Link>
              </div>
              <div className="mt-2 max-h-64 space-y-2 overflow-y-auto">
                {alertsQuery.isLoading ? (
                  <p className="py-4 text-center text-xs text-[var(--ca-text-muted)]">
                    Loading alerts...
                  </p>
                ) : alertsQuery.isError ? (
                  <p className="py-4 text-center text-xs text-rose-300">
                    Unable to load alerts.
                  </p>
                ) : activeAlerts.length === 0 ? (
                  <div className="flex items-center gap-2 py-4 text-xs text-[var(--ca-text-muted)] justify-center">
                    <CheckCircle2 className="h-4 w-4 text-teal-400" />
                    <span>All alerts acknowledged.</span>
                  </div>
                ) : (
                  activeAlerts.map((alert) => (
                    <div
                      key={alert.id}
                      className="rounded-lg border border-[var(--ca-border)] bg-[var(--ca-surface)] p-2.5 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-medium text-[var(--ca-text)]">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                          <span>{alert.title}</span>
                        </div>
                      </div>
                      <p className="mt-1 text-[11px] text-[var(--ca-text-muted)]">
                        {alert.stationName} ·{" "}
                        {alert.delayMinutes
                          ? formatRelativeMinutes(alert.delayMinutes)
                          : alert.city}
                      </p>
                      <button
                        type="button"
                        onClick={() => acknowledgeAlert(alert.id)}
                        className="mt-1.5 text-[11px] font-medium text-cyan-300 hover:underline cursor-pointer"
                      >
                        Acknowledge
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* User profile placeholder */}
        <div ref={profileRef} className="relative">
          <button
            type="button"
            onClick={() => setProfileOpen((v) => !v)}
            aria-label="User profile menu"
            className="flex items-center gap-2 rounded-lg border border-[var(--ca-border)] bg-[var(--ca-surface)] px-2.5 py-1.5 text-xs hover:border-cyan-400/40 cursor-pointer"
          >
            <div className="flex h-6 w-6 items-center justify-center rounded-full bg-cyan-500/20 text-cyan-300">
              <User className="h-3.5 w-3.5" />
            </div>
            <span className="hidden font-medium text-[var(--ca-text)] sm:inline">
              Demo Analyst
            </span>
          </button>

          {profileOpen && (
            <div className="absolute right-0 top-11 z-50 w-56 rounded-xl border border-[var(--ca-border-strong)] bg-[var(--ca-bg-elevated)] p-2 shadow-2xl">
              <div className="border-b border-[var(--ca-border)] px-2.5 py-2">
                <p className="text-xs font-semibold text-[var(--ca-text)]">
                  Environmental Analyst
                </p>
                <p className="text-[11px] text-[var(--ca-text-muted)]">
                  Phase 3 Async Architecture
                </p>
              </div>
              <Link
                href="/settings"
                onClick={() => setProfileOpen(false)}
                className="mt-1 flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-[var(--ca-text)] hover:bg-cyan-500/10"
              >
                <Settings className="h-3.5 w-3.5 text-cyan-300" />
                <span>Platform Settings</span>
              </Link>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
