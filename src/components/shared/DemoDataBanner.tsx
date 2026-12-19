"use client";

import { FlaskConical, Globe2 } from "lucide-react";
import { stationService } from "@/services/station.service";
import { useClearAirStore } from "@/store/use-clearair-store";
import { cn } from "@/lib/utils";

interface DemoDataBannerProps {
  contextNote?: string;
  className?: string;
}

export function DemoDataBanner({
  contextNote,
  className,
}: DemoDataBannerProps) {
  const dataMode = useClearAirStore((s) => s.dataMode);
  const showDemoWatermarks = useClearAirStore(
    (s) => s.settings.showDemoWatermarks
  );

  if (dataMode === "api") {
    return (
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-400/25 bg-teal-500/8 px-3.5 py-2 text-xs text-teal-100/90",
          className
        )}
      >
        <div className="flex items-center gap-2">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-teal-500/20 text-teal-300">
            <Globe2 className="h-3.5 w-3.5" />
          </span>
          <span className="font-semibold tracking-wide text-teal-300 uppercase text-[10px]">
            Live OpenAQ v3 Data
          </span>
          <span className="text-[var(--ca-text-muted)]">
            Connected to OpenAQ v3 Indian monitoring network (iso=IN).
            Freshness is calculated per measurement from actual observation
            timestamps.
          </span>
        </div>
        <span className="font-mono text-[11px] text-teal-300/80">
          Source: OpenAQ API v3
        </span>
      </div>
    );
  }

  if (!showDemoWatermarks) return null;

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/25 bg-cyan-500/8 px-3.5 py-2 text-xs text-cyan-100/90",
        className
      )}
    >
      <div className="flex items-center gap-2">
        <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-cyan-500/20 text-cyan-300">
          <FlaskConical className="h-3.5 w-3.5" />
        </span>
        <span className="font-semibold tracking-wide text-cyan-300 uppercase text-[10px]">
          Demo Mode
        </span>
        <span className="text-[var(--ca-text-muted)]">
          {contextNote ?? stationService.sourceMetadata.disclaimer}
        </span>
      </div>
      <span className="font-mono text-[11px] text-cyan-300/80">
        Ref clock: 18 Dec 2026 · 16:30 IST
      </span>
    </div>
  );
}
