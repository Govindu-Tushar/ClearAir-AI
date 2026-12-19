"use client";

import { AlertTriangle, Clock, Radio, WifiOff } from "lucide-react";
import { formatRelativeMinutes } from "@/lib/date-utils";
import {
  buildFreshnessEvaluation,
  getFreshnessStyles,
} from "@/lib/freshness";
import { cn } from "@/lib/utils";
import type { FreshnessEvaluation, FreshnessLevel } from "@/types/measurement";

interface FreshnessBadgeProps {
  freshness: FreshnessEvaluation | FreshnessLevel;
  minutesSince?: number | null;
  compact?: boolean;
  className?: string;
}

export function FreshnessBadge({
  freshness,
  minutesSince,
  compact = false,
  className,
}: FreshnessBadgeProps) {
  const evaluation: FreshnessEvaluation =
    typeof freshness === "string"
      ? buildFreshnessEvaluation(freshness, minutesSince ?? null, null)
      : freshness;

  const styles = getFreshnessStyles(evaluation.status);
  const age = minutesSince ?? evaluation.ageMinutes;

  const Icon =
    evaluation.status === "fresh"
      ? Radio
      : evaluation.status === "delayed"
        ? Clock
        : evaluation.status === "stale"
          ? AlertTriangle
          : WifiOff;

  return (
    <span
      title={evaluation.description}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
        styles.bgClass,
        styles.borderClass,
        styles.textClass,
        className
      )}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span>{compact ? evaluation.shortLabel : evaluation.label}</span>
      {typeof age === "number" && !compact && (
        <span className="opacity-75">· {formatRelativeMinutes(age)}</span>
      )}
    </span>
  );
}
