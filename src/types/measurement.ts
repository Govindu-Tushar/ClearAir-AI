export type PollutantCode = "pm25" | "pm10";

export type PollutantType = PollutantCode;

export interface Pollutant {
  code: PollutantCode;
  name: string;
  label: string;
  shortLabel: string;
  unit: "µg/m³";
  who24hGuideline: number;
  elevatedThreshold: number;
  description: string;
}

export type FreshnessLevel = "fresh" | "delayed" | "stale" | "unavailable";

export type FreshnessStatus = FreshnessLevel;

export interface FreshnessThresholds {
  /** Observations <= freshMaxMinutes old are classified as Fresh */
  freshMaxMinutes: number;
  /** Observations <= delayedMaxMinutes old are classified as Delayed */
  delayedMaxMinutes: number;
  /** Observations > delayedMaxMinutes (up to staleMaxMinutes) are Stale; missing/offline beyond this are Unavailable */
  staleMaxMinutes: number;
}

export interface FreshnessEvaluation {
  status: FreshnessLevel;
  label: string;
  shortLabel: string;
  ageMinutes: number | null;
  observedAt: string | null;
  isCurrent: boolean;
  description: string;
}

export type AirQualityBand =
  | "good"
  | "moderate"
  | "elevated"
  | "unhealthy"
  | "unavailable";

export interface SourceAttribution {
  providerName: string;
  ownerName?: string;
  license?: string;
  attributionUrl?: string;
}

export interface SensorMetadata {
  id: string;
  openaqSensorId?: number;
  openaqLocationId?: number;
  parameterName: string;
  mappedPollutant: PollutantCode | "other";
  unit: string;
  lastObservedAt: string | null;
  attribution?: SourceAttribution;
}

export interface Measurement {
  id: string;
  stationId: string;
  pollutant: PollutantCode | string;
  /** Preserved original parameter identifier (e.g. "pm25", "pm10", "no2") */
  originalParameter?: string;
  value: number | null;
  unit: "µg/m³" | string;
  /** Preserved original measurement unit before comparison checks */
  originalUnit?: string;
  /** True when originalUnit matches canonical µg/m³ */
  isUnitCompatible?: boolean;
  /** Actual environmental observation timestamp (never ingestion time) */
  observedAt: string;
  /** Optional pipeline ingestion timestamp for auditing lag */
  ingestedAt?: string;
  isMissing: boolean;
  isSimulated: boolean;
  openaqLocationId?: number;
  openaqSensorId?: number;
  attribution?: SourceAttribution;
}

export interface HourlyObservation {
  timestamp: string;
  label: string;
  hourOfDay: number;
  dateKey: string;
  pm25: number | null;
  pm10: number | null;
  isMissingPm25: boolean;
  isMissingPm10: boolean;
}

export interface DailyObservation {
  dateKey: string;
  label: string;
  pm25Avg: number | null;
  pm25Min: number | null;
  pm25Max: number | null;
  pm10Avg: number | null;
  pm10Min: number | null;
  pm10Max: number | null;
  completenessPercent: number;
  missingHoursCount: number;
}

export interface StationHistory {
  stationId: string;
  hourly: HourlyObservation[];
  daily: DailyObservation[];
}

export interface AggregateSeriesPoint {
  timestamp: string;
  label: string;
  pm25: number | null;
  pm10: number | null;
  reportingStations: number;
  missingCount: number;
}

export interface SeriesStats {
  min: number | null;
  max: number | null;
  avg: number | null;
  validCount: number;
  missingCount: number;
  completenessPercent: number;
}
