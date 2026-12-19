"use client";

import { DemoDataBanner } from "@/components/shared/DemoDataBanner";
import { ActivityPlanner } from "@/components/planner/ActivityPlanner";

export default function ActivityPlannerPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[var(--ca-text)]">
          Outdoor Activity Planner
        </h1>
        <p className="text-sm text-[var(--ca-text-muted)]">
          Compare hourly particulate observations and 7-day diurnal patterns
          for outdoor sports, commuting, and campus events
        </p>
      </div>

      <DemoDataBanner contextNote="Activity comparisons use observed and historical demo records only. No future pollution forecast is claimed." />

      <ActivityPlanner />
    </div>
  );
}
