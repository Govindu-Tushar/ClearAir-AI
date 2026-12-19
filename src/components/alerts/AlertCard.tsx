"use client";

import { AlertTriangle, CheckCircle2, Clock, Wind } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  formatRelativeMinutes,
  formatTimestamp,
  getSeverityMeta,
} from "@/lib/air-quality";
import { cn } from "@/lib/utils";
import type { EnvironmentalAlert } from "@/types/air-quality";

interface AlertCardProps {
  alert: EnvironmentalAlert;
  timeFormat: "12h" | "24h";
  onAcknowledge: (id: string) => void;
}

export function AlertCard({
  alert,
  timeFormat,
  onAcknowledge,
}: AlertCardProps) {
  const sev = getSeverityMeta(alert.severity);
  const isDelay = alert.category === "data_delay";

  return (
    <div
      className={cn(
        "rounded-xl border p-4 transition-colors",
        alert.acknowledged
          ? "border-[var(--ca-border)] bg-[var(--ca-bg-elevated)]/60 opacity-75"
          : "border-[var(--ca-border-strong)] bg-[var(--ca-surface)]"
      )}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border",
              sev.bgClass,
              sev.borderClass,
              sev.textClass
            )}
          >
            {isDelay ? (
              <Clock className="h-4 w-4" />
            ) : (
              <Wind className="h-4 w-4" />
            )}
          </div>

          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider",
                  sev.bgClass,
                  sev.borderClass,
                  sev.textClass
                )}
              >
                {sev.label}
              </span>
              <Badge variant={isDelay ? "amber" : "default"}>
                {isDelay ? "Data Delay" : "Pollution Threshold"}
              </Badge>
              <Badge variant={alert.isSimulated ? "demo" : "teal"}>
                {alert.isSimulated ? "Simulated Alert" : "Live Threshold"}
              </Badge>
            </div>

            <h3 className="text-sm font-semibold text-[var(--ca-text)]">
              {alert.title}
            </h3>
            <p className="text-xs leading-relaxed text-[var(--ca-text-muted)]">
              {alert.description}
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-[var(--ca-text-muted)]">
              <span className="font-medium text-[var(--ca-text)]">
                {alert.stationName} ({alert.city})
              </span>
              <span>·</span>
              <span className="font-mono">
                {formatTimestamp(alert.triggeredAt, timeFormat)}
              </span>
              {typeof alert.measuredValue === "number" && (
                <>
                  <span>·</span>
                  <span className="font-mono text-amber-300">
                    Measured: {alert.measuredValue} µg/m³ (Limit:{" "}
                    {alert.thresholdValue} µg/m³)
                  </span>
                </>
              )}
              {typeof alert.delayMinutes === "number" && (
                <>
                  <span>·</span>
                  <span className="font-mono text-amber-300">
                    Delay: {formatRelativeMinutes(alert.delayMinutes)}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="shrink-0">
          {alert.acknowledged ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-teal-300">
              <CheckCircle2 className="h-4 w-4" />
              Acknowledged
            </span>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onAcknowledge(alert.id)}
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              Acknowledge
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
