"use client";

import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Bell,
  Database,
  Info,
  MapPin,
  Palette,
  RotateCcw,
  Save,
  Sliders,
  Wind,
} from "lucide-react";
import { useCitiesQuery, useStationsQuery } from "@/hooks/use-clearair-queries";
import { openaqClientLayer } from "@/services/openaq-client.service";
import { useClearAirStore } from "@/store/use-clearair-store";
import { cn } from "@/lib/utils";
import type { PollutantCode } from "@/types/measurement";
import type { DataSourceMode, ThemeOption } from "@/types/air-quality";
import { DemoDataBanner } from "@/components/shared/DemoDataBanner";
import { ErrorState } from "@/components/shared/ErrorState";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { Button } from "@/components/ui/button";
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
import { Switch } from "@/components/ui/switch";

const settingsSchema = z.object({
  defaultCity: z.string().min(1),
  defaultStationId: z.string().min(1),
  preferredPollutants: z
    .array(z.enum(["pm25", "pm10"]))
    .min(1, "Select at least one pollutant"),
  timeFormat: z.enum(["12h", "24h"]),
  theme: z.enum(["deep-navy", "midnight-slate", "clean-daylight"]),
  showDemoWatermarks: z.boolean(),
  inAppAlerts: z.boolean(),
  delayWarningsEnabled: z.boolean(),
});

type SettingsFormValues = z.infer<typeof settingsSchema>;

const THEME_OPTIONS: Array<{
  id: ThemeOption;
  name: string;
  description: string;
  swatch: string;
}> = [
  {
    id: "deep-navy",
    name: "Deep Navy (Default)",
    description: "Signature ClearAir dark marine telemetry palette",
    swatch: "bg-[#060d1b] border-cyan-400",
  },
  {
    id: "midnight-slate",
    name: "Midnight Slate",
    description: "Neutral high-contrast dark slate workspace",
    swatch: "bg-[#090d16] border-teal-400",
  },
  {
    id: "clean-daylight",
    name: "Clean Daylight",
    description: "Bright high-legibility daytime mode",
    swatch: "bg-slate-100 border-cyan-600",
  },
];

export default function SettingsPage() {
  const queryClient = useQueryClient();
  const dataMode = useClearAirStore((s) => s.dataMode);
  const setDataMode = useClearAirStore((s) => s.setDataMode);
  const settings = useClearAirStore((s) => s.settings);
  const updateSettings = useClearAirStore((s) => s.updateSettings);
  const updateAlertPreferences = useClearAirStore(
    (s) => s.updateAlertPreferences
  );
  const setSelectedCity = useClearAirStore((s) => s.setSelectedCity);
  const setSelectedStationId = useClearAirStore((s) => s.setSelectedStationId);
  const resetSettings = useClearAirStore((s) => s.resetSettings);

  const [savedNotice, setSavedNotice] = useState(false);

  const citiesQuery = useCitiesQuery();
  const stationsQuery = useStationsQuery();
  const cities = citiesQuery.data ?? ["All Cities"];
  const stations = (stationsQuery.data ?? []).slice(0, 50);

  function handleDataModeChange(nextMode: DataSourceMode) {
    openaqClientLayer.clearCache();
    setDataMode(nextMode);
    void queryClient.invalidateQueries();
  }

  const form = useForm<SettingsFormValues>({
    resolver: zodResolver(settingsSchema),
    values: {
      defaultCity: settings.defaultCity,
      defaultStationId: settings.defaultStationId,
      preferredPollutants: settings.preferredPollutants,
      timeFormat: settings.timeFormat,
      theme: settings.theme,
      showDemoWatermarks: settings.showDemoWatermarks,
      inAppAlerts: settings.alertPreferences.inAppAlerts,
      delayWarningsEnabled: settings.alertPreferences.delayWarningsEnabled,
    },
  });

  const watched = useWatch({ control: form.control });
  const preferredPollutants = watched.preferredPollutants ?? settings.preferredPollutants;
  const currentTheme = watched.theme ?? settings.theme;

  function togglePollutant(pollutant: PollutantCode) {
    const exists = preferredPollutants.includes(pollutant);
    if (exists && preferredPollutants.length === 1) return;
    const next = exists
      ? preferredPollutants.filter((p) => p !== pollutant)
      : [...preferredPollutants, pollutant];
    form.setValue("preferredPollutants", next, { shouldValidate: true });
  }

  function onSubmit(values: SettingsFormValues) {
    updateSettings({
      defaultCity: values.defaultCity,
      defaultStationId: values.defaultStationId,
      preferredPollutants: values.preferredPollutants,
      timeFormat: values.timeFormat,
      theme: values.theme,
      showDemoWatermarks: values.showDemoWatermarks,
    });
    updateAlertPreferences({
      inAppAlerts: values.inAppAlerts,
      delayWarningsEnabled: values.delayWarningsEnabled,
    });
    setSelectedCity(values.defaultCity);
    setSelectedStationId(values.defaultStationId);

    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2500);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--ca-text)]">
            Settings
          </h1>
          <p className="text-sm text-[var(--ca-text-muted)]">
            Configure location defaults, preferred pollutants, notifications,
            and visual theme
          </p>
        </div>

        <Button type="button" variant="ghost" size="sm" onClick={resetSettings}>
          <RotateCcw className="h-3.5 w-3.5" />
          Restore Defaults
        </Button>
      </div>

      <DemoDataBanner />

      {/* Data Source Mode Switcher */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-teal-400" />
            <CardTitle>Telemetry Data Source Mode</CardTitle>
          </div>
          <CardDescription>
            Switch explicitly between Live OpenAQ v3 Indian stations and
            simulated Demo Mode (no silent fallback occurs if Live API fails)
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => handleDataModeChange("api")}
            className={cn(
              "flex flex-col items-start rounded-xl border p-4 text-left transition-all cursor-pointer",
              dataMode === "api"
                ? "border-teal-400/60 bg-teal-500/12"
                : "border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] hover:border-teal-400/35"
            )}
          >
            <div className="text-xs font-semibold text-teal-300">
              Live OpenAQ v3 API (Recommended)
            </div>
            <p className="mt-1 text-[11px] text-[var(--ca-text-muted)]">
              Connects to real Indian monitoring stations via server-side
              /api/openaq routes.
            </p>
          </button>

          <button
            type="button"
            onClick={() => handleDataModeChange("demo")}
            className={cn(
              "flex flex-col items-start rounded-xl border p-4 text-left transition-all cursor-pointer",
              dataMode === "demo"
                ? "border-cyan-400/60 bg-cyan-500/12"
                : "border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] hover:border-cyan-400/35"
            )}
          >
            <div className="text-xs font-semibold text-cyan-300">
              Demo Mode (Simulated Dataset)
            </div>
            <p className="mt-1 text-[11px] text-[var(--ca-text-muted)]">
              Uses deterministic local mock stations and simulated assistant
              responses offline.
            </p>
          </button>
        </CardContent>
      </Card>

      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
        <div className="grid gap-6 lg:grid-cols-2">
          {/* General Preferences */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Sliders className="h-4 w-4 text-cyan-400" />
                <CardTitle>General Preferences</CardTitle>
              </div>
              <CardDescription>
                Display formatting and demonstration disclosures
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label>Observation Timestamp Format</Label>
                <Select
                  value={watched.timeFormat ?? settings.timeFormat}
                  onValueChange={(v) =>
                    form.setValue("timeFormat", v as "12h" | "24h")
                  }
                >
                  <SelectTrigger aria-label="Time format">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="24h">24-hour clock (16:30)</SelectItem>
                    <SelectItem value="12h">12-hour clock (4:30 PM)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <label className="flex items-center justify-between gap-3 rounded-xl border border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] p-3 text-xs cursor-pointer">
                <div>
                  <div className="font-medium text-[var(--ca-text)]">
                    Show Demo Data Banners
                  </div>
                  <div className="text-[11px] text-[var(--ca-text-muted)]">
                    Displays Phase 1 simulated telemetry disclosure banners
                  </div>
                </div>
                <Switch
                  checked={Boolean(watched.showDemoWatermarks)}
                  onCheckedChange={(v) =>
                    form.setValue("showDemoWatermarks", v)
                  }
                />
              </label>
            </CardContent>
          </Card>

          {/* Default Location */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-teal-400" />
                <CardTitle>Default Location</CardTitle>
              </div>
              <CardDescription>
                Initial city scope and primary monitoring node
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {stationsQuery.isError || citiesQuery.isError ? (
                <ErrorState
                  title="Unable to load default locations"
                  message={
                    stationsQuery.error instanceof Error
                      ? stationsQuery.error.message
                      : "Failed to fetch locations."
                  }
                  onRetry={() => {
                    void citiesQuery.refetch();
                    void stationsQuery.refetch();
                  }}
                />
              ) : stationsQuery.isLoading || citiesQuery.isLoading ? (
                <LoadingSkeleton rows={2} />
              ) : (
                <>
                  <div className="space-y-1.5">
                    <Label>Default City Scope</Label>
                    <Select
                      value={watched.defaultCity ?? settings.defaultCity}
                      onValueChange={(v) => form.setValue("defaultCity", v)}
                    >
                      <SelectTrigger aria-label="Default city">
                        <SelectValue />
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

                  <div className="space-y-1.5">
                    <Label>Default Monitoring Station</Label>
                    <Select
                      value={
                        watched.defaultStationId ?? settings.defaultStationId
                      }
                      onValueChange={(v) =>
                        form.setValue("defaultStationId", v)
                      }
                    >
                      <SelectTrigger aria-label="Default monitoring station">
                        <SelectValue />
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
                </>
              )}
            </CardContent>
          </Card>

          {/* Preferred Pollutants */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Wind className="h-4 w-4 text-cyan-400" />
                <CardTitle>Preferred Pollutants</CardTitle>
              </div>
              <CardDescription>
                Particulate channels highlighted in summaries (µg/m³)
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {(["pm25", "pm10"] as const).map((p) => {
                const active = preferredPollutants.includes(p);
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => togglePollutant(p)}
                    className={cn(
                      "flex w-full items-center justify-between rounded-xl border p-3 text-left text-xs transition-colors cursor-pointer",
                      active
                        ? "border-cyan-400/50 bg-cyan-500/12 text-[var(--ca-text)]"
                        : "border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] text-[var(--ca-text-muted)]"
                    )}
                  >
                    <div>
                      <div className="font-semibold">
                        {p === "pm25"
                          ? "PM2.5 — Fine Particulate Matter"
                          : "PM10 — Coarse Particulate Matter"}
                      </div>
                      <div className="text-[11px] text-[var(--ca-text-muted)]">
                        Standard unit: µg/m³
                      </div>
                    </div>
                    <span
                      className={cn(
                        "rounded-full px-2.5 py-0.5 text-[10px] font-semibold",
                        active
                          ? "bg-cyan-400/20 text-cyan-300"
                          : "bg-slate-700/40 text-slate-400"
                      )}
                    >
                      {active ? "Enabled" : "Off"}
                    </span>
                  </button>
                );
              })}
            </CardContent>
          </Card>

          {/* Notification Preferences */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-amber-300" />
                <CardTitle>Notification Preferences</CardTitle>
              </div>
              <CardDescription>
                Control threshold and station freshness alerts
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <label className="flex items-center justify-between gap-3 rounded-xl border border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] p-3 cursor-pointer">
                <div>
                  <div className="font-medium text-[var(--ca-text)]">
                    Pollution Threshold Alerts
                  </div>
                  <div className="text-[11px] text-[var(--ca-text-muted)]">
                    Trigger demo alerts when PM2.5 or PM10 exceeds limits
                  </div>
                </div>
                <Switch
                  checked={Boolean(watched.inAppAlerts)}
                  onCheckedChange={(v) => form.setValue("inAppAlerts", v)}
                />
              </label>

              <label className="flex items-center justify-between gap-3 rounded-xl border border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] p-3 cursor-pointer">
                <div>
                  <div className="font-medium text-[var(--ca-text)]">
                    Telemetry Delay Warnings
                  </div>
                  <div className="text-[11px] text-[var(--ca-text-muted)]">
                    Flag stations whose observations become outdated or offline
                  </div>
                </div>
                <Switch
                  checked={Boolean(watched.delayWarningsEnabled)}
                  onCheckedChange={(v) =>
                    form.setValue("delayWarningsEnabled", v)
                  }
                />
              </label>
            </CardContent>
          </Card>
        </div>

        {/* Theme Selection */}
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Palette className="h-4 w-4 text-cyan-400" />
              <CardTitle>Theme</CardTitle>
            </div>
            <CardDescription>
              Select visual workspace theme (applies immediately on save)
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3">
            {THEME_OPTIONS.map((opt) => {
              const selected = currentTheme === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    form.setValue("theme", opt.id);
                    updateSettings({ theme: opt.id });
                  }}
                  className={cn(
                    "flex items-start gap-3 rounded-xl border p-3.5 text-left transition-all cursor-pointer",
                    selected
                      ? "border-cyan-400/60 bg-cyan-500/12"
                      : "border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] hover:border-cyan-400/35"
                  )}
                >
                  <span
                    className={cn(
                      "mt-0.5 h-5 w-5 shrink-0 rounded-full border-2",
                      opt.swatch
                    )}
                  />
                  <div>
                    <div className="text-xs font-semibold text-[var(--ca-text)]">
                      {opt.name}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--ca-text-muted)]">
                      {opt.description}
                    </div>
                  </div>
                </button>
              );
            })}
          </CardContent>
        </Card>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {savedNotice ? (
            <span className="text-xs font-medium text-teal-300">
              Settings updated and persisted locally.
            </span>
          ) : (
            <span className="text-xs text-[var(--ca-text-muted)]">
              Preferences persist in localStorage during Phase 1.
            </span>
          )}
          <Button type="submit">
            <Save className="h-4 w-4" />
            Save Settings
          </Button>
        </div>
      </form>

      {/* About ClearAir AI */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Info className="h-4 w-4 text-teal-400" />
            <CardTitle>About ClearAir AI</CardTitle>
          </div>
          <CardDescription>
            Understand Your Air. Make Smarter Decisions.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-xs text-[var(--ca-text-muted)] sm:grid-cols-2">
          <div className="space-y-1.5">
            <div className="font-semibold text-[var(--ca-text)]">
              Phase 1 Architecture (Current)
            </div>
            <p className="leading-relaxed">
              Modular Next.js App Router frontend built with TypeScript,
              Tailwind CSS, Recharts, React Leaflet, Zustand, and React Hook
              Form + Zod. All environmental readings, stations, alerts, and AI
              responses run against a centralized, clearly marked{" "}
              <strong className="text-[var(--ca-text)]">DEMO DATA</strong>{" "}
              service abstraction.
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="font-semibold text-[var(--ca-text)]">
              Phase 2 Integration Roadmap (Planned)
            </div>
            <p className="leading-relaxed">
              Future backend integration will connect live ingestion pipelines
              via AWS API Gateway and DynamoDB through{" "}
              <code className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[11px] text-cyan-300">
                StationService
              </code>
              , and ground ClearAir Intelligence in Amazon Bedrock through{" "}
              <code className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[11px] text-cyan-300">
                AIService
              </code>
              .
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
