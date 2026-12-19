import type { PollutantCode } from "@/types/measurement";

export type AlertSeverity = "critical" | "warning" | "advisory";

export type AlertCategory = "pollution_threshold" | "data_delay";

export interface Alert {
  id: string;
  stationId: string;
  stationName: string;
  city: string;
  category: AlertCategory;
  severity: AlertSeverity;
  title: string;
  description: string;
  pollutant?: PollutantCode;
  measuredValue?: number;
  thresholdValue?: number;
  delayMinutes?: number;
  triggeredAt: string;
  acknowledged: boolean;
  isSimulated: boolean;
}

export type EnvironmentalAlert = Alert;

export interface AlertPreferences {
  pm25Threshold: number;
  pm10Threshold: number;
  maxDelayMinutes: number;
  inAppAlerts: boolean;
  delayWarningsEnabled: boolean;
  digestSummary: boolean;
}
