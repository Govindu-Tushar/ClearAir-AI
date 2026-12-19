"use client";

import { useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  BellRing,
  CheckCheck,
  History,
  RotateCcw,
  Save,
  SlidersHorizontal,
} from "lucide-react";
import { DemoDataBanner } from "@/components/shared/DemoDataBanner";
import { AlertCard } from "@/components/alerts/AlertCard";
import { EmptyState } from "@/components/shared/EmptyState";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAlertsQuery } from "@/hooks/use-clearair-queries";
import { alertService } from "@/services/alert.service";
import {
  mergeAlertAcknowledgements,
  useClearAirStore,
} from "@/store/use-clearair-store";
import type { AlertCategory, AlertSeverity } from "@/types/alert";

const alertPrefsSchema = z.object({
  pm25Threshold: z.number().min(5).max(300),
  pm10Threshold: z.number().min(10).max(500),
  maxDelayMinutes: z.number().min(15).max(720),
  inAppAlerts: z.boolean(),
  delayWarningsEnabled: z.boolean(),
  digestSummary: z.boolean(),
});

type AlertPrefsFormValues = z.infer<typeof alertPrefsSchema>;

export default function AlertsPage() {
  const alertsQuery = useAlertsQuery();
  const acknowledgedAlertIds = useClearAirStore((s) => s.acknowledgedAlertIds);
  const acknowledgeAlert = useClearAirStore((s) => s.acknowledgeAlert);
  const acknowledgeAllAlerts = useClearAirStore((s) => s.acknowledgeAllAlerts);
  const resetAlertAcknowledgements = useClearAirStore(
    (s) => s.resetAlertAcknowledgements
  );
  const timeFormat = useClearAirStore((s) => s.settings.timeFormat);
  const alertPreferences = useClearAirStore(
    (s) => s.settings.alertPreferences
  );
  const updateAlertPreferences = useClearAirStore(
    (s) => s.updateAlertPreferences
  );

  const [categoryFilter, setCategoryFilter] = useState<"all" | AlertCategory>(
    "all"
  );
  const [severityFilter, setSeverityFilter] = useState<"all" | AlertSeverity>(
    "all"
  );
  const [savedBanner, setSavedBanner] = useState(false);

  const form = useForm<AlertPrefsFormValues>({
    resolver: zodResolver(alertPrefsSchema),
    values: alertPreferences,
  });
  const watchedPrefs = useWatch({ control: form.control });

  const mergedAlerts = useMemo(
    () =>
      mergeAlertAcknowledgements(
        alertsQuery.data ?? [],
        acknowledgedAlertIds
      ),
    [alertsQuery.data, acknowledgedAlertIds]
  );

  const filteredAlerts = useMemo(
    () =>
      alertService.filterAlerts(mergedAlerts, categoryFilter, severityFilter),
    [mergedAlerts, categoryFilter, severityFilter]
  );

  const activeAlerts = filteredAlerts.filter((a) => !a.acknowledged);
  const historyAlerts = filteredAlerts.filter((a) => a.acknowledged);

  function handleAcknowledge(alertId: string) {
    acknowledgeAlert(alertId);
    void alertService.acknowledgeAlert(alertId);
  }

  function handleAcknowledgeAll() {
    acknowledgeAllAlerts(mergedAlerts.map((a) => a.id));
  }

  function handleResetAlerts() {
    resetAlertAcknowledgements();
    void alertsQuery.refetch();
  }

  function onSavePrefs(values: AlertPrefsFormValues) {
    updateAlertPreferences(values);
    setSavedBanner(true);
    setTimeout(() => setSavedBanner(false), 2500);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--ca-text)]">
            Environmental Alerts
          </h1>
          <p className="text-sm text-[var(--ca-text-muted)]">
            Simulated threshold notifications, station telemetry delay alerts,
            and alert rule preferences
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleAcknowledgeAll}
            disabled={mergedAlerts.length === 0}
          >
            <CheckCheck className="h-3.5 w-3.5" />
            Acknowledge All
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleResetAlerts}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Demo Alerts
          </Button>
        </div>
      </div>

      <DemoDataBanner contextNote="All alerts on this page are simulated demonstration events representing threshold exceedances and delayed station telemetry." />

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
              <Tabs
                value={categoryFilter}
                onValueChange={(v) =>
                  setCategoryFilter(v as "all" | AlertCategory)
                }
              >
                <TabsList>
                  <TabsTrigger value="all">All Categories</TabsTrigger>
                  <TabsTrigger value="pollution_threshold">
                    Pollution Threshold
                  </TabsTrigger>
                  <TabsTrigger value="data_delay">Data Delay</TabsTrigger>
                </TabsList>
              </Tabs>

              <Tabs
                value={severityFilter}
                onValueChange={(v) =>
                  setSeverityFilter(v as "all" | AlertSeverity)
                }
              >
                <TabsList>
                  <TabsTrigger value="all">All Severities</TabsTrigger>
                  <TabsTrigger value="critical">Critical</TabsTrigger>
                  <TabsTrigger value="warning">Warning</TabsTrigger>
                  <TabsTrigger value="advisory">Advisory</TabsTrigger>
                </TabsList>
              </Tabs>
            </CardContent>
          </Card>

          {alertsQuery.isLoading ? (
            <LoadingSkeleton rows={4} />
          ) : alertsQuery.isError ? (
            <ErrorState
              title="Unable to load environmental alerts"
              message={
                alertsQuery.error instanceof Error
                  ? alertsQuery.error.message
                  : "Failed to fetch alerts."
              }
              onRetry={() => void alertsQuery.refetch()}
            />
          ) : (
            <>
              <section className="space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ca-text)]">
                  <BellRing className="h-4 w-4 text-amber-300" />
                  <span>Active Alerts ({activeAlerts.length})</span>
                </div>

                {activeAlerts.length === 0 ? (
                  <EmptyState
                    icon={CheckCheck}
                    title="No unacknowledged alerts in this filter"
                    description="All matching demonstration alerts have been acknowledged or filtered out."
                    actionLabel="Reset demo alerts"
                    onAction={handleResetAlerts}
                  />
                ) : (
                  <div className="space-y-3">
                    {activeAlerts.map((alert) => (
                      <AlertCard
                        key={alert.id}
                        alert={alert}
                        timeFormat={timeFormat}
                        onAcknowledge={handleAcknowledge}
                      />
                    ))}
                  </div>
                )}
              </section>

              <section className="space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ca-text)]">
                  <History className="h-4 w-4 text-cyan-400" />
                  <span>Alert History ({historyAlerts.length})</span>
                </div>

                {historyAlerts.length === 0 ? (
                  <p className="rounded-xl border border-[var(--ca-border)] bg-[var(--ca-surface)] p-4 text-xs text-[var(--ca-text-muted)]">
                    Acknowledged demonstration alerts will appear here.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {historyAlerts.map((alert) => (
                      <AlertCard
                        key={alert.id}
                        alert={alert}
                        timeFormat={timeFormat}
                        onAcknowledge={handleAcknowledge}
                      />
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>

        <Card className="h-fit">
          <CardHeader>
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-cyan-400" />
              <CardTitle>Alert Preferences</CardTitle>
            </div>
            <CardDescription>
              Configure local thresholds for simulated alerts (persisted in
              browser storage)
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={form.handleSubmit(onSavePrefs)}
              className="space-y-4"
            >
              <div className="space-y-1.5">
                <Label htmlFor="pm25Threshold">PM2.5 Threshold (µg/m³)</Label>
                <Input
                  id="pm25Threshold"
                  type="number"
                  {...form.register("pm25Threshold", { valueAsNumber: true })}
                />
                {form.formState.errors.pm25Threshold && (
                  <p className="text-[11px] text-rose-300">
                    Enter a value between 5 and 300 µg/m³.
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="pm10Threshold">PM10 Threshold (µg/m³)</Label>
                <Input
                  id="pm10Threshold"
                  type="number"
                  {...form.register("pm10Threshold", { valueAsNumber: true })}
                />
                {form.formState.errors.pm10Threshold && (
                  <p className="text-[11px] text-rose-300">
                    Enter a value between 10 and 500 µg/m³.
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="maxDelayMinutes">
                  Max Data Delay Window (minutes)
                </Label>
                <Input
                  id="maxDelayMinutes"
                  type="number"
                  {...form.register("maxDelayMinutes", { valueAsNumber: true })}
                />
                {form.formState.errors.maxDelayMinutes && (
                  <p className="text-[11px] text-rose-300">
                    Enter a value between 15 and 720 minutes.
                  </p>
                )}
              </div>

              <div className="space-y-3 border-t border-[var(--ca-border)] pt-3 text-xs">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-[var(--ca-text)]">
                    In-app threshold notifications
                  </span>
                  <Switch
                    checked={Boolean(watchedPrefs.inAppAlerts)}
                    onCheckedChange={(v) => form.setValue("inAppAlerts", v)}
                  />
                </label>

                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-[var(--ca-text)]">
                    Station delay &amp; offline warnings
                  </span>
                  <Switch
                    checked={Boolean(watchedPrefs.delayWarningsEnabled)}
                    onCheckedChange={(v) =>
                      form.setValue("delayWarningsEnabled", v)
                    }
                  />
                </label>

                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-[var(--ca-text)]">
                    Daily demo summary digest
                  </span>
                  <Switch
                    checked={Boolean(watchedPrefs.digestSummary)}
                    onCheckedChange={(v) => form.setValue("digestSummary", v)}
                  />
                </label>
              </div>

              <Button type="submit" className="w-full">
                <Save className="h-4 w-4" />
                Save Alert Preferences
              </Button>

              {savedBanner && (
                <p className="text-center text-xs font-medium text-teal-300">
                  Preferences saved locally.
                </p>
              )}
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
