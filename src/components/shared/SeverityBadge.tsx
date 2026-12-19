"use client";

import { Activity, AlertCircle, Gauge, History } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PollutantSeverityEvaluation } from "@/lib/air-quality";

interface SeverityBadgeProps {
  severity: PollutantSeverityEvaluation;
  compact?: boolean;
  className?: string;
}

export function SeverityBadge({
  severity,
  compact = false,
  className,
}: SeverityBadgeProps) {
  const Icon =
    severity.status === "historical_only"
      ? History
      : severity.status === "unavailable"
        ? AlertCircle
        : severity.status === "not_applicable"
          ? Activity
          : Gauge;

  return (
    <span
      title={`${severity.explanation} (${severity.standardNote})`}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
        severity.bgClass,
        severity.borderClass,
        severity.textClass,
        className
      )}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span>{compact ? severity.label : `Severity: ${severity.label}`}</span>
    </span>
  );
}
