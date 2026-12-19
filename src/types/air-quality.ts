import type { AlertPreferences } from "@/types/alert";
import type { PollutantCode } from "@/types/measurement";

export type ThemeOption = "deep-navy" | "midnight-slate" | "clean-daylight";

export type DataSourceMode = "demo" | "api";

export interface UserSettings {
  defaultCity: string;
  defaultStationId: string;
  preferredPollutants: PollutantCode[];
  timeFormat: "12h" | "24h";
  theme: ThemeOption;
  showDemoWatermarks: boolean;
  alertPreferences: AlertPreferences;
}

export * from "@/types/measurement";
export * from "@/types/station";
export * from "@/types/alert";
export * from "@/types/ai";
