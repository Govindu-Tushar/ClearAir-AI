"use client";

import type { LucideIcon } from "lucide-react";
import { TrendingDown, TrendingUp, Minus } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface MetricCardProps {
  title: string;
  value: string;
  unit?: string;
  explanation: string;
  icon: LucideIcon;
  trendPercent?: number | null;
  trendLabel?: string;
  accent?: "cyan" | "teal" | "amber" | "rose";
  sparkValues?: number[];
}

export function MetricCard({
  title,
  value,
  unit,
  explanation,
  icon: Icon,
  trendPercent,
  trendLabel,
  accent = "cyan",
  sparkValues,
}: MetricCardProps) {
  const accentStyles = {
    cyan: "text-cyan-300 bg-cyan-500/15 border-cyan-400/25",
    teal: "text-teal-300 bg-teal-500/15 border-teal-400/25",
    amber: "text-amber-300 bg-amber-500/15 border-amber-400/25",
    rose: "text-rose-300 bg-rose-500/15 border-rose-400/25",
  }[accent];

  const barColor = {
    cyan: "bg-cyan-400/75",
    teal: "bg-teal-400/75",
    amber: "bg-amber-400/75",
    rose: "bg-rose-400/75",
  }[accent];

  const hasTrend = typeof trendPercent === "number" && !Number.isNaN(trendPercent);
  const maxSpark =
    sparkValues && sparkValues.length > 0 ? Math.max(...sparkValues, 1) : 1;

  return (
    <Card className="relative overflow-hidden hover:border-[var(--ca-border-strong)] transition-colors">
      <CardContent className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-[var(--ca-text-muted)]">
              {title}
            </p>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="font-mono text-2xl font-bold tracking-tight text-[var(--ca-text)]">
                {value}
              </span>
              {unit && (
                <span className="text-xs font-medium text-[var(--ca-text-muted)]">
                  {unit}
                </span>
              )}
            </div>
          </div>

          <div
            className={cn(
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border",
              accentStyles
            )}
          >
            <Icon className="h-4 w-4" />
          </div>
        </div>

        <p className="mt-2.5 text-xs leading-relaxed text-[var(--ca-text-muted)]">
          {explanation}
        </p>

        <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-[var(--ca-border)] pt-3">
          {hasTrend ? (
            <div className="flex items-center gap-1.5 text-xs">
              {trendPercent > 0.5 ? (
                <TrendingUp className="h-3.5 w-3.5 text-amber-300" />
              ) : trendPercent < -0.5 ? (
                <TrendingDown className="h-3.5 w-3.5 text-teal-300" />
              ) : (
                <Minus className="h-3.5 w-3.5 text-slate-400" />
              )}
              <span
                className={cn(
                  "font-mono font-medium",
                  trendPercent > 0.5
                    ? "text-amber-300"
                    : trendPercent < -0.5
                      ? "text-teal-300"
                      : "text-slate-300"
                )}
              >
                {trendPercent > 0 ? `+${trendPercent.toFixed(1)}%` : `${trendPercent.toFixed(1)}%`}
              </span>
              {trendLabel && (
                <span className="text-[11px] text-[var(--ca-text-muted)]">
                  {trendLabel}
                </span>
              )}
            </div>
          ) : (
            <span className="text-[11px] text-[var(--ca-text-muted)]">
              {trendLabel ?? "Demo telemetry indicator"}
            </span>
          )}

          {sparkValues && sparkValues.length > 0 && (
            <div
              className="flex h-5 items-end gap-0.5"
              aria-hidden="true"
            >
              {sparkValues.map((v, idx) => (
                <span
                  key={idx}
                  className={cn("w-1 rounded-t-sm", barColor)}
                  style={{
                    height: `${Math.max(20, Math.round((v / maxSpark) * 100))}%`,
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
