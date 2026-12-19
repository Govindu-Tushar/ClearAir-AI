import type {
  DailyObservation,
  FreshnessEvaluation,
  FreshnessLevel,
  Measurement,
  Pollutant,
  SensorMetadata,
  SeriesStats,
  SourceAttribution,
} from "@/types/measurement";

export interface Station {
  id: string;
  code: string;
  name: string;
  city: string;
  region: string;
  environmentType:
    | "Urban Core"
    | "Campus"
    | "Industrial Corridor"
    | "Coastal"
    | "Tech Park";
  coordinates: {
    lat: number;
    lng: number;
  };
  /** Latest PM2.5 reading in ug/m3; null denotes missing sensor channel */
  latestPm25: number | null;
  /** Latest PM10 reading in ug/m3; null denotes missing sensor channel */
  latestPm10: number | null;
  unit: "µg/m³";
  /** Actual environmental observation timestamp (used for freshness engine) */
  lastObservedAt: string;
  /** Per-pollutant observation timestamps when channels update independently */
  pm25ObservedAt?: string | null;
  pm10ObservedAt?: string | null;
  /** Optional ingestion timestamp (kept distinct from observation time) */
  lastIngestedAt?: string;
  /** Trend vs prior 24h average (percentage), null if insufficient data */
  pm25DeltaPercent: number | null;
  pm10DeltaPercent: number | null;
  telemetryNote?: string;
  isSimulated: boolean;
  openaqLocationId?: number;
  sensors?: SensorMetadata[];
  latestMeasurements?: Measurement[];
  attribution?: SourceAttribution;
}

export interface MeasurementWithFreshness extends Measurement {
  freshness: FreshnessEvaluation;
}

export interface StationWithFreshness extends Station {
  freshness: FreshnessEvaluation;
  pm25Freshness: FreshnessEvaluation;
  pm10Freshness: FreshnessEvaluation;
  latestMeasurementsWithFreshness?: MeasurementWithFreshness[];
}

export type MonitoringStation = StationWithFreshness;

export interface EnvironmentalInsight {
  id: string;
  type: "observation" | "missing_data" | "comparison";
  severity: "info" | "warning" | "highlight";
  title: string;
  description: string;
  stationId?: string;
}

export interface StationComparisonEntry {
  station: StationWithFreshness;
  value: number | null;
  unit: "µg/m³";
  isMissing: boolean;
}

export interface StationComparison {
  pollutant: Pollutant;
  unit: "µg/m³";
  entries: StationComparisonEntry[];
  missingCount: number;
  parityVerified: true;
  overlaySeries: Array<Record<string, string | number | null>>;
}

export type ActivityType =
  | "cricket_practice"
  | "walking"
  | "cycling"
  | "outdoor_campus_event";

export interface ActivityHourlyPoint {
  hourLabel: string;
  hourOfDay: number;
  value: number | null;
  color: string;
}

export interface DiurnalAveragePoint {
  hourLabel: string;
  avg: number | null;
}

export interface ActivityStationComparisonItem {
  stationId: string;
  stationName: string;
  city: string;
  value: number | null;
  unit: "µg/m³";
  freshnessStatus: FreshnessLevel;
  freshnessLabel: string;
  excludedFromRecommendation: boolean;
  reasoning: string;
  isSelected: boolean;
}

export interface ActivityRecommendation {
  activity: ActivityType;
  station: StationWithFreshness;
  pollutant: Pollutant;
  dateKey: string;
  availableDates: DailyObservation[];
  hourlyPoints: ActivityHourlyPoint[];
  diurnalPattern: DiurnalAveragePoint[];
  cleanestHours: Array<ActivityHourlyPoint & { value: number }>;
  dateStats: SeriesStats;
  /** Explicit safeguard: historical & observed only, never a predictive forecast */
  isForecast: false;
  limitationsNote: string;
  stationAlternatives?: ActivityStationComparisonItem[];
  excludedStaleStationsCount?: number;
  comparisonReasoning?: string;
  uncertaintyNotice?: string;
}
