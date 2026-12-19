import type { Measurement, SensorMetadata } from "@/types/measurement";
import type { Station } from "@/types/station";

/**
 * OpenAQ v3 API response structures (subset needed for ClearAir normalization).
 * External network calls are intentionally deferred to a later phase.
 */
export interface OpenAQCoordinates {
  latitude: number;
  longitude: number;
}

export interface OpenAQCountryOrProvider {
  id: number;
  name: string;
  code?: string;
}

export interface OpenAQParameter {
  id: number;
  name: string;
  units: string;
  displayName?: string | null;
}

export interface OpenAQDatetime {
  utc: string;
  local?: string;
}

export interface OpenAQLatestItem {
  value: number | null;
  datetime: OpenAQDatetime;
  coordinates?: OpenAQCoordinates;
  sensorsId: number;
  locationsId: number;
}

export interface OpenAQSensor {
  id: number;
  name: string;
  parameter: OpenAQParameter;
  datetimeFirst?: OpenAQDatetime | null;
  datetimeLast?: OpenAQDatetime | null;
  latest?: {
    value: number | null;
    datetime: OpenAQDatetime;
    coordinates?: OpenAQCoordinates;
  } | null;
}

export interface OpenAQLocation {
  id: number;
  name: string;
  locality?: string | null;
  timezone?: string;
  country?: OpenAQCountryOrProvider;
  owner?: OpenAQCountryOrProvider;
  provider?: OpenAQCountryOrProvider;
  isMobile?: boolean;
  isMonitor?: boolean;
  coordinates: OpenAQCoordinates;
  sensors: OpenAQSensor[];
  datetimeFirst?: OpenAQDatetime | null;
  datetimeLast?: OpenAQDatetime | null;
  licenses?: Array<{
    id: number;
    name: string;
    attribution?: { name: string; url?: string };
  }>;
}

export interface OpenAQMeasurement {
  value: number | null;
  parameter: OpenAQParameter;
  period: {
    label?: string;
    interval?: string;
    datetimeFrom: OpenAQDatetime;
    datetimeTo: OpenAQDatetime;
  };
  coordinates?: OpenAQCoordinates;
  sensorId?: number;
  locationId?: number;
}

export interface OpenAQAdapter {
  normalizeLocation(location: OpenAQLocation): Station;
  normalizeSensor(
    sensor: OpenAQSensor,
    location: Pick<OpenAQLocation, "id" | "provider" | "owner" | "licenses">
  ): SensorMetadata;
  normalizeLatestItem(
    item: OpenAQLatestItem,
    location: Pick<
      OpenAQLocation,
      "id" | "provider" | "owner" | "licenses" | "sensors"
    >
  ): Measurement | null;
  normalizeMeasurement(
    measurement: OpenAQMeasurement,
    context: {
      stationId: string;
      location: Pick<OpenAQLocation, "id" | "provider" | "owner" | "licenses">;
      sensorId?: number;
    }
  ): Measurement;
}
